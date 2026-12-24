-- One approved demo import, after cutover and before reopening. Bind $1 to
-- the private, reviewed JSON fragment. Verify a single returned row. An empty
-- result requires manual reconciliation. A repeat leaves both documents intact.
with approved as materialized (select $1::jsonb as doc),
incoming as (
  select doc->'corporate' as brand, doc->'settings' as design,
         doc->'drink' as product, doc->'staff' as person
  from approved
  where octet_length(doc::text) < 1000000
    and doc::text !~* '"(masterKey|adminPin|admin_pin|password|service_role|secret|token|pin)"\s*:'
    and (doc->'corporate') - array['logo','theme','size','blue','cyan'] = '{}'::jsonb
    and (doc->'settings') - array['logoDataUrl','design','kitchenMode'] = '{}'::jsonb
    and (doc->'staff') - array['id','name','staffId','photo'] = '{}'::jsonb
    and (doc->'drink') - array['id','nameEs','nameEn','price','image','descEs','descEn','categoryId','available','addons'] = '{}'::jsonb
    and doc#>>'{settings,kitchenMode}' = 'dedicated'
    and jsonb_typeof(doc#>'{settings,design}')='object'
    and (doc#>>'{corporate,size}')::int between 32 and 100
    and doc#>>'{corporate,theme}' in ('white','blue')
    and (doc#>>'{drink,price}')::numeric >= 0 and doc#>'{drink,available}'='true'
    and doc#>'{drink,addons}'='[]'::jsonb
    and doc#>>'{drink,id}' ~ '^[A-Za-z0-9_-]+$' and doc#>>'{staff,id}' ~ '^[A-Za-z0-9_-]+$'
    and doc#>>'{corporate,logo}' like 'data:image/webp;base64,%'
    and doc#>>'{settings,logoDataUrl}' like 'data:image/webp;base64,%'
    and doc#>>'{staff,photo}' like 'data:image/webp;base64,%'
    and doc#>>'{drink,image}' like 'data:image/webp;base64,%'
), existing as materialized (
  select d.payload from public.nigusina_state d cross join incoming i
  where d.id='nigusina' and exists(select 1 from nig_private.active_demos where tenant=d.id)
    and not exists(select 1 from public.nigusina_state where id='__corporate__')
    and not exists(select 1 from public.nigusina_orders where restaurant_slug=d.id and status not in ('CERRADA','RECHAZADO'))
    and jsonb_array_length(d.payload->'products')=7
    and jsonb_array_length(d.payload->'waiters')=3
    and jsonb_array_length(d.payload->'tables')=3
    and exists(select from jsonb_array_elements(d.payload->'categories') c where c->>'id'=i.product->>'categoryId')
    and not exists(select from jsonb_array_elements(d.payload->'products') p where p->>'id'=i.product->>'id')
    and not exists(select from jsonb_array_elements(d.payload->'waiters') w where w->>'id'=i.person->>'id')
  for update of d
), merged as (
  update public.nigusina_state d
  set payload=e.payload || jsonb_build_object(
       'settings',(e.payload->'settings')||i.design,
       'products',(e.payload->'products')||jsonb_build_array(i.product),
       'waiters',(e.payload->'waiters')||jsonb_build_array(i.person)),
      updated_at=clock_timestamp()
  from existing e cross join incoming i where d.id='nigusina'
  returning d.payload
), identity_saved as (
  insert into public.nigusina_state(id,payload)
  select '__corporate__',brand from incoming cross join merged
  returning id
)
select jsonb_array_length(payload->'tables') as seats,
       jsonb_array_length(payload->'products') as products,
       jsonb_array_length(payload->'waiters') as staff
from merged cross join identity_saved;
