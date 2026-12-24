-- Run after tenant_boundary in one transaction, under the maintenance lock.
-- Old PINs must never be accepted as an alternative to Supabase Auth.
create function nig_private.without_legacy_access(doc jsonb) returns jsonb
language sql immutable strict set search_path='' as $$
  select ((doc - 'masterKey' - 'adminPin' - 'admin_pin' - 'pin')
             #- '{settings,adminPin}' #- '{settings,admin_pin}' #- '{settings,masterKey}')
    || case when jsonb_typeof(doc->'waiters')='array'
       then jsonb_build_object('waiters',coalesce((
         select jsonb_agg(w - 'pin' order by pos)
         from jsonb_array_elements(doc->'waiters') with ordinality as t(w,pos)
       ),'[]'::jsonb)) else '{}'::jsonb end
$$;
revoke all on function nig_private.without_legacy_access(jsonb) from public,anon,authenticated;

create function nig_private.clean_state_access() returns trigger
language plpgsql set search_path='' as $$
begin
  new.payload:=nig_private.without_legacy_access(new.payload);
  return new;
end $$;
revoke all on function nig_private.clean_state_access() from public,anon,authenticated;

-- Covers old imports as well as the registration and settings paths.
create trigger clean_state_access before insert or update of payload on public.nigusina_state
  for each row execute function nig_private.clean_state_access();

update public.nigusina_state
  set payload=nig_private.without_legacy_access(payload),updated_at=clock_timestamp()
  where payload is distinct from nig_private.without_legacy_access(payload);
update public.nigusina_restaurants set admin_pin='' where admin_pin<>'';
alter table public.nigusina_restaurants add constraint no_legacy_pin check (admin_pin='');

-- Provision only known, confirmed Supabase identities via a trusted DB operator.
-- No public grant. A second operator action is needed to replace a role.
create function nig_private.enroll_operator(person uuid, restaurant text, job text) returns void
language plpgsql set search_path='' as $$
begin
  if person is null or restaurant is null or job is null or
    job not in ('commercial','owner','kitchen','staff') or
    (job='commercial') is distinct from (restaurant='*') then
    raise exception 'invalid enrollment';
  end if;
  perform 1 from auth.users where id=person and email is not null and email_confirmed_at is not null for update;
  if not found then raise exception 'unverified operator'; end if;
  if restaurant<>'*' and not exists(select from public.nigusina_restaurants where slug=restaurant) then
    raise exception 'unknown tenant';
  end if;
  if exists(select from nig_private.members where uid=person and
      ((kind='commercial')<>(job='commercial') or (tenant=restaurant and kind<>job))) then
    raise exception 'incompatible role';
  end if;
  insert into nig_private.members(uid,tenant,kind) values(person,restaurant,job)
    on conflict(uid,tenant) do nothing;
end $$;
revoke all on function nig_private.enroll_operator(uuid,text,text) from public,anon,authenticated;
notify pgrst, 'reload schema';
