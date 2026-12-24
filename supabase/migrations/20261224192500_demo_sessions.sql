-- One verified account can operate the two demos in separately authenticated sessions.
-- There is no default access for commercial accounts, and no client-side grant path.
create table nig_private.demo_access (
  tenant text primary key references public.nigusina_restaurants(slug) on delete cascade,
  uid uuid not null,
  commercial_scope text not null default '*' check (commercial_scope='*'),
  foreign key(uid,commercial_scope) references nig_private.members(uid,tenant) on delete cascade,
  check (tenant in ('nigusina','aguabucina'))
);
create table nig_private.session_scope (
  sid uuid primary key,
  uid uuid not null references auth.users(id) on delete cascade,
  tenant text not null,
  panel text not null,
  check ((panel='superadmin' and tenant='*') or
         (panel in ('admin','cocina') and tenant in ('nigusina','aguabucina')))
);
create index scoped_sessions_by_uid on nig_private.session_scope(uid);
alter table nig_private.demo_access enable row level security;
alter table nig_private.session_scope enable row level security;
revoke all on nig_private.demo_access,nig_private.session_scope from public,anon,authenticated;

-- Only DB operators can designate these demos. A real membership immediately
-- disables demo use, even if a commercial session is still open.
create view nig_private.active_demos with (security_invoker=true) as
 select d.uid,d.tenant from nig_private.demo_access d
 join auth.users u on u.id=d.uid and u.email_confirmed_at is not null
 where not exists(select 1 from nig_private.members m where m.tenant=d.tenant);
revoke all on nig_private.active_demos from public,anon,authenticated;

create function nig_private.bind_scope(person uuid, session_key uuid, restaurant text, panel_name text)
returns void language plpgsql set search_path='' as $$
begin
  if not exists (select 1 from nig_private.session_scope where sid=session_key) then
    delete from nig_private.session_scope b where b.uid=person and not exists(
      select 1 from auth.sessions a where a.id=b.sid and a.user_id=person);
    insert into nig_private.session_scope(sid,uid,tenant,panel)
     values(session_key,person,restaurant,panel_name) on conflict(sid) do nothing;
  end if;
  if not exists(select 1 from nig_private.session_scope where sid=session_key
     and uid=person and tenant=restaurant and panel=panel_name) then raise insufficient_privilege; end if;
end $$;
revoke all on function nig_private.bind_scope(uuid,uuid,text,text) from public,anon,authenticated;

create or replace function nig_private.route(op text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  s text:=p->>'slug'; who text; usr uuid:=auth.uid(); doc jsonb; cfg jsonb; rev timestamptz;
  rows_out jsonb; access_map jsonb; qr_ok boolean; r public.nigusina_restaurants; imp jsonb;
begin
  if jsonb_typeof(p) is distinct from 'object' then raise insufficient_privilege; end if;
  if usr is not null then
    if not exists(select from auth.sessions where user_id=usr and id=(auth.jwt()->>'session_id')::uuid and (not_after is null or not_after>now()))
      then raise insufficient_privilege; end if;
    select kind into who from nig_private.members where uid=usr and tenant='*';
    if who='commercial' then
      if p->>'view' in ('admin','cocina') then
        if not exists(select 1 from nig_private.active_demos where uid=usr and tenant=s)
           or op is null or op not in ('snapshot','status','save','archive','import') then
          raise insufficient_privilege;
        end if;
        perform nig_private.bind_scope(usr,(auth.jwt()->>'session_id')::uuid,s,p->>'view');
        who:=case when p->>'view'='admin' then 'owner' else 'kitchen' end;
      else
        perform nig_private.bind_scope(usr,(auth.jwt()->>'session_id')::uuid,'*','superadmin');
        cfg:=nig_private.commercial(op,p);
        if op='dashboard' then
          cfg:=cfg || jsonb_build_object('demos',coalesce((
            select jsonb_agg(tenant order by tenant desc) from nig_private.active_demos where uid=usr
          ),'[]'::jsonb));
        end if;
        return cfg;
      end if;
    else
      select kind into who from nig_private.members where uid=usr and tenant=s;
      if who is null or (p->>'view'='admin' and who<>'owner') then raise insufficient_privilege; end if;
    end if;
  else who:='guest'; end if;

  select * into r from public.nigusina_restaurants where slug=s;
  if not found then raise insufficient_privilege; end if;
  if who='guest' and r.status<>'ACTIVO' then
    if op='snapshot' then return jsonb_build_object('paused',true,'name',r.name); end if;
    raise insufficient_privilege;
  end if;
  if who='guest' then
    qr_ok:=exists(select from nig_private.tables where tenant=s and active and seat=p->>'seat' and access_code::text=p->>'qr');
    if op<>'snapshot' and not qr_ok then raise insufficient_privilege; end if;
  end if;
  if op='member' and who='owner' then
    if p->>'kind'='revoke' then
      delete from nig_private.members m using auth.users u where m.uid=u.id and m.tenant=s
        and lower(u.email)=lower(p->>'email') and m.kind in ('staff','kitchen');
    elsif p->>'kind' in ('kitchen','staff') then
      insert into nig_private.members as m(uid,tenant,kind)
        select u.id,s,p->>'kind' from auth.users u where lower(u.email)=lower(p->>'email') and u.email_confirmed_at is not null
        and not exists(select from nig_private.members where uid=u.id and tenant='*')
        on conflict(uid,tenant) do update set kind=excluded.kind where m.kind in ('kitchen','staff');
    else raise insufficient_privilege;
    end if;
    if not found then raise no_data_found; end if;
    return '{"ok":true}';
  elsif op='save' and who='owner' then
    doc:=p->'config';
    if octet_length(doc::text)>8000000 then raise exception 'large config'; end if;
    update public.nigusina_state set payload=(payload||doc)-'orders'-'masterKey',updated_at=clock_timestamp()
      where id=s and updated_at=(p->>'revision')::timestamptz returning updated_at into rev;
    if not found then raise exception 'stale'; end if;
    perform nig_private.sync_seats(s,doc);
    update public.nigusina_restaurants set name=doc#>>'{settings,brandName}' where slug=s;
    return jsonb_build_object('revision',rev,'codes',(select jsonb_object_agg(seat,access_code) from nig_private.tables where tenant=s and active));
  elsif op='submit' and who='guest' then
    select payload into strict doc from public.nigusina_state where id=s for share;
    return nig_private.submit(s,p,doc);
  elsif op='status' then return nig_private.transition(s,p,who);
  elsif op='archive' and who='owner' then
    update public.nigusina_orders set archived_at=now() where restaurant_slug=s and status in ('CERRADA','RECHAZADO') and archived_at is null;
    return '{"ok":true}';
  elsif op='import' and who='owner' then
    imp:=p->'data';
    if imp->>'status' not in ('PENDIENTE','EN_COCINA','LISTO','SERVIDO','PIDIO_CUENTA','RECHAZADO','CERRADA')
      or coalesce(imp->>'orderNumber','')='' then raise exception 'invalid import'; end if;
    insert into public.nigusina_orders(id,display_number,restaurant_slug,table_name,items,note,subtotal,status,prep_time,verify_code,created_at)
      values(gen_random_uuid()::text,imp->>'orderNumber',s,imp->>'table',p->'items',imp->>'kitchenNotes',
        (imp->>'subtotal')::numeric,imp->>'status',imp->>'prepTime',imp->>'verifyCode',(imp->>'createdAt')::timestamptz);
    return '{"ok":true}';
  elsif op<>'snapshot' or op is null then raise insufficient_privilege; end if;

  select payload,updated_at into strict doc,rev from public.nigusina_state where id=s;
  -- Avoid resending photos every time a status changes.
  if rev is distinct from (p->>'revision')::timestamptz then
    if who='owner' and p->>'view'='admin' then
      cfg:=(doc-'orders'-'masterKey')#-'{settings,adminPin}';
      select jsonb_object_agg(seat,access_code) into access_map from nig_private.tables where tenant=s and active;
    elsif who='guest' then
      cfg:=jsonb_build_object('settings',(select jsonb_object_agg(key,value) from jsonb_each(doc->'settings')
        where key=any(array['brandName','currency','subtitleEs','subtitleEn','heroKickerEs','heroKickerEn','heroTitleEs','heroTitleEn',
          'heroDescEs','heroDescEn','noticeEs','noticeEn','logoDataUrl','bannerMode','bannerImageDataUrl','taxRate',
          'defaultTipRate','prepTime','goldColor','design'])),
        'products',doc->'products','categories',doc->'categories','tables',case when qr_ok then jsonb_build_array(p->>'seat') else '[]'::jsonb end);
    else
      cfg:=jsonb_build_object('settings',jsonb_build_object('brandName',r.name,'design',doc#>'{settings,design}'));
    end if;
  end if;

  select coalesce(jsonb_agg(case
    when who='owner' and p->>'view'='admin' then to_jsonb(o)
    when who='guest' then (to_jsonb(o)-'items')||jsonb_build_object('items',case when jsonb_typeof(o.items)='object'
      then o.items-'waiterName'-'waiterId'-'managerName'-'paymentMethod' else o.items end)
    else jsonb_build_object('id',o.id,'display_number',o.display_number,'version',o.version,'created_at',o.created_at,
      'table_name',o.table_name,'note',case when not (o.items ? 'rounds') then o.note else '' end,
        'status',o.status,'items',jsonb_build_object('_v',2,'rounds',
        (select jsonb_agg(jsonb_build_object('roundNumber',rnd->'roundNumber','status',rnd->'status',
           'createdAt',rnd->'createdAt','kitchenNotes',coalesce(rnd->>'kitchenNotes',case when jsonb_array_length(o.items->'rounds')=1 then o.note end),'items',
           (select jsonb_agg(jsonb_build_object('qty',i->'qty','nameEs',i->'nameEs','note',i->'note',
            'addons',(select jsonb_agg(jsonb_build_object('nameEs',a->'nameEs')) from jsonb_array_elements(i->'addons') a)))
             from jsonb_array_elements(rnd->'items') i)))
        from jsonb_array_elements(coalesce(o.items->'rounds',jsonb_build_array(
          jsonb_build_object('roundNumber',1,'items',coalesce(o.items->'flatItems',o.items))))) rnd
        where rnd->>'status' is null or rnd->>'status'=o.status)))
    end order by o.created_at desc),'[]') into rows_out
    from public.nigusina_orders o where o.restaurant_slug=s and o.archived_at is null and (
      (who='owner' and p->>'view'='admin') or
      (who in ('owner','staff','kitchen') and p->>'view'='cocina' and
        (o.status='EN_COCINA' or (who='staff' and o.status in ('PENDIENTE','LISTO')))) or
      (who='guest' and qr_ok and o.table_name=p->>'seat' and
        exists(select from nig_private.requests where tenant=s and account=o.id and device::text=p->>'device')
        and (o.status<>'CERRADA' or (o.items->>'closedAt')::timestamptz>now()-interval '20 minutes')));
  return jsonb_build_object('role',who,'revision',rev,'config',cfg,'orders',rows_out,'codes',access_map,'validTable',qr_ok);
end $$;

notify pgrst, 'reload schema';
