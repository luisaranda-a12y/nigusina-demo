const assert = require("node:assert/strict"),
  { randomUUID } = require("node:crypto");
const { setup } = require("./database.cjs");
async function run() {
  const { pool, rpc, actors: a, tables } = await setup();
  let count = 0;
  async function denied(p, code = "42501") {
    await assert.rejects(p, { code });
    count++;
  }
  try {
    for (const role of ["anon", "authenticated"])
      for (const t of tables) {
        const result = (
          await pool.query(
            `select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as exposed`,
            [role, t],
          )
        ).rows[0];
        assert(!result.exposed);
        const client = await pool.connect();
        await client.query("set role " + role);
        await denied(client.query("select * from " + t));
        await denied(client.query("delete from " + t + " where false"));
        await client.query("reset role");
        client.release();
      }
    const legacy = (
      await pool.query(
        `select admin_pin='' as retired,payload from public.nigusina_restaurants r join public.nigusina_state s on s.id=r.slug where slug='legacy'`,
      )
    ).rows[0];
    assert(legacy.retired);
    assert.deepEqual(legacy.payload.waiters, [{ id: "sample" }]);
    assert(!("adminPin" in legacy.payload.settings));
    assert.deepEqual(
      (await pool.query("select payload from public.nigusina_state where id='superadmin_config'")).rows[0]
        .payload,
      { manualPayInfo: "preserved" },
    );
    await denied(
      pool.query(
        "update public.nigusina_restaurants set admin_pin=gen_random_uuid()::text where slug='legacy'",
      ),
      "23514",
    );
    const enroll = (id, tenant, kind) =>
      pool.query("select nig_private.enroll_operator($1,$2,$3)", [id, tenant, kind]);
    for (const role of ["anon", "authenticated"]) {
      const result = (
        await pool.query(
          `select has_function_privilege($1,'nig_private.enroll_operator(uuid,text,text)','EXECUTE') as allowed`,
          [role],
        )
      ).rows[0];
      assert.equal(result.allowed, false);
    }
    await denied(enroll(a.operator.sub, "legacy", "owner"), "P0001");
    await denied(enroll(randomUUID(), "legacy", "owner"), "P0001");
    await denied(enroll(a.unknown.sub, "missing", "kitchen"), "P0001");
    await denied(enroll(a.unknown.sub, "legacy", "commercial"), "P0001");
    const person = randomUUID();
    await pool.query("insert into auth.users values($1,'trial@example.invalid',null)", [person]);
    await denied(enroll(person, "legacy", "owner"), "P0001");
    await pool.query("update auth.users set email_confirmed_at=now() where id=$1", [person]);
    await enroll(person, "legacy", "owner");
    await enroll(person, "legacy", "owner");
    await denied(enroll(person, "legacy", "kitchen"), "P0001");
    await denied(enroll(person, "*", "commercial"), "P0001");
    const call = (op, p) => rpc(a.operator, op, p);
    const order = {},
      owned = {};
    for (const slug of ["alpha", "beta"]) {
      const config = {
        settings: { taxRate: 15, brandName: slug, currentManager: "private" },
        tables: ["1", "2"],
        categories: [],
        products: [
          { id: slug, available: true, nameEs: "QA", price: 10, addons: [{ id: "add", price: 2.5 }] },
        ],
      };
      await call("register", {
        slug,
        owner: slug + "@example.invalid",
        data: { name: slug, payment_link: "", owner_phone: "", monthly_amount: 89 },
        config,
      });
      const p = { slug, view: "admin" };
      const c = (owned[slug] = await rpc(a[slug], "snapshot", p));
      assert.equal(c.config.products[0].id, slug);
      const q = (order[slug] = { slug, seat: "1", qr: c.codes[1], device: randomUUID(), view: "client" });
      assert(!JSON.stringify(await rpc(null, "snapshot", q)).includes("private"));
      await denied(rpc(a[slug === "alpha" ? "beta" : "alpha"], "snapshot", p));
      await denied(rpc(a.operator, "snapshot", p));
      await denied(rpc(a.cook, "snapshot", p));
      await denied(rpc(null, "save", p));
      await denied(rpc(a.unknown, "snapshot", p));
      await denied(rpc(a[slug], "dashboard", p));
      await denied(rpc({ ...a[slug], session_id: randomUUID() }, "snapshot", p));
      Object.assign(q, {
        cart: [{ productId: slug, qty: 2, addonIds: ["add"] }],
        expected: 25,
        notes: "First note",
        request: randomUUID(),
      });
      await denied(rpc(null, "submit", { ...q, expected: 1 }), "P0001");
      await denied(rpc(null, "submit", { ...q, seat: "2" }));
    }
    await denied(rpc(null, "submit", { ...order.alpha, slug: "beta" }));
    const [first, second, duplicate] = await Promise.all(
      ["alpha", "beta", "alpha"].map((k) => rpc(null, "submit", order[k])),
    );
    assert.deepEqual(first, duplicate);
    assert.notEqual(first.id, second.id);
    assert.equal(first.number, "CTA-M1-01");
    assert.equal(first.number, second.number);
    const g = order.alpha;
    await rpc(a.alpha, "member", { slug: "alpha", kind: "staff", email: "unknown@example.invalid" });
    await rpc(a.unknown, "snapshot", { slug: "alpha", view: "cocina" });
    await denied(
      rpc(a.unknown, "member", { slug: "alpha", kind: "owner", email: "unknown@example.invalid" }),
    );
    await rpc(a.alpha, "member", { slug: "alpha", kind: "revoke", email: "unknown@example.invalid" });
    await denied(rpc(a.unknown, "snapshot", { slug: "alpha", view: "cocina" }));
    await denied(rpc(null, "submit", { ...g, notes: "changed" }), "P0001");
    assert.equal((await rpc(null, "snapshot", { ...g, device: randomUUID() })).orders.length, 0);
    assert.equal((await rpc(null, "snapshot", g)).orders[0].subtotal, 25);
    const adm = { slug: "alpha", view: "admin", id: first.id, version: 1 };
    await denied(rpc(a.beta, "status", { ...adm, status: "EN_COCINA" }));
    await denied(rpc(a.cook, "status", { ...adm, view: "cocina", status: "CERRADA" }));
    await rpc(a.staff, "status", { ...adm, view: "cocina", status: "EN_COCINA" });
    const k = await rpc(a.cook, "snapshot", { slug: "alpha", view: "cocina" });
    assert.equal(k.orders.length, 1);
    assert(!/subtotal|tenant|taxRate|unitPrice|managerName|waiterName|tipAmount/.test(JSON.stringify(k)));
    await denied(rpc(a.alpha, "status", { ...adm, status: "CERRADA" }), "P0001");
    await rpc(a.cook, "status", { ...adm, version: 2, view: "cocina", status: "LISTO" });
    await rpc(a.alpha, "status", { ...adm, version: 3, status: "SERVIDO" });
    const round = await rpc(null, "submit", { ...g, notes: "Next note", request: randomUUID() });
    assert.equal(round.round, 2);
    assert.equal(round.id, first.id);
    for (const [i, status] of ["EN_COCINA", "LISTO", "SERVIDO"].entries()) {
      await rpc(a.alpha, "status", { ...adm, version: 5 + i, status });
      if (status === "EN_COCINA") {
        const secondView = await rpc(a.cook, "snapshot", { slug: "alpha", view: "cocina" });
        const ticket = secondView.orders[0];
        assert.equal(ticket.items.rounds.length, 1);
        assert.equal(ticket.items.rounds[0].roundNumber, 2);
        assert.equal(ticket.items.rounds[0].kitchenNotes, "Next note");
        assert(!JSON.stringify(ticket).includes("First note"));
      }
    }
    await denied(
      rpc(null, "status", { ...g, id: first.id, device: randomUUID(), version: 8, status: "PIDIO_CUENTA" }),
    );
    await rpc(null, "status", { ...g, id: first.id, version: 8, status: "PIDIO_CUENTA" });
    await rpc(a.alpha, "status", { ...adm, version: 9, status: "CERRADA", tip: 4, method: "QA" });
    const closed = (await rpc(null, "snapshot", g)).orders[0];
    assert.equal(closed.subtotal, 50);
    assert.equal(closed.items.tipAmount, 4);
    assert.equal(closed.items.taxRate, 15);
    assert.equal((await rpc(null, "snapshot", order.beta)).orders[0].status, "PENDIENTE");
    await rpc(a.alpha, "archive", adm);
    assert.equal((await rpc(a.alpha, "snapshot", adm)).orders.length, 0);
    assert.equal((await pool.query("select count(*) n from nigusina_orders")).rows[0].n, "3");
    const change = { ...adm, config: owned.alpha.config, revision: owned.alpha.revision };
    change.config.settings.adminPin = randomUUID();
    change.config.masterKey = randomUUID();
    change.config.waiters = [{ id: "new", pin: randomUUID() }];
    await rpc(a.alpha, "save", change);
    const sanitized = (await rpc(a.alpha, "snapshot", { slug: "alpha", view: "admin" })).config;
    assert.deepEqual(sanitized.waiters, [{ id: "new" }]);
    assert(!("adminPin" in sanitized.settings) && !("masterKey" in sanitized));
    await denied(rpc(a.alpha, "save", change), "P0001");
    await call("identity", { data: { theme: "white" } });
    await call("billing", { data: { manualPayInfo: "test" } });
    const dash = await call("dashboard", {});
    assert(!/admin_pin|orders|managerName|taxRate|subtotal/.test(JSON.stringify(dash)));
    assert.equal(dash.identity.theme, "white");
    assert.equal(dash.billing.manualPayInfo, "test");
    const [old, pro] = dash.restaurants;
    assert.equal(old.monthly_amount, 89);
    assert.equal(pro.setup_amount, 299);
    assert.equal(pro.monthly_amount, 59);
    const data = {
      id: "QA",
      amount: 59,
      concept: "Mensualidad",
      currency: "USD",
      method: "QA",
      status: "POR_VERIFICAR",
      reference_code: "",
      proof_image: "",
      notes: "",
    };
    await call("record", { slug: "alpha", data });
    await call("confirm", { id: "QA" });
    await denied(call("confirm", { id: "QA" }), "P0001");
    await denied(
      call("record", { slug: "alpha", data: { ...data, id: "X", currency: "HNL", status: "CONFIRMADO" } }),
      "P0001",
    );
    const now = await call("dashboard", {});
    assert.equal(now.payments.length, 1);
    assert(now.restaurants[1].next_due_date > pro.next_due_date);
    // A demo must be designated by a DB operator, independently from the catalog.
    const fresh = async () => {
      const who = { sub: a.operator.sub, session_id: randomUUID() };
      await pool.query("insert into auth.sessions values ($1,$2)", [who.session_id, who.sub]);
      return who;
    };
    const panels = { slug: "nigusina", view: "admin" },
      kds = { slug: "nigusina", view: "cocina" };
    await pool.query(
      "insert into public.nigusina_restaurants(slug,name,admin_pin) values('nigusina','Demo A',''),('aguabucina','Demo B','')",
    );
    await pool.query(`insert into public.nigusina_state(id,payload)
      select slug,'{"settings":{},"products":[],"categories":[],"tables":["1"]}'::jsonb
      from public.nigusina_restaurants where slug in ('nigusina','aguabucina')`);
    await pool.query(
      "select nig_private.sync_seats(id,payload) from public.nigusina_state where id in ('nigusina','aguabucina')",
    );
    const adminDemo = await fresh(),
      cookDemo = await fresh();
    await denied(rpc(adminDemo, "snapshot", panels));
    assert.deepEqual((await call("dashboard", {})).demos, []);
    for (const name of ["anon", "authenticated"]) {
      for (const table of [
        "nig_private.demo_access",
        "nig_private.session_scope",
        "nig_private.active_demos",
      ]) {
        const res = await pool.query(
          "select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') as access",
          [name, table],
        );
        assert.equal(res.rows[0].access, false);
      }
      const res = await pool.query(
        "select has_function_privilege($1,'nig_private.bind_scope(uuid,uuid,text,text)','EXECUTE') as access",
        [name],
      );
      assert.equal(res.rows[0].access, false);
    }
    await denied(
      pool.query("insert into nig_private.demo_access(tenant,uid) values('alpha',$1)", [a.operator.sub]),
      "23514",
    );
    await pool.query(
      "insert into nig_private.demo_access(tenant,uid) values('nigusina',$1),('aguabucina',$1)",
      [a.operator.sub],
    );
    assert.deepEqual((await call("dashboard", {})).demos, ["nigusina", "aguabucina"]);
    await denied(rpc(a.operator, "snapshot", panels));
    await denied(rpc(a.unknown, "snapshot", panels));
    const ownerResult = await rpc(adminDemo, "snapshot", panels);
    assert.equal(ownerResult.role, "owner");
    assert(ownerResult.codes["1"]);
    const cookResult = await rpc(cookDemo, "snapshot", kds);
    assert.equal(cookResult.role, "kitchen");
    assert(!cookResult.codes);
    await denied(rpc(adminDemo, "snapshot", kds));
    await denied(rpc(cookDemo, "snapshot", panels));
    await denied(rpc(adminDemo, "snapshot", { ...panels, slug: "aguabucina" }));
    await denied(rpc(cookDemo, "snapshot", { ...kds, slug: "aguabucina" }));
    await denied(rpc(cookDemo, "save", { ...kds, config: {} }));
    await denied(rpc(cookDemo, "dashboard", { view: "superadmin" }));
    await denied(rpc(adminDemo, "dashboard", { view: "superadmin" }));
    await denied(rpc(adminDemo, "member", { ...panels, kind: "staff" }));
    await denied(rpc(await fresh(), "snapshot", { ...panels, slug: "alpha" }));
    await enroll(a.unknown.sub, "nigusina", "owner");
    await denied(rpc(adminDemo, "snapshot", panels));
    await denied(rpc(cookDemo, "snapshot", kds));
    assert.deepEqual((await call("dashboard", {})).demos, ["aguabucina"]);
    const b = await fresh();
    await rpc(b, "snapshot", { ...kds, slug: "aguabucina" });
    await pool.query("delete from nig_private.demo_access where tenant='aguabucina'");
    await denied(rpc(b, "snapshot", { ...kds, slug: "aguabucina" }));
    await denied(rpc(b, "dashboard", { view: "superadmin" }));
    console.log(
      "PASS scoped demo sessions, direct grants denied, tenant isolation, withdrawal and conversion to real ownership",
    );
    console.log(
      "PASS PostgreSQL",
      (await pool.query("show server_version")).rows[0].server_version,
      count,
      "expected denials · 2 tenants · 2 rounds · duplicate replay · close · archive · legacy · renewal",
    );
  } finally {
    await pool.end();
  }
}
run().catch((e) => {
  console.error(e.code, e.message, e.where);
  process.exitCode = 1;
});
