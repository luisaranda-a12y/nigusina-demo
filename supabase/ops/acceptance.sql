-- Run as database operator before enabling the new application. No personal data.
with app as (
 select unnest(array['nigusina_restaurants','nigusina_payments','nigusina_orders','nigusina_state']) as rel
), expected as (
 select r.slug, t.seat from public.nigusina_restaurants r
 join public.nigusina_state d on d.id=r.slug
 cross join lateral jsonb_array_elements_text(d.payload->'tables') as t(seat)
), actual as (
 select tenant, seat from nig_private.tables where active
), operators as (
 select m.tenant,m.kind from nig_private.members m join auth.users u on m.uid=u.id
 where u.email_confirmed_at is not null and u.deleted_at is null
   and (u.banned_until is null or u.banned_until<=now())
 union all
 select d.tenant,j.kind from nig_private.active_demos d
 join auth.users u on u.id=d.uid
 cross join (values ('owner'),('kitchen')) as j(kind)
 where u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
)
select
 (select count(*) from app where not (select relrowsecurity from pg_class where oid=('public.'||rel)::regclass)
   or has_table_privilege('anon','public.'||rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
   or has_table_privilege('authenticated','public.'||rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) exposed_tables,
 (select count(*) from pg_policies p join app a on a.rel=p.tablename
    where p.schemaname='public' and p.cmd='ALL' and p.qual='true') old_policies,
 (select count(*) from pg_publication_tables p join app a on a.rel=p.tablename
    where p.schemaname='public' and p.pubname='supabase_realtime') direct_realtime,
 (select count(*) from public.nigusina_restaurants where admin_pin<>'') old_pin_rows,
 (select count(*) from public.nigusina_state where payload is distinct from
    nig_private.without_legacy_access(payload)) old_access_fields,
 (select count(*) from ((select * from expected except select * from actual)
    union all (select * from actual except select * from expected)) delta) seat_mismatches,
 (select count(*) from public.nigusina_restaurants r where not exists
    (select from public.nigusina_state d where d.id=r.slug)) missing_menu,
 (select count(*) from public.nigusina_restaurants r where not exists
    (select from operators o where o.tenant=r.slug and o.kind='owner')) missing_owner,
 (select count(*) from public.nigusina_restaurants r where r.status='ACTIVO' and not exists
    (select from operators o where o.tenant=r.slug and o.kind='kitchen')) missing_kitchen,
 (not exists(select from operators where tenant='*' and kind='commercial'))::integer missing_commercial;
