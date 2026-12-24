-- Existing tables stay intact. Direct access is denied even when a caller changes a filter.
-- Run transactionally. Requires Supabase Auth and the four existing application tables.
create schema nig_private;
revoke all on schema nig_private from public,anon,authenticated;
alter table public.nigusina_restaurants alter column admin_pin drop default;
alter table public.nigusina_restaurants add column setup_amount numeric;
alter table public.nigusina_orders add column display_number text,
  add column version integer not null default 1, add column archived_at timestamptz;
create unique index order_display_per_tenant on public.nigusina_orders
  (restaurant_slug, (coalesce(display_number,id)));
create index order_table on public.nigusina_orders(restaurant_slug,table_name,created_at desc);
do $$
declare t text;
begin
  foreach t in array array['nigusina_orders','nigusina_state','nigusina_restaurants','nigusina_payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I',t||'_public_all',t);
    execute format('revoke all on public.%I from public,anon,authenticated', t);
    -- No Realtime DELETE payloads for restricted tables.
    if exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime drop table public.%I',t);
    end if;
  end loop;
end $$;

-- Only a trusted database operator can appoint the first operator / restaurant owner.
create table nig_private.members (
  uid uuid not null references auth.users(id) on delete cascade,
  tenant text not null, kind text not null,
  primary key(uid,tenant),
  check ((tenant='*' and kind='commercial') or
    (tenant ~ '^[a-z0-9-]+$' and kind in ('owner','staff','kitchen')))
);
create table nig_private.tables (
  tenant text references public.nigusina_restaurants(slug), seat text,
  access_code uuid not null default gen_random_uuid(), seq integer not null default 0,
  active boolean not null default true, primary key(tenant,seat)
);
create table nig_private.requests (
  tenant text, request_id uuid, seat text not null, device uuid not null,
  receipt jsonb not null, body jsonb not null, account text references public.nigusina_orders(id),
  primary key (tenant,request_id)
);
create index guest_receipts on nig_private.requests(tenant,seat,device,account);
alter table nig_private.members enable row level security;
alter table nig_private.tables enable row level security;
alter table nig_private.requests enable row level security;
revoke all on all tables in schema nig_private from public,anon,authenticated;

-- Handle the old singleton without changing it.
insert into public.nigusina_state(id,payload)
select 'nigusina',payload from public.nigusina_state where id='main'
and exists(select from public.nigusina_restaurants where slug='nigusina')
on conflict do nothing;

create function nig_private.sync_seats(s text, doc jsonb) returns void
language plpgsql set search_path='' as $$
begin
  if jsonb_typeof(doc->'tables') is distinct from 'array' or
     jsonb_typeof(doc->'settings') is distinct from 'object' or
     jsonb_typeof(doc->'products') is distinct from 'array' or
     jsonb_typeof(doc->'categories') is distinct from 'array' or
     coalesce((doc#>>'{settings,taxRate}')::numeric,15) not between 0 and 100
     then raise exception 'invalid configuration'; end if;
  if exists(select from public.nigusina_orders where restaurant_slug=s and
    status not in ('CERRADA','RECHAZADO') and not (doc->'tables' ? table_name))
    then raise exception 'active table'; end if;
  update nig_private.tables set active=false,access_code=gen_random_uuid()
    where tenant=s and active and not (doc->'tables' ? seat);
  insert into nig_private.tables(tenant,seat,seq)
    select s,x,coalesce((doc->'tableAccountSeq'->>x)::int,0)
    from jsonb_array_elements_text(doc->'tables') x
    on conflict(tenant,seat) do update set active=true;
end $$;
select nig_private.sync_seats(r.slug,d.payload)
  from public.nigusina_restaurants r join public.nigusina_state d on d.id=r.slug;

-- Compute all prices and extras using the locked catalog. No client-supplied totals.
create function nig_private.submit(s text,p jsonb,doc jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
 t text:=p->>'seat'; rid uuid:=(p->>'request')::uuid; dev uuid:=(p->>'device')::uuid;
 payload jsonb:=p-'qr'-'device'; prior nig_private.requests; o public.nigusina_orders;
 line jsonb; product jsonb; extras jsonb; unit numeric; qty int; total numeric:=0;
 lines jsonb:='[]'; rounds jsonb:='[]'; n int; num int; notes text:=left(coalesce(p->>'notes',''),600);
 receipt jsonb; waiter jsonb; added jsonb; saved jsonb;
begin
  perform 1 from nig_private.tables where tenant=s and seat=t and active and access_code=(p->>'qr')::uuid for update;
  if not found or rid is null or dev is null then raise insufficient_privilege; end if;
  select * into prior from nig_private.requests where tenant=s and request_id=rid;
  if found then
    if prior.device<>dev or prior.body<>payload then raise exception 'request conflict'; end if;
    return prior.receipt;
  end if;
  if octet_length(p::text)>80000 or coalesce(jsonb_array_length(p->'cart'),0) not between 1 and 60 then raise exception 'empty or large cart'; end if;
  select * into o from public.nigusina_orders
    where restaurant_slug=s and table_name=t and status not in ('CERRADA','RECHAZADO')
    order by created_at desc limit 1 for update;
  if o.id is not null then
    if o.status not in ('SERVIDO','PENDIENTE') then raise exception 'wait for service'; end if;
    rounds:=coalesce(o.items->'rounds',jsonb_build_array(jsonb_build_object(
      'roundNumber',1,'items',o.items,'subtotal',o.subtotal,'status',o.status,'createdAt',o.created_at)));
  end if;
  n:=jsonb_array_length(rounds)+1;
  if n>60 then raise exception 'round limit'; end if;
  for line in select value from jsonb_array_elements(p->'cart') loop
    select value into product from jsonb_array_elements(doc->'products')
      where value->>'id'=line->>'productId' and value->'available'='true'::jsonb;
    qty:=(line->>'qty')::int;
    if product is null or coalesce(qty,0) not between 1 and 99 or (product->>'price')::numeric<0 then
      raise exception 'invalid product'; end if;
    select coalesce(jsonb_agg(value),'[]'),round((product->>'price')::numeric+coalesce(sum((value->>'price')::numeric),0),2)
      into extras,unit from jsonb_array_elements(product->'addons')
      where (line->'addonIds') ? (value->>'id');
    if jsonb_array_length(extras)<>coalesce(jsonb_array_length(line->'addonIds'),0)
      or unit is null or unit<0 or (select count(*) from jsonb_array_elements(extras) where value->>'type'='single')>1
      then raise exception 'invalid addons'; end if;
    total:=total+unit*qty;
    lines:=lines||jsonb_build_object('productId',product->'id','nameEs',product->'nameEs','nameEn',product->'nameEn',
      'qty',qty,'basePrice',product->'price','addons',extras,'unitPrice',unit,'lineTotal',unit*qty,
      'round',n,'note',left(coalesce(line->>'note',''),300));
  end loop;
  if total is distinct from (p->>'expected')::numeric then raise exception 'changed price'; end if;
  added:=jsonb_build_object('roundNumber',n,'items',lines,'subtotal',total,'createdAt',now(),'status','PENDIENTE','kitchenNotes',notes);
  if o.id is null then
    loop
      update nig_private.tables set seq=seq+1 where tenant=s and seat=t returning seq into num;
      o.display_number:='CTA-M'||coalesce(nullif(upper(regexp_replace(t,'[^a-zA-Z0-9]','','g')),''),'X')||'-'||case when num<10 then '0' else '' end||num;
      exit when not exists(select from public.nigusina_orders where restaurant_slug=s and coalesce(display_number,id)=o.display_number);
    end loop;
    select value into waiter from jsonb_array_elements(doc->'waiters') where value->>'id'=doc->'tableWaiterMap'->>t;
    saved:=jsonb_build_object('_v',2,'rounds',jsonb_build_array(added),'flatItems',lines,
      'taxRate',coalesce(doc#>'{settings,taxRate}','15'),'waiterName',waiter->'name','waiterId',waiter->'id',
      'managerName',doc#>'{settings,currentManager}');
    insert into public.nigusina_orders(id,display_number,restaurant_slug,table_name,items,note,subtotal,verify_code,prep_time)
      values(gen_random_uuid()::text,o.display_number,s,t,saved,notes,total,'NG-'||upper(left(gen_random_uuid()::text,6)),
        coalesce(doc#>>'{settings,prepTime}','15–20 min')) returning * into o;
  else
    saved:=case when jsonb_typeof(o.items)='object' then o.items else jsonb_build_object('flatItems',o.items) end;
    update public.nigusina_orders set status='PENDIENTE',subtotal=subtotal+total,version=version+1,
      note=concat_ws(' | ',nullif(note,''),nullif(notes,'')),
      items=saved||jsonb_build_object('_v',2,'rounds',rounds||added,'flatItems',(saved->'flatItems')||lines)
      where id=o.id and restaurant_slug=s returning * into o;
  end if;
  receipt:=jsonb_build_object('id',o.id,'number',coalesce(o.display_number,o.id),'round',n,'code',o.verify_code,'prep',o.prep_time,'lines',lines,'total',total);
  insert into nig_private.requests values(s,rid,t,dev,receipt,payload,o.id);
  return receipt;
end $$;

create function nig_private.commercial(op text, p jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  s text:=p->>'slug'; d jsonb:=p->'data'; r public.nigusina_restaurants; pay public.nigusina_payments;
  cfg jsonb; link text; user_id uuid; plan constant text:='Plan Pro ($299 + $59/mes)';
begin
  if op='dashboard' then
    return jsonb_build_object(
      'restaurants',coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at) from
        (select slug,name,status,created_at,plan_name,monthly_amount,setup_amount,currency,next_due_date,payment_link,owner_phone
          from public.nigusina_restaurants) c),'[]'),
      'payments',coalesce((select jsonb_agg(to_jsonb(b) order by b.paid_at desc) from public.nigusina_payments b),'[]'),
      'identity',(select payload from public.nigusina_state where id='__corporate__'),
      'billing',(select jsonb_build_object('stripePro59',payload->'stripePro59','stripeSetup299',payload->'stripeSetup299',
          'manualPayInfo',payload->'manualPayInfo') from public.nigusina_state where id='superadmin_config'));
  elsif op in ('billing','identity') then
    if op='identity' then
      if length(d->>'logo')>900000 or
         coalesce(d->>'logo','') !~ '^(|data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+)$'
        then raise exception 'logo'; end if;
      cfg:=d;
    else
      foreach link in array array[d->>'stripePro59',d->>'stripeSetup299'] loop
        if coalesce(link,'') !~ '^(|https://buy\.stripe\.com/[A-Za-z0-9_-]+)$' then raise exception 'link'; end if;
      end loop;
      cfg:=jsonb_build_object('stripePro59',d->'stripePro59','stripeSetup299',d->'stripeSetup299','manualPayInfo',d->'manualPayInfo');
    end if;
    insert into public.nigusina_state as a(id,payload) values(case op when 'billing' then 'superadmin_config' else '__corporate__' end,cfg)
      on conflict(id) do update set payload=a.payload||excluded.payload,updated_at=clock_timestamp();
  elsif op='register' then
    if s !~ '^[a-z0-9][a-z0-9-]{0,62}$' or s='main' or coalesce(length(trim(d->>'name')),0)=0 then raise exception 'slug'; end if;
    if nullif(p->>'owner','') is null then raise no_data_found; else
      select id into strict user_id from auth.users where lower(email)=lower(p->>'owner') and email_confirmed_at is not null;
      if exists(select from nig_private.members where uid=user_id and tenant='*') then raise insufficient_privilege; end if;
    end if;
    insert into public.nigusina_restaurants(slug,name,admin_pin,plan_name,setup_amount,monthly_amount,currency,next_due_date,owner_phone,payment_link)
      values(s,d->>'name','',plan,299,59,'USD',coalesce((d->>'next_due_date')::date,(current_date+interval '1 month')::date),d->>'owner_phone',d->>'payment_link');
    insert into public.nigusina_state(id,payload) values(s,p->'config');
    perform nig_private.sync_seats(s,p->'config');
    if user_id is not null then insert into nig_private.members values(user_id,s,'owner'); end if;
  elsif op='toggle' then
    if p->>'status' not in ('ACTIVO','PAUSADO') then raise exception 'status'; end if;
    update public.nigusina_restaurants set status=p->>'status' where slug=s;
    if not found then raise exception 'unknown tenant'; end if;
  elsif op='contract' then
    select * into strict r from public.nigusina_restaurants where slug=s for update;
    if d->>'plan_name' is distinct from r.plan_name and d->>'plan_name' is distinct from plan then raise exception 'plan'; end if;
    if d->>'plan_name'=plan and r.plan_name<>plan then
      r.setup_amount:=299; r.monthly_amount:=59; r.currency:='USD';
    end if;
    update public.nigusina_restaurants set name=d->>'name',plan_name=d->>'plan_name',monthly_amount=r.monthly_amount,
      setup_amount=r.setup_amount,currency=r.currency,next_due_date=(d->>'next_due_date')::date,
      owner_phone=d->>'owner_phone',payment_link=d->>'payment_link' where slug=s;
  elsif op in ('record','confirm') then
    if op='record' then
      if (d->>'amount')::numeric<=0 or d->>'currency' not in ('USD','HNL') or d->>'status' not in ('CONFIRMADO','POR_VERIFICAR') then raise exception 'payment'; end if;
      insert into public.nigusina_payments(id,restaurant_slug,restaurant_name,concept,amount,currency,method,reference_code,proof_image,status,notes)
        values(d->>'id',s,(select name from public.nigusina_restaurants where slug=s),d->>'concept',round((d->>'amount')::numeric,2),
        d->>'currency',d->>'method',d->>'reference_code',d->>'proof_image',d->>'status',d->>'notes') returning * into pay;
    else
      update public.nigusina_payments set status='CONFIRMADO' where id=p->>'id' and status='POR_VERIFICAR' returning * into pay;
      if not found then raise exception 'already confirmed'; end if;
    end if;
    if pay.status='CONFIRMADO' and pay.concept='Mensualidad' then
      update public.nigusina_restaurants set next_due_date=(greatest(current_date,next_due_date)+interval '1 month')::date,status='ACTIVO'
        where slug=pay.restaurant_slug and currency=pay.currency and monthly_amount=pay.amount;
      if not found then raise exception 'payment mismatch'; end if;
    end if;
  else raise insufficient_privilege;
  end if;
  return '{"ok":true}';
end $$;

create function nig_private.transition(s text, p jsonb, who text) returns jsonb
language plpgsql set search_path='' as $$
declare
  o public.nigusina_orders; target text:=p->>'status'; x jsonb; staff jsonb; tip numeric;
begin
  select * into strict o from public.nigusina_orders where restaurant_slug=s and id=p->>'id' for update;
  if o.version is distinct from (p->>'version')::int or o.status in ('CERRADA','RECHAZADO')
    then raise exception 'stale'; end if;
  if who='guest' then
    if target is distinct from 'PIDIO_CUENTA' or o.status not in ('SERVIDO','LISTO')
      or not exists(select from nig_private.requests where tenant=s and account=o.id and device=(p->>'device')::uuid and seat=p->>'seat')
      then raise insufficient_privilege; end if;
  elsif who='kitchen' then
    if o.status<>'EN_COCINA' or target is distinct from 'LISTO' then raise insufficient_privilege; end if;
  elsif who in ('owner','staff') then
    if not coalesce((o.status='PENDIENTE' and target in ('EN_COCINA','RECHAZADO')) or
      (o.status='EN_COCINA' and target='LISTO') or (o.status='LISTO' and target='SERVIDO') or
      (who='owner' and (target='CERRADA' or target=o.status)),false) then raise insufficient_privilege; end if;
  else raise insufficient_privilege;
  end if;
  x:=case when jsonb_typeof(o.items)='object' then o.items else jsonb_build_object('_v',2,'flatItems',o.items) end;
  if who='owner' and p ? 'waiter' then
    select w into staff from public.nigusina_state a, lateral jsonb_array_elements(a.payload->'waiters') w where a.id=s and w->>'id'=p->>'waiter';
    x:=x||jsonb_build_object('waiterName',staff->'name','waiterId',staff->'id');
  end if;
  if target='CERRADA' then
    tip:=round((p->>'tip')::numeric,2);
    if tip is null or tip not between 0 and 999999 then raise exception 'invalid tip'; end if;
    x:=x||jsonb_build_object('closedAt',now(),'paymentMethod',left(p->>'method',60),'tipAmount',tip);
  end if;
  -- A rejected additional round must not void earlier served food.
  if target='RECHAZADO' and jsonb_array_length(x->'rounds')>1 and
     exists(select from jsonb_array_elements(x->'rounds') where value->>'status'='SERVIDO') then
    x:=x||jsonb_build_object('rejectedRounds',coalesce(x->'rejectedRounds','[]')||
       (select jsonb_agg(value) from jsonb_array_elements(x->'rounds') where value->>'status'='PENDIENTE'),
       'rounds',(select jsonb_agg(value) from jsonb_array_elements(x->'rounds') where value->>'status'='SERVIDO'),
       'flatItems',(select jsonb_agg(i) from jsonb_array_elements(x->'rounds') r, lateral jsonb_array_elements(r->'items') i where r->>'status'='SERVIDO'));
    update public.nigusina_orders set status='SERVIDO',items=x,version=version+1,
      subtotal=(select sum((value->>'subtotal')::numeric) from jsonb_array_elements(x->'rounds'))
      where id=o.id and restaurant_slug=s;
    return '{"ok":true}';
  end if;
  if target in ('EN_COCINA','LISTO','SERVIDO','RECHAZADO') and x ? 'rounds' then
    x:=jsonb_set(x,'{rounds}',(select jsonb_agg(case when a->>'status' in ('PENDIENTE','EN_COCINA','LISTO')
      then a||jsonb_build_object('status',target) else a end order by i) from jsonb_array_elements(x->'rounds') with ordinality as z(a,i)));
  end if;
  update public.nigusina_orders set version=version+1,items=x,status=target where id=o.id and restaurant_slug=s;
  return '{"ok":true}';
end $$;

create function nig_private.route(op text,p jsonb) returns jsonb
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
    if who='commercial' then return nig_private.commercial(op,p); end if;
    select kind into who from nig_private.members where uid=usr and tenant=s;
    if who is null or (p->>'view'='admin' and who<>'owner') then raise insufficient_privilege; end if;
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

revoke all on all functions in schema nig_private from public,anon,authenticated;
grant usage on schema nig_private to anon,authenticated;
grant execute on function nig_private.route(text,jsonb) to anon,authenticated;
create function public.nigusina_api(op text, p jsonb) returns jsonb
language sql security invoker set search_path='' as $$ select nig_private.route(op,p) $$;
revoke all on function public.nigusina_api(text,jsonb) from public;
grant execute on function public.nigusina_api(text,jsonb) to anon,authenticated;
notify pgrst, 'reload schema';
