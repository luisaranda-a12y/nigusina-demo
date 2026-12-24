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
    await rpc(a.alpha, "save", change);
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
