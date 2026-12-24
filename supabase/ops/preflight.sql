-- Read-only business checks before any migration. All counts must be zero.
-- Defer cutover while open checks exist, even if the rows are valid.
with menus as (
 select r.slug, coalesce(d.payload,legacy.payload) doc
 from public.nigusina_restaurants r
 left join public.nigusina_state d on d.id=r.slug
 left join public.nigusina_state legacy on legacy.id='main' and r.slug='nigusina'
), seats as (
 select slug, value as seat from menus, lateral jsonb_array_elements(
 case when jsonb_typeof(doc->'tables')='array' then doc->'tables' else '[]' end)
)
select
 (select count(*) from menus where slug !~ '^[a-z0-9][a-z0-9-]{0,62}$' or slug='main') invalid_identifiers,
 (select count(*) from menus where doc is null
    or jsonb_typeof(doc->'settings') is distinct from 'object'
    or jsonb_typeof(doc->'products') is distinct from 'array'
    or jsonb_typeof(doc->'categories') is distinct from 'array'
    or jsonb_typeof(doc->'tables') is distinct from 'array') invalid_menus,
 (select count(*) from seats where jsonb_typeof(seat)<>'string' or btrim(seat#>>'{}')='') invalid_seats,
 (select count(*) from (select slug,seat from seats group by slug,seat having count(*)>1) dup) duplicated_seats,
 (select count(*) from public.nigusina_orders where status not in ('CERRADA','RECHAZADO')) open_checks,
 (select count(*) from public.nigusina_orders o where not exists
    (select from menus where slug=o.restaurant_slug)) orphan_orders,
 (select count(*) from public.nigusina_payments p where not exists
    (select from menus where slug=p.restaurant_slug)) orphan_payments;
