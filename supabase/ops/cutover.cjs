// Compose the reviewed migrations and their release checks. No network I/O.
// Submit the result as ONE transaction. Never split on semicolons or log the SQL.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const sql = (name) =>
  readFileSync(join(__dirname, name + ".sql"), "utf8")
    .trim()
    .replace(/;$/, "");
const checks = (name) => `
do $check$
begin
  if exists (select from (${sql(name)}) as counts
    cross join lateral jsonb_each_text(to_jsonb(counts)) v where v.value::bigint <> 0)
    then raise exception 'failed ${name}'; end if;
end $check$;`;

// Use exactly the same canonical JSON as the encrypted snapshot, under the write lock.
const canonical = sql("business_snapshot")
  .replace(/^--.*$/gm, "")
  .split("select encode(sha256(bytes)")[0];
assert(canonical.includes("snapshot as materialized") && !canonical.includes("$1"));
const fingerprint = canonical + "select encode(sha256(bytes),'hex') from snapshot";
module.exports = function cutover(checksum, operators, demos = []) {
  assert.match(checksum, /^[a-f0-9]{64}$/);
  assert(Array.isArray(operators) && operators.length > 0);
  assert(Array.isArray(demos) && new Set(demos).size === demos.length);
  for (const slug of demos) {
    assert(["nigusina", "aguabucina"].includes(slug));
    assert(!operators.some((x) => x.tenant === slug));
  }
  const demoGrants = demos
    .map(
      (slug) => `
insert into nig_private.demo_access(tenant,uid)
  select '${slug}',uid from pg_temp.release_roles where kind='commercial';`,
    )
    .join("");
  const planned = operators.map(({ emailHash, tenant, kind }) => {
    assert.match(emailHash, /^[a-f0-9]{64}$/);
    assert.match(tenant, /^(\*|[a-z0-9][a-z0-9-]{0,62})$/);
    assert(["commercial", "owner", "kitchen"].includes(kind));
    assert.equal(tenant === "*", kind === "commercial");
    return `('${emailHash}','${tenant}','${kind}')`;
  });
  return `set local time zone 'UTC';
set local lock_timeout='5s';
lock table public.nigusina_restaurants,public.nigusina_state,public.nigusina_orders,public.nigusina_payments in access exclusive mode;
${checks("preflight")}
do $snapshot$
begin
  if (${fingerprint}) is distinct from '${checksum}' then raise exception 'backup mismatch'; end if;
end $snapshot$;
create temporary table release_roles (
  email_hash text, tenant text, kind text, uid uuid,
  primary key(tenant,kind), unique(tenant,email_hash)
) on commit drop;
insert into pg_temp.release_roles(email_hash,tenant,kind) values ${planned.join(",")};
do $roles$
declare r record; person uuid;
begin
  for r in select * from pg_temp.release_roles loop
    select id into strict person from auth.users where
      encode(sha256(convert_to(lower(btrim(email)), 'UTF8')), 'hex')=r.email_hash
      and email_confirmed_at is not null and deleted_at is null
      and (banned_until is null or banned_until<=now()) for update;
    update pg_temp.release_roles set uid=person where kind=r.kind and tenant=r.tenant;
  end loop;
exception when no_data_found or too_many_rows then raise exception 'unconfirmed operator';
end $roles$;
${sql("../migrations/20261224015703_tenant_boundary")};
${sql("../migrations/20261224035831_retire_legacy_access")};
${sql("../migrations/20261224192500_demo_sessions")};
do $apply$
declare r record;
begin
  for r in select * from pg_temp.release_roles loop
    perform nig_private.enroll_operator(r.uid,r.tenant,r.kind);
  end loop;
  if (select count(*) from nig_private.members) <> (select count(*) from pg_temp.release_roles)
    or (select count(*) from nig_private.tables where active) <>
       (select count(distinct access_code) from nig_private.tables where active)
    then raise exception 'assignment mismatch'; end if;
end $apply$;
${demoGrants}
${checks("acceptance")}
notify pgrst, 'reload schema';`;
};
