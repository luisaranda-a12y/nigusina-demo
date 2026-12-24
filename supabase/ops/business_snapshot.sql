-- Query with bound parameters. $1 is the recovery recipient's PUBLIC OpenPGP key.
-- $2 is the expected SHA-256 hex digest or NULL for the metadata-only first call.
-- $3 is the zero-based part number. Each part uses an independent encryption envelope.
-- A missing row, a changed hash or failed decryption invalidates the entire run.
-- This snapshot is for the four legacy tables, before the tenant_boundary migration.
with data as (select jsonb_build_object(
'nigusina_restaurants',coalesce((select jsonb_agg(to_jsonb(r)-'admin_pin' order by r.slug) from public.nigusina_restaurants r),'[]'),
'nigusina_payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from public.nigusina_payments p),'[]'),
'nigusina_orders',coalesce((select jsonb_agg(to_jsonb(o) order by o.id) from public.nigusina_orders o),'[]'),
'nigusina_state',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'updated_at',d.updated_at,'payload',
 ((d.payload-'masterKey'-'adminPin'-'admin_pin'-'pin') #- '{settings,adminPin}' #- '{settings,admin_pin}' #- '{settings,masterKey}') ||
 case when jsonb_typeof(d.payload->'waiters')='array' then jsonb_build_object('waiters',coalesce((select jsonb_agg(w-'pin' order by i) from jsonb_array_elements(d.payload->'waiters') with ordinality a(w,i)),'[]')) else '{}'::jsonb end) order by d.id)
 from public.nigusina_state d),'[]')) as doc),
snapshot as materialized (select convert_to(doc::text,'utf8') as bytes from data where doc::text !~* '"(masterKey|adminPin|admin_pin|password|service_role|secret|token|pin)"\s*:')
select encode(sha256(bytes),'hex') checksum,octet_length(bytes) total,
  case when $2::text is not null then encode(extensions.pgp_pub_encrypt_bytea(
    substring(bytes from ($3::integer*100000+1) for 100000),extensions.dearmor($1::text),
    'cipher-algo=aes256,compress-algo=1'),'base64') end protected_backup
from snapshot
where ($2::text is null or encode(sha256(bytes),'hex')=$2)
  and $3::integer>=0 and $3::integer*100000 < octet_length(bytes);
