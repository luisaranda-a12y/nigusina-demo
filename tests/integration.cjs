// Local-only Supabase Auth + PostgREST integration. Never use a hosted project.
const http = require("node:http"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto"),
  { Client } = require("pg"),
  { chromium } = require("playwright");
const origin = "http://127.0.0.1:3071",
  auth = "http://127.0.0.1:9470",
  rest = "http://127.0.0.1:9471";
const output = "qa-output";
fs.mkdirSync(output, { recursive: true });
const db = new Client({ host: process.env.QA_SOCKET, port: 5477, database: "integration" });
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, origin).pathname;
  if (path === "/api/config") {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ configured: true, url: origin, anonKey: "local" }));
  }
  if (["/auth/v1/", "/rest/v1/"].some((p) => path.startsWith(p))) {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const url = req.url.replace("/auth/v1", auth).replace("/rest/v1", rest);
    const r = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
      },
      body: Buffer.concat(body),
    });
    if (!res.destroyed) {
      res.statusCode = r.status;
      res.setHeader("Content-Type", "application/json");
      res.end(await r.text());
    }
    return;
  }
  const file = path === "/" ? "index.html" : path.slice(1);
  if (file !== "index.html" && !/^assets\/[\w.-]+\.(js|css)$/.test(file)) {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader(
    "Content-Type",
    file.endsWith("js") ? "text/javascript" : file.endsWith("css") ? "text/css" : "text/html; charset=utf-8",
  );
  res.end(fs.readFileSync(file));
});
let browser,
  step = "bootstrap";
const errors = [];
const stamp = randomUUID().slice(0, 7),
  accounts = {};
async function signup(who, role, slug) {
  const email = who + "." + stamp + "@example.com",
    password = randomUUID();
  const r = await fetch(auth + "/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(r.status, 200);
  const data = await r.json();
  if (role) await db.query("insert into nig_private.members values ($1,$2,$3)", [data.user.id, slug, role]);
  accounts[who] = { email, password, token: data.access_token };
}
async function page(url) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  p.setDefaultTimeout(7500);
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("JS ERROR", e.message, e.stack?.split("\n")[1]?.split("?")[0]);
  });
  await p.route("https://**/*", (r) => r.abort());
  await p.goto(origin + url);
  assert.equal(
    await p.evaluate(
      () =>
        document.querySelectorAll("[id]").length -
        new Set([...document.querySelectorAll("[id]")].map((n) => n.id)).size,
    ),
    0,
  );
  return p;
}
async function login(p, user, sa = false) {
  const prefix = sa ? "#superAdmin" : "#admin",
    a = accounts[user];
  await p.fill(prefix + "Email", a.email);
  await p.fill(prefix + "PinInput", a.password);
  await p.click(prefix + "LoginSubmitBtn");
  await p.waitForSelector(prefix + "LoginModal", { state: "hidden" });
}
function done(msg) {
  console.log("PASS", step);
  step = msg;
}
const section = (p, k) => p.click('[data-sa-page="' + k + '"]');
const tab = (p, k) => p.click('[data-tab="' + k + '"]');
async function snapshot(p, n, w) {
  await p.setViewportSize({ width: w, height: w <= 390 ? 844 : 960 });
  await p.waitForTimeout(280);
  if (n === "admin") await p.locator("#restaurantDesigner").evaluate((n) => n.scrollIntoView());
  const dx = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (dx > 1) errors.push(n + " overflow " + w + " +" + dx);
  await p.screenshot({ path: output + "/" + n + "-" + w + ".png", animations: "disabled" });
}
async function write(p, sel, op = "save") {
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("nigusina_api") && r.request().postDataJSON().op === op),
    p.click(sel),
  ]);
  if (!response.ok()) {
    const e = await response.json();
    throw Error("RPC " + op + " " + e.code + " " + e.message.slice(0, 80));
  }
  await p.waitForTimeout(140);
}
async function api(token, op, p) {
  const res = await fetch(rest + "/rpc/nigusina_api", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ op, p }),
  });
  return { status: res.status, data: await res.json() };
}
async function test() {
  assert(process.env.QA_SOCKET?.startsWith("/"));
  await db.connect();
  assert.equal((await db.query("select current_database() db, inet_server_addr() ip")).rows[0].ip, null);
  await new Promise((ok) => server.listen(3071, "127.0.0.1", ok));
  browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  const slug = "qa-" + stamp,
    other = "otro-" + stamp;
  await signup("operator", "commercial", "*");
  await signup("owner");
  await signup("second");
  await signup("cook", "kitchen", slug);
  done("commercial login and navigation");
  const sa = await page("/?vista=superadmin");
  await login(sa, "operator", true);
  for (const k of [
    "overview",
    "restaurants",
    "register",
    "subscriptions",
    "payments",
    "settings",
    "security",
  ]) {
    await section(sa, k);
    assert.equal(await sa.locator('[data-sa-section]:visible:not([data-sa-section="' + k + '"])').count(), 0);
  }
  done("isolated registration ×2");
  for (const [name, s, who] of [
    ["NIGUSINA", slug, "owner"],
    ["Restaurante de prueba", other, "second"],
  ]) {
    await section(sa, "register");
    await sa.fill("#saNewName", name);
    await sa.fill("#saNewSlug", s);
    await sa.fill("#saOwner", accounts[who].email);
    await write(sa, "#saCreateRestaurantBtn", "register");
  }
  done("identity, invalid image, billing, currency, reload");
  await section(sa, "settings");
  await sa.setInputFiles("#saLogoFile", {
    name: "invalid.png",
    mimeType: "image/png",
    buffer: Buffer.from("invalid"),
  });
  await sa.waitForFunction(() => el("toast").textContent.includes("inválida"));
  const logo = await sa.locator("#saSize").screenshot();
  await sa.setInputFiles("#saLogoFile", { name: "blank.png", mimeType: "image/png", buffer: logo });
  await sa.waitForSelector("#identityPreview img");
  // Check actual layout. The saved number can be correct even if CSS stretches the header logo.
  const checkLogo = async (size) => {
    assert.equal(await sa.inputValue("#saSize"), String(size));
    assert.equal(await sa.textContent("#saSizeValue"), size + " px");
    for (const selector of ["#saCorporateLogo img", "#identityPreview img"]) {
      const img = sa.locator(selector);
      await img.evaluate((el) => el.decode());
      const { width, height } = await img.boundingBox();
      assert.deepEqual([width, height], [size, size], selector);
    }
    assert(await sa.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  await sa.locator("#saSize").press("Home");
  await checkLogo(32);
  await sa.setViewportSize({ width: 360, height: 844 });
  await sa.locator("#saSize").press("End");
  await checkLogo(100);
  await sa.setViewportSize({ width: 1440, height: 960 });
  await sa.locator("#saSize").evaluate((n) => {
    n.value = "70";
    n.dispatchEvent(new Event("input"));
  });
  await sa.selectOption("#saAppearance", "white");
  await checkLogo(70);
  await write(sa, "#saSaveIdentity", "identity");
  await sa.locator("#saSize").press("Home");
  await checkLogo(32);
  await write(sa, "#saRefreshBtn", "dashboard");
  await checkLogo(70);
  await sa.fill("#saManualPayInfo", "QA");
  await write(sa, "#saSaveBillingConfigBtn", "billing");
  await sa.reload();
  await login(sa, "operator", true);
  await section(sa, "settings");
  await checkLogo(70);
  assert.equal(await sa.inputValue("#saManualPayInfo"), "QA");
  assert.equal(await sa.locator("#identityPreview img").count(), 1);
  await sa.click("#saRemoveLogo");
  assert(await sa.isHidden("#saCorporateLogo"));
  assert.equal(await sa.locator("#identityPreview img, #saCorporateLogo img").count(), 0);
  await write(sa, "#saSaveIdentity", "identity");
  await section(sa, "payments");
  for (const currency of ["USD", "HNL"]) {
    await sa.click("#saOpenRegisterPaymentBtn");
    await sa.selectOption("#saPayRestaurant", slug);
    await sa.selectOption("#saPayConcept", "Otro");
    await sa.fill("#saPayAmount", "59");
    await sa.selectOption("#saPayCurrency", currency);
    await write(sa, "#saPaySaveBtn", "record");
  }
  assert.match(await sa.textContent("#saKpiMonthTotal"), /USD/);
  assert.match(await sa.textContent("#saKpiMonthTotal"), /HNL/);
  await section(sa, "overview");
  await sa.waitForTimeout(3350);
  await snapshot(sa, "comercial-blanco", 1440);
  await section(sa, "settings");
  await sa.selectOption("#saAppearance", "blue");
  await write(sa, "#saSaveIdentity", "identity");
  await section(sa, "overview");
  done("tenant isolation, Auth and Data API");
  const owner = accounts.owner.token;
  const get = (slug, view = "admin") => api(owner, "snapshot", { slug, view });
  assert.equal((await get(other)).status, 403);
  assert.equal((await get(slug)).status, 200);
  for (const role of [null, owner])
    for (const t of ["orders", "payments", "state", "restaurants"]) {
      const r = await fetch(rest + "/nigusina_" + t, {
        headers: role ? { authorization: "Bearer " + role } : {},
      });
      assert([401, 403, 404].includes(r.status));
    }
  const admin = await page("/?r=" + slug + "&vista=admin");
  await login(admin, "owner");
  done("table, category, product and edit");
  await admin.fill("#newTableName", "12");
  await write(admin, "#addTableBtn");
  await tab(admin, "menu");
  await admin.click("#subTabCategoriesBtn");
  await admin.fill("#catNameEs", "QA");
  await write(admin, "#saveCatBtn");
  await admin.click("#subTabProductsBtn");
  await admin.fill("#prodNameEs", "Prueba QA");
  await admin.fill("#prodPrice", "15");
  await write(admin, "#saveProdBtn");
  await admin.locator("#admProdTbody tr").last().locator("button").filter({ hasText: "Editar" }).click();
  await admin.fill("#prodPrice", "16");
  await write(admin, "#saveProdBtn");
  const d = (await get(slug)).data;
  assert.equal(d.config.products.at(-1).price, 16);
  assert(d.codes["12"]);
  assert.equal(d.config.categories.at(-1).nameEs, "QA");
  done("templates, cancel, independent design and KDS");
  await tab(admin, "settings");
  for (const k of ["Luxury Minimalist", "Artisan Premium", "Urban Contemporary", "Luxury Cinematic"]) {
    await admin.locator("#presets button").filter({ hasText: k }).click();
    assert(await admin.locator("#designPreview img").count());
    assert.equal((await get(slug)).data.config.settings.design, undefined);
  }
  await admin.click("#designCancel");
  await admin.click('#designFields summary:text("Tipografía")');
  await admin.selectOption("#design_titleFont", "Georgia");
  await admin.fill("#design_bodySize", "16");
  await admin.click('#designFields summary:text("Color y fondo")');
  await admin.fill("#hex_accent", "#e6bf79");
  await write(admin, "#saveSettingsBtn");
  await admin.fill("#setBrandName", "Borrador de menú sin publicar");
  await tab(admin, "kitchen");
  await admin.selectOption("#setKitchenMode", "dedicated");
  await admin.selectOption("#design_kitchenFont", "Arial");
  await admin.selectOption("#design_kitchenOrder", "new");
  await admin.selectOption("#design_kitchenCard", "large");
  await admin.fill("#hex_kitchenBackground", "#fcf9f2");
  await admin.fill("#hex_kitchenText", "#ffffff");
  await admin.fill("#design_kitchenSize", "25");
  await admin.fill("#design_kitchenColumns", "3");
  await admin.selectOption("#design_kitchenControls", "top");
  assert.match(await admin.innerText("#kitchenHint"), /contraste/);
  assert.equal(await admin.locator("#kitchenPreview .kds-btn-ready").isDisabled(), true);
  assert.equal((await get(slug)).data.config.settings.design.kitchenSize, 21);
  await admin.click("#undoKitchen");
  assert.equal(await admin.inputValue("#design_kitchenSize"), "21");
  await admin.selectOption("#setKitchenMode", "dedicated");
  await admin.selectOption("#design_kitchenFont", "Arial");
  await admin.selectOption("#design_kitchenOrder", "new");
  await admin.selectOption("#design_kitchenCard", "regular");
  await admin.fill("#design_kitchenSize", "25");
  await admin.fill("#design_kitchenColumns", "3");
  await admin.selectOption("#design_kitchenControls", "top");
  await write(admin, "#saveKitchen");
  const saved = (await get(slug)).data.config.settings;
  assert.equal(saved.brandName, "NIGUSINA");
  assert.equal(saved.kitchenMode, "dedicated");
  assert.equal(saved.design.kitchenOrder, "new");
  assert.equal(saved.design.kitchenFont, "Arial");
  assert.equal(saved.design.kitchenColumns, 3);
  assert.equal(saved.design.kitchenControls, "top");
  assert.equal(saved.design.kitchenSize, 25);
  assert.equal(saved.design.accent, "#e6bf79");
  assert.match(await admin.getAttribute("#openKitchenScreenLink", "href"), /vista=cocina/);
  for (const w of [360, 390, 768, 1440]) await snapshot(admin, "config-cocina", w);
  done("KDS saved separately from menu · preview, rollback, contrast, responsive settings");
  await admin.reload();
  await login(admin, "owner");
  assert.equal(await admin.inputValue("#design_titleFont"), "Georgia");
  assert.equal(await admin.inputValue("#design_accent"), "#e6bf79");
  const qr = await admin.evaluate(() => buildTableUrl("1"));
  const decoded = await admin.evaluate(
    async (src) => {
      const f = eval(src + ";jsQR");
      const c = document.querySelector("#admQrGrid canvas");
      return f(c.getContext("2d").getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data;
    },
    fs.readFileSync(require.resolve("jsqr"), "utf8"),
  );
  assert.equal(!!decoded && decoded === qr, true, "QR decoder");
  assert(await admin.locator("#testNav").isHidden());
  done("preview links, table access and startup retry");
  const preview = await page("/?r=" + slug);
  await preview.route(origin + "/api/config", (r) =>
    r.fulfill({ json: { configured: true, preview: true, url: origin, anonKey: "local" } }),
  );
  await preview.reload();
  await preview.waitForSelector("#testNav:visible");
  assert.equal(await preview.locator("#testNav a").count(), 4);
  const navigate = (name) => preview.click('#testNav a[data-screen="' + name + '"]');
  await navigate("admin");
  await login(preview, "owner");
  await preview.locator("#admQrGrid a").first().click();
  await preview.waitForSelector("#menuContainer .product-card");
  assert.equal(await preview.evaluate(() => selectedTable), "1");
  await navigate("cocina");
  await preview.waitForSelector("#adminLoginModal.open");
  assert.match(await preview.textContent("#admLoginTitle"), /cocina/i);
  await navigate("superadmin");
  await preview.waitForSelector("#superAdminLoginModal.open");
  await navigate("client");
  await preview.waitForSelector("#menuContainer .product-card");
  assert.equal(await preview.evaluate(() => currentSlug), slug);
  await preview.route(origin + "/api/config", (r) => r.fulfill({ status: 503 }), { times: 1 });
  await preview.reload();
  await preview.waitForSelector('#openingTitle:text("No se pudo abrir esta pantalla")');
  await preview.click("#opening a");
  await preview.waitForSelector("#menuContainer .product-card");
  await preview.close();
  done("QR, cart, offline recovery, duplicate receipt");
  const client = await page(qr.slice(origin.length));
  await client.waitForSelector("#menuContainer .product-card");
  assert.equal(await client.evaluate(() => selectedTable), "1");
  const cook = await page("/?r=" + slug + "&vista=cocina");
  await login(cook, "cook");
  const add = async () => {
    await client.locator(".product-card .btn-gold").first().click();
    await client.click("#pmAddBtn");
    await client.click("#viewOrderBtn");
  };
  await add();
  await client.fill("#kitchenNotes", "Sin sal");
  await client.context().setOffline(true);
  await client.click("#sendWhatsAppBtn");
  await client.waitForFunction(() => el("orderSync").textContent.includes("sin confirmar"));
  assert.equal(await client.evaluate(() => cart.length), 1);
  assert(!(await client.isVisible("#waSuccessBox")));
  await client.context().setOffline(false);
  await client.reload();
  await client.waitForSelector("#menuContainer .product-card");
  await client.click("#viewOrderBtn");
  await client.route("**/rpc/nigusina_api", async (r) => {
    if (r.request().postDataJSON().op !== "submit") return r.continue();
    const response = await r.fetch();
    assert(response.ok());
    await r.abort("failed");
  });
  await client.click("#sendWhatsAppBtn");
  await client.waitForFunction(() => el("orderSync").textContent.includes("sin confirmar") && !sending);
  await client.unroute("**/rpc/nigusina_api");
  await client.reload();
  await client.waitForSelector("#menuContainer .product-card");
  await client.click("#viewOrderBtn");
  await write(client, "#sendWhatsAppBtn", "submit");
  await client.waitForSelector("#waSuccessBox");
  assert.equal(await client.evaluate(() => cart.length), 0);
  assert.equal((await get(slug)).data.orders[0].items.rounds.length, 1);
  await client.click("#closeCartModalBtn");
  await tab(admin, "orders");
  await admin.evaluate(() => CloudSync.pullAll(true));
  await write(admin, '#admOrdersTbody button:has-text("Aprobar")', "status");
  await cook.evaluate(() => CloudSync.pullAll(true));
  await cook.waitForSelector(".kds-card");
  assert.equal(
    await cook.evaluate(() => getComputedStyle(el("kdsShell")).getPropertyValue("--k-size")),
    "25px",
  );
  done("visual viewport sweep");
  await client.evaluate(() => CloudSync.pullAll(true));
  if (await client.isVisible("#closeClientPopupBtn")) await client.click("#closeClientPopupBtn");
  await tab(admin, "settings");
  await admin.locator("#restaurantDesigner").evaluate((n) => n.scrollIntoView());
  for (const [kind, p] of [
    ["comercial", sa],
    ["admin", admin],
    ["cocina", cook],
    ["menu", client],
  ]) {
    for (const w of [360, 390, 768, 1440]) await snapshot(p, kind, w);
  }
  await client.setViewportSize({ width: 390, height: 844 });
  await client.locator("#menuContainer").evaluate((n) => n.scrollIntoView());
  await snapshot(client, "carta", 390);
  await tab(admin, "orders");
  done("KDS, second round, subtotal, tip, tax and close");
  for (const i of [1, 2]) {
    if (i === 2) {
      await client.evaluate(() => CloudSync.pullAll(true));
      await add();
      await client.fill("#kitchenNotes", "Salsa aparte");
      await write(client, "#sendWhatsAppBtn", "submit");
      await client.click("#closeCartModalBtn");
      await admin.evaluate(() => CloudSync.pullAll(true));
      await write(admin, '#admOrdersTbody button:has-text("Aprobar")', "status");
      await cook.evaluate(() => CloudSync.pullAll(true));
    }
    assert.equal(await cook.locator(".kds-card").count(), 1);
    assert.match(await cook.textContent(".kds-card"), new RegExp("Ronda " + i));
    assert.equal(await cook.locator(".kds-note").count(), 1);
    assert.match(await cook.innerText(".kds-note"), i === 1 ? /Sin sal/ : /Salsa aparte/);
    if (i === 2) assert.doesNotMatch(await cook.textContent(".kds-card"), /Sin sal|Ronda 1/);
    await write(cook, ".kds-btn-ready", "status");
    await admin.evaluate(() => CloudSync.pullAll(true));
    await write(admin, '#admOrdersTbody button:has-text("Marcar Servido")', "status");
  }
  await client.evaluate(() => CloudSync.pullAll(true));
  await write(client, ".btn-bill-request", "status");
  await admin.evaluate(() => CloudSync.pullAll(true));
  if (await admin.isVisible("#closeBillAlertBtn")) await admin.click("#closeBillAlertBtn");
  await admin.click('#admOrdersTbody button:has-text("Cerrar Cuenta")');
  await admin.fill("#closeAccTipAmount", "4");
  assert.match(await admin.textContent("#closeAccFinalTotal"), /46.55/);
  await write(admin, "#confirmCloseAccountBtn", "status");
  await client.reload();
  await client.waitForSelector("#clientLiveOrdersSection:visible");
  assert.match(await client.textContent("#clientLiveOrdersSection"), /46.55/);
  const final = (await get(slug)).data.orders;
  assert.equal(final.length, 1);
  assert.equal(final[0].status, "CERRADA");
  assert.equal(final[0].items.rounds.length, 2);
  done("logout, revocation and console");
  await admin.evaluate(() => CloudSync.logout()).catch(() => {});
  await fetch(auth + "/logout", { method: "POST", headers: { authorization: "Bearer " + owner } });
  assert([401, 403].includes((await get(slug)).status));
  done("one identity, commercial panel and four independent demo logins");
  const demos = ["nigusina", "aguabucina"];
  const demoUser = (await db.query("select id from auth.users where email=$1", [accounts.operator.email]))
    .rows[0].id;
  const demoTables = [];
  try {
    for (const tenant of demos) {
      await db.query("begin");
      try {
        await db.query(
          "insert into public.nigusina_restaurants(slug,name,admin_pin) values($1,upper($1),'')",
          [tenant],
        );
        await db.query(
          `insert into public.nigusina_state(id,payload)
          select $1,jsonb_set(payload,'{settings,brandName}',to_jsonb(upper($1::text))) from public.nigusina_state where id=$2`,
          [tenant, slug],
        );
        await db.query("select nig_private.sync_seats(id,payload) from public.nigusina_state where id=$1", [
          tenant,
        ]);
        await db.query("insert into nig_private.demo_access(tenant,uid) values($1,$2)", [tenant, demoUser]);
        await db.query("commit");
        demoTables.push(tenant);
      } catch (e) {
        await db.query("rollback");
        throw e;
      }
    }
    await section(sa, "overview");
    await write(sa, "#saRefreshBtn", "dashboard");
    await sa.waitForSelector("#saDemos:visible");
    assert.equal(await sa.locator("#saDemoList a").count(), 4);
    await snapshot(sa, "demo-switcher", 1440);
    await snapshot(sa, "demo-switcher", 360);
    for (const tenant of demos) {
      for (const view of ["admin", "cocina"]) {
        const href = "?r=" + tenant + "&vista=" + view;
        const a = sa.locator('#saDemoList a[href="' + href + '"]');
        assert.equal(await a.getAttribute("rel"), "noopener noreferrer");
        const screen = await page("/" + href);
        await login(screen, "operator");
        const isAdmin = view === "admin";
        await screen.waitForSelector(isAdmin ? "#adminShell.active" : "#kdsShell.active");
        assert.equal(
          await screen.innerText(isAdmin ? "#admHeaderBrand" : "#kdsBrandTitle"),
          tenant.toUpperCase(),
        );
        await screen.evaluate(() => CloudSync.logout()).catch(() => {});
        await screen.close();
      }
    }
    await write(sa, "#saRefreshBtn", "dashboard");
    assert(await sa.isVisible("#saDemos"));
  } finally {
    for (const tenant of demoTables) {
      // Restrict cleanup to mock records created here for the current synthetic operator.
      const res = await db.query(
        "delete from nig_private.demo_access where tenant=$1 and uid=$2 returning tenant",
        [tenant, demoUser],
      );
      if (res.rowCount === 1) {
        await db.query("delete from nig_private.tables where tenant=$1", [tenant]);
        await db.query("delete from public.nigusina_state where id=$1", [tenant]);
        await db.query("delete from public.nigusina_restaurants where slug=$1", [tenant]);
      }
    }
  }
  assert.deepEqual(errors, []);
  done("complete");
}
test()
  .catch((e) => {
    console.log(
      "FAIL",
      step,
      e.message.slice(0, 380),
      e.stack
        .split("\n")
        .filter((x) => x.includes("integration.cjs"))
        .slice(0, 2),
      errors,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    server.close();
    await db.end();
  });
