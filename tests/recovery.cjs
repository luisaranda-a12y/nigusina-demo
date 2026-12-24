// Local, transaction-only restore drill. Never connects to the hosted project.
// Execute from the repo root with QA_SOCKET and the path to a private recovery directory.
// The plaintext stays out of logs, Git and regular files.
const { Client } = require("pg");
const { randomUUID, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const cutover = require("../supabase/ops/cutover.cjs");
const read = (file) => fs.readFileSync(file, "utf8");
const home = process.argv[2];
let phase = "archive";
function openArchive() {
  assert(home && path.isAbsolute(home));
  const meta = JSON.parse(read(path.join(home, "manifest.json")));
  assert.equal(meta.format, "NIGUSINA business v1");
  assert(Number.isSafeInteger(meta.parts) && meta.parts > 0 && meta.parts <= 10000);
  const bytes = Buffer.concat(
    Array.from({ length: meta.parts }, (_, i) =>
      execFileSync(
        "gpg",
        [
          "--batch",
          "--quiet",
          "--homedir",
          path.join(home, "key"),
          "--decrypt",
          path.join(home, "archive", String(i).padStart(4, "0") + ".gpg"),
        ],
        { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 2 * 1024 * 1024 },
      ),
    ),
  );
  assert.equal(bytes.length, meta.total);
  assert(createHash("sha256").update(bytes).digest("hex") === meta.checksum);
  console.log("PASS encrypted archive", meta.parts, "parts,", bytes.length, "bytes, SHA-256");
  return bytes.toString("utf8");
}
const sql = (name) => read("supabase/ops/" + name + ".sql");
const check = (row) => assert(Object.values(row).every((v) => Number(v) === 0));
// Called inside the existing isolated transaction, just before rollback.
async function exerciseService(c) {
  const decode = require("./qr.cjs");
  const accounts = (
    await c.query(`select tenant,kind,uid as sub,gen_random_uuid() as session_id from nig_private.members
      union all select d.tenant,k.kind,d.uid,gen_random_uuid() from nig_private.active_demos d
      cross join (values ('owner'),('kitchen')) as k(kind)`)
  ).rows;
  for (const a of accounts) await c.query("insert into auth.sessions values ($1,$2)", [a.session_id, a.sub]);
  async function rpc(who, op, payload) {
    await c.query("set local role " + (who ? "authenticated" : "anon"));
    await c.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(who || {})]);
    const { rows } = await c.query("select public.nigusina_api($1,$2) as val", [op, payload]);
    await c.query("reset role");
    return rows[0].val;
  }
  const dash = await rpc(
    accounts.find((a) => a.kind === "commercial"),
    "dashboard",
    { view: "superadmin" },
  );
  let services = 0,
    expected = 0;
  for (const { slug, status } of dash.restaurants) {
    if (status !== "ACTIVO") continue;
    const owner = accounts.find((a) => a.kind === "owner" && a.tenant === slug),
      cook = accounts.find((a) => a.kind === "kitchen" && a.tenant === slug);
    const settings = await rpc(owner, "snapshot", { slug, view: "admin" });
    expected += settings.config.tables.length;
    for (const seat of settings.config.tables) {
      const guest = { slug, seat, view: "client", device: randomUUID(), qr: settings.codes[seat] };
      const link = new URL("https://nigusina-demo.vercel.app/");
      link.search = new URLSearchParams({ r: slug, mesa: seat });
      link.hash = "q=" + guest.qr;
      for (const px of [240, 420]) assert(decode(link.href, px) === link.href);
      const menu = await rpc(null, "snapshot", guest);
      assert(menu.validTable);
      const food = menu.config.products.find((x) => x.available === true);
      assert(food);
      const rec = await rpc(null, "submit", {
        ...guest,
        request: randomUUID(),
        cart: [{ productId: food.id, qty: 1, addonIds: [] }],
        expected: food.price,
      });
      const ticket = { slug, id: rec.id, view: "admin" };
      await rpc(owner, "status", { ...ticket, version: 1, status: "EN_COCINA" });
      const incoming = await rpc(cook, "snapshot", { slug, view: "cocina" });
      assert(incoming.orders.some((t) => t.id === rec.id));
      await rpc(cook, "status", { ...ticket, view: "cocina", version: 2, status: "LISTO" });
      await rpc(owner, "status", { ...ticket, version: 3, status: "SERVIDO" });
      await rpc(null, "status", { ...guest, id: rec.id, version: 4, status: "PIDIO_CUENTA" });
      await rpc(owner, "status", { ...ticket, version: 5, status: "CERRADA", tip: 0, method: "test" });
      const closed = await rpc(null, "snapshot", guest);
      assert(closed.orders.some((t) => t.id === rec.id && t.status === "CERRADA"));
      services++;
    }
  }
  assert.equal(services, expected);
  console.log(
    "PASS isolated QR at two sizes, menu, verified seat, ticket, KDS, service & close for",
    services,
    "tables",
  );
}

async function run() {
  const snapshot = openArchive();
  phase = "isolated connection";
  assert(process.env.QA_SOCKET?.startsWith("/"));
  const opts = { host: process.env.QA_SOCKET, port: 5477, database: "postgres" };
  const admin = new Client(opts);
  await admin.connect();
  const name = "restore_" + randomUUID().replaceAll("-", "");
  try {
    assert(
      (
        await admin.query(
          "select inet_server_addr() is null and current_setting('server_version_num')::integer/10000=17 as ok",
        )
      ).rows[0].ok,
    );
    await admin.query("create database " + name + " template template0");
  } finally {
    await admin.end();
  }
  const c = new Client({ ...opts, database: name });
  await c.connect();
  const ask = async (s, a) => (await c.query(s, a)).rows[0];
  try {
    await c.query(
      "begin;set local time zone 'UTC'; set local log_statement='none';set local log_parameter_max_length_on_error=0; set local log_min_error_statement='panic';",
    );
    await c.query(`create schema auth;
  create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,
    banned_until timestamptz,deleted_at timestamptz);
  create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
  create function auth.jwt() returns jsonb language sql as $$ select current_setting('request.jwt.claims')::jsonb $$;
  create function auth.uid() returns uuid language sql as $$ select (auth.jwt()->>'sub')::uuid $$;`);
    phase = "restore records";
    await c.query(read("supabase/qa/base.sql"));
    const tables = ["nigusina_restaurants", "nigusina_state", "nigusina_orders", "nigusina_payments"];
    const fields = {};
    await c.query("create temp table src(doc jsonb);");
    await c.query("insert into src values($1::jsonb)", [snapshot]);
    for (const table of tables) {
      const cols = (
        await c.query(
          "select column_name from information_schema.columns where table_schema='public' and table_name=$1 and column_name<>'admin_pin' order by ordinal_position",
          [table],
        )
      ).rows.map((x) => x.column_name);
      fields[table] = cols.join(",");
      await c.query(`insert into public.${table}(${fields[table]}) select ${cols.map((v) => "x." + v).join(",")}
      from src, lateral jsonb_populate_recordset(null::public.${table},src.doc->'${table}') x`);
      await c.query(
        "grant all on public." +
          table +
          " to anon,authenticated; create policy " +
          table +
          "_public_all on public." +
          table +
          " for all using(true) with check(true)",
      );
    }
    const compare = async () => {
      for (const table of tables) {
        // Rebuild JSONB directly in PostgreSQL, preserving precision and time zones.
        const id = table === "nigusina_restaurants" ? "slug" : "id";
        const v = await ask(
          `select coalesce((select jsonb_agg(to_jsonb(t) order by ${id}) from (select ${fields[table]} from public.${table}) t),'[]')=(src.doc->'${table}') as ok from src`,
        );
        assert(v.ok);
      }
    };
    await compare();
    console.log("PASS exact JSONB equality in all four restored business tables");
    phase = "preflight";
    const pf = await ask(sql("preflight"));
    console.log("Preflight", JSON.stringify(pf));
    check(pf);
    const migrate = async () => {
      for (const f of fs
        .readdirSync("supabase/migrations")
        .filter((x) => x.endsWith(".sql"))
        .sort()) {
        phase = "migration " + f;
        await c.query(read("supabase/migrations/" + f));
      }
    };
    await c.query("savepoint previous");
    await migrate();
    await c.query("rollback to previous");
    assert((await ask("select to_regnamespace('nig_private') is null as ok")).ok);
    await compare();
    console.log("PASS rollback restores all four tables after both migrations");
    phase = "atomic release rehearsal";
    const checksum = JSON.parse(read(path.join(home, "manifest.json"))).checksum;
    const operators = (
      await c.query(`select slug as tenant,kind from public.nigusina_restaurants
      cross join (values ('owner'),('kitchen')) roles(kind) union all select '*','commercial'`)
    ).rows;
    for (const op of operators) {
      const email = randomUUID() + "@example.invalid";
      op.emailHash = createHash("sha256").update(email).digest("hex");
      await c.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [
        randomUUID(),
        email,
      ]);
    }
    const blocked = async (query, pattern) => {
      await c.query("savepoint refuse");
      await assert.rejects(c.query(query), pattern);
      await c.query("rollback to refuse");
      assert((await ask("select to_regnamespace('nig_private') is null as ok")).ok);
      await compare();
    };
    await blocked(cutover("0".repeat(64), operators), /backup mismatch/);
    await blocked(
      cutover(
        checksum,
        operators.filter((op) => op.kind !== "commercial"),
      ),
      /failed acceptance/,
    );
    await c.query("savepoint active_check");
    await c.query(
      "update public.nigusina_orders set status='PENDIENTE' where id=(select id from public.nigusina_orders limit 1)",
    );
    if ((await ask(sql("preflight"))).open_checks > 0)
      await assert.rejects(c.query(cutover(checksum, operators)), /failed preflight/);
    await c.query("rollback to active_check");
    await compare();
    await c.query("update auth.users set email_confirmed_at=null");
    await blocked(cutover(checksum, operators), /unconfirmed operator/);
    await c.query("update auth.users set email_confirmed_at=now()");
    const demoSlugs = ["nigusina", "aguabucina"];
    const planned = operators.filter((a) => a.kind === "commercial" || !demoSlugs.includes(a.tenant));
    const demoList = demoSlugs.filter((slug) => operators.some((a) => a.tenant === slug));
    if (demoList.length) {
      phase = "verified demo access";
      await c.query("savepoint one_login");
      await c.query(cutover(checksum, planned, demoList));
      check(await ask(sql("acceptance")));
      await compare();
      assert.equal(
        Number((await ask("select count(*) as n from nig_private.demo_access")).n),
        demoList.length,
      );
      if (process.env.NIGUSINA_DEMO_FILE) {
        phase = "approved demo additions";
        const args = [read(process.env.NIGUSINA_DEMO_FILE)];
        const result = await ask(sql("import_demo"), args);
        assert.deepEqual(result, { seats: 3, products: 8, staff: 4 });
        assert.equal(await ask(sql("import_demo"), args), undefined);
        const unchanged = await ask(
          `select bool_and(case when d.id='nigusina' then
          (d.payload - array['products','waiters','settings'])=((orig->'payload') - array['products','waiters','settings'])
          and ((d.payload->'products') - 7)=orig#>'{payload,products}'
          and ((d.payload->'waiters') - 3)=orig#>'{payload,waiters}'
          and d.payload->'settings'=(orig#>'{payload,settings}' || ($1::jsonb->'settings'))
          else d.payload=orig->'payload' end) as ok
          from src, jsonb_array_elements(src.doc->'nigusina_state') orig
          join public.nigusina_state d on d.id=orig->>'id'`,
          args,
        );
        assert(unchanged.ok);
        check(await ask(sql("acceptance")));
        console.log(
          "PASS NIGUSINA 8 products, 4 staff, 3 seats, no duplicate import, original records preserved",
        );
      }
      await exerciseService(c);
      await c.query("rollback to one_login");
      await compare();
      console.log("PASS separate demo panels using one verified commercial identity");
    }
    await c.query(cutover(checksum, operators));
    check(await ask(sql("acceptance")));
    await compare();
    phase = "service in restored menus";
    await exerciseService(c);
    await c.query("rollback to previous");
    await compare();
    console.log(
      "PASS atomic release, rollback and rejection for stale backup, missing role or unverified identity",
    );
    await migrate();
    phase = "acceptance";
    await compare();
    const pending = await ask(sql("acceptance"));
    console.log("Restored copy before provisional enrollment", JSON.stringify(pending));
    for (const [name, count] of Object.entries(pending))
      if (!name.match(/^missing_(owner|kitchen|commercial)$/)) assert(Number(count) === 0);
    console.log("PASS unchanged catalogs, contracts, checks, billing and settings after migration");
    phase = "verified operator mapping";
    await c.query(`do $$ declare op uuid; t record; begin
     for t in select slug,kind from public.nigusina_restaurants cross join (values ('owner'),('kitchen')) roles(kind)
              union all select '*','commercial' loop
       op:=gen_random_uuid();
       insert into auth.users values(op,op::text||'@example.invalid',now());
       perform nig_private.enroll_operator(op,t.slug,t.kind);
     end loop;
    end $$`);
    check(await ask(sql("acceptance")));
    const tally = await ask(`select (select count(*) from nig_private.tables where active) seats,
    (select count(distinct access_code) from nig_private.tables where active) unique_codes,
    (select count(*) from nig_private.members) roles,
    (select sum(jsonb_array_length(d.payload->'products')) from public.nigusina_restaurants r join public.nigusina_state d on d.id=r.slug) products`);
    assert(tally.seats === tally.unique_codes);
    console.log("PASS release checks after simulated enrollment", JSON.stringify(tally));
    phase = "rollback";
    await c.query("rollback");
    assert((await ask("select to_regclass('public.nigusina_state') is null as cleared")).cleared);
    console.log("PASS rehearsal rolled back, no live traffic or real accounts");
  } finally {
    await c.end();
  }
}
run().catch((e) => {
  console.error("FAIL", phase, e.code || e.name);
  process.exitCode = 1;
});
