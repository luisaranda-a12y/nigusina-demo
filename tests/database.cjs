// The harness accepts only a disposable Unix socket and creates a fresh database.
const { Pool, Client } = require("pg"),
  fs = require("node:fs"),
  { randomUUID } = require("node:crypto");
const base = { host: process.env.QA_SOCKET, port: 5477, database: "postgres" };
async function setup() {
  if (!base.host?.startsWith("/"))
    throw Error("QA_SOCKET must be a disposable local PG17 Unix socket directory");
  const init = new Client(base);
  await init.connect();
  const database = "qa_" + randomUUID().replaceAll("-", "");
  await init.query("create database " + database);
  for (const role of ["anon", "authenticated"])
    if (!(await init.query("select from pg_roles where rolname=$1", [role])).rowCount)
      await init.query("create role " + role + " nologin");
  await init.end();
  const pool = new Pool({ ...base, database });
  await pool.query(`
   create schema auth;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now());
   create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
   create function auth.jwt() returns jsonb language sql as $$ select current_setting('request.jwt.claims')::jsonb $$;
   create function auth.uid() returns uuid language sql as $$ select (auth.jwt()->>'sub')::uuid $$;
 `);
  await pool.query(fs.readFileSync("supabase/qa/base.sql", "utf8"));
  const tables = ["nigusina_restaurants", "nigusina_state", "nigusina_orders", "nigusina_payments"];
  for (const t of tables)
    await pool.query(
      "grant all on " +
        t +
        " to anon,authenticated; create policy " +
        t +
        "_public_all on " +
        t +
        " for all using(true) with check(true)",
    );
  await pool.query(`insert into nigusina_restaurants(slug,name,plan_name,monthly_amount)values('legacy','Archivo','Histórico',89);
   insert into nigusina_state(id,payload)values('legacy','{"settings":{},"tables":["1"],"products":[],"categories":[]}');
   insert into nigusina_orders(id,table_name,restaurant_slug,status)values('CTA-M1-01','1','legacy','CERRADA');`);
  // Synthetic, disposable markers only. Legacy contents must disappear without
  // altering menus, pricing, staffing or historic service.
  await pool.query(`update nigusina_restaurants set admin_pin=gen_random_uuid()::text where slug='legacy';
     update nigusina_state set payload=jsonb_set(payload,'{settings,adminPin}',to_jsonb(gen_random_uuid()))
        ||jsonb_build_object('waiters',jsonb_build_array(jsonb_build_object('id','sample','pin',gen_random_uuid()))) where id='legacy';
     insert into nigusina_state(id,payload) values ('superadmin_config',jsonb_build_object('masterKey',gen_random_uuid(),'manualPayInfo','preserved'));`);
  for (const f of fs
    .readdirSync("supabase/migrations")
    .filter((x) => x.endsWith(".sql"))
    .sort()) {
    const sql = fs.readFileSync("supabase/migrations/" + f, "utf8");
    try {
      await pool.query("begin;" + sql + ";commit");
    } catch (e) {
      console.log("Migration line", sql.slice(0, +e.position - 7).split("\n").length);
      throw e;
    }
  }
  const actors = {};
  for (const [name, role, tenant] of [
    ["operator", "commercial", "*"],
    ["alpha"],
    ["beta"],
    ["cook", "kitchen", "alpha"],
    ["staff", "staff", "alpha"],
    ["unknown"],
  ]) {
    const a = (actors[name] = { sub: randomUUID(), session_id: randomUUID() });
    await pool.query("insert into auth.users(id,email)values($1,$2)", [a.sub, name + "@example.invalid"]);
    await pool.query("insert into auth.sessions values($1,$2)", [a.session_id, a.sub]);
    if (role) await pool.query("insert into nig_private.members values($1,$2,$3)", [a.sub, tenant, role]);
  }
  async function rpc(actor, op, p) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role " + (actor ? "authenticated" : "anon"));
      await client.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(actor || {})]);
      const { rows } = await client.query("select public.nigusina_api($1,$2) as result", [op, p]);
      await client.query("commit");
      return rows[0].result;
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  }
  return { pool, rpc, actors, tables };
}
module.exports = { setup };
