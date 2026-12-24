// Exercise the previously approved, immutable preview, with Vercel's same-project
// workload identity. Never pass the identity to a browser, redirect or third party.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const target = "https://nigusina-demo-fn41ydliu-ereinexo-pro.vercel.app";
const qa = "https://csxmywbnafviduxmmhpk.supabase.co";
const identity = process.env.VERCEL_OIDC_TOKEN;
const print = (...msg) => console.log("QA_CHECK", ...msg);
let step = "scope",
  browser,
  connectionErrors = 0,
  errors = 0,
  replies = 0;
const paths = new Set([
  "/",
  "/api/config",
  "/assets/cloud.js",
  "/assets/design.js",
  "/assets/themes.css",
  "/assets/purify.min.js",
]);
async function get(path) {
  assert(paths.has(new URL(target + path).pathname) && new URL(target + path).origin === target);
  const result = await fetch(target + path, {
    headers: { "x-vercel-trusted-oidc-idp-token": identity },
    redirect: "manual",
    signal: AbortSignal.timeout(18000),
  });
  if (!result.ok) {
    print("HTTP", new URL(target + path).pathname, result.status);
    throw Error();
  }
  return result;
}
async function test() {
  assert(
    identity &&
      process.env.VERCEL_ENV === "preview" &&
      process.env.VERCEL_GIT_COMMIT_REF === "audit/nigusina-stability",
  );
  step = "configuration";
  const cfg = await (await get("/api/config")).json();
  assert(
    cfg.configured &&
      cfg.preview &&
      cfg.url === qa &&
      cfg.anonKey === process.env.QA_SUPABASE_PUBLISHABLE_KEY,
  );
  print("protected preview 200 /api/config and QA confirmed");
  step = "assets";
  for (const p of [...paths].filter((p) => p.startsWith("/assets/"))) {
    const data = await (await get(p)).arrayBuffer();
    assert(Buffer.from(data).equals(readFileSync(p.slice(1))));
  }
  print("four approved JS/CSS assets match");
  step = "launch";
  const { default: chrome } = await import("@sparticuz/chromium");
  const pw = require("playwright-core");
  browser = await pw.chromium.launch({
    headless: true,
    args: chrome.args.filter((a) => a !== "--single-process"),
    executablePath: await chrome.executablePath(),
    env: {
      HOME: "/tmp",
      PATH: process.env.PATH,
      LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH || "",
      FONTCONFIG_PATH: process.env.FONTCONFIG_PATH || "/tmp/fonts",
    },
  });
  print("Chromium", browser.version());
  const views = {};
  async function tab(path, role) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: "block" });
    p.setDefaultTimeout(17000);
    p.on("pageerror", () => errors++);
    p.on("response", (r) => {
      if (new URL(r.url()).origin === qa) {
        replies++;
        if (r.status() >= 400) {
          connectionErrors++;
          print("API response", r.status());
        }
      }
    });
    await p.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin === target && request.method() === "GET" && paths.has(url.pathname)) {
        try {
          // Route the real deployed bytes with the deployment's CSP. Do not forward cookies.
          const r = await get(url.pathname + url.search);
          const headers = { "content-type": r.headers.get("content-type") };
          for (const k of [
            "content-security-policy",
            "referrer-policy",
            "x-content-type-options",
            "cache-control",
          ]) {
            const v = r.headers.get(k);
            if (v) headers[k] = v;
          }
          await route.fulfill({ status: r.status, headers, body: Buffer.from(await r.arrayBuffer()) });
        } catch {
          connectionErrors++;
          await route.abort().catch(() => {});
        }
      } else if (
        url.origin === qa &&
        ["/rest/v1/rpc/nigusina_api", "/auth/v1/token", "/auth/v1/logout"].includes(url.pathname)
      ) {
        await route.continue();
      } else await route.abort();
    });
    await p.goto(target + path, { waitUntil: "domcontentloaded" });
    if (role) {
      const prefix = role === "superadmin" ? "#superAdmin" : "#admin";
      await p.waitForSelector(prefix + "LoginModal.open");
      views[role] = p;
    }
    return p;
  }
  step = "menu";
  const page = await tab("/");
  await page.waitForSelector("#clientShell .product-card");
  const n = await page.locator(".product-card").count();
  assert(n > 0);
  assert.equal(await page.locator("#testNav a").count(), 4);
  for (const width of [360, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  print("live QA menu", n, "products, four viewports");
  step = "cart, reload and QR gating";
  await page.locator(".product-card .btn-gold").first().click();
  await page.click("#pmAddBtn");
  assert(await page.isDisabled("#viewOrderBtn"));
  assert(await page.isHidden("#sendWhatsAppBtn"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#clientShell .product-card");
  assert(await page.isDisabled("#viewOrderBtn"));
  assert.equal(await page.evaluate(() => cart.length), 1);
  assert(await page.isHidden("#sendWhatsAppBtn"));
  assert(await page.isVisible("#tableSelectorSection"));
  print("anonymous cart persisted, submission disabled without QR");
  step = "second catalog";
  const other = await tab("/?r=otro-qa");
  await other.waitForSelector("#clientShell .product-card");
  assert.equal(await other.locator(".product-card").count(), 1);
  assert.equal(await other.evaluate(() => cart.length), 0);
  await other.close();
  print("second tenant catalog distinct");
  for (const v of ["admin", "cocina", "superadmin"]) {
    step = "screen " + v;
    await tab("/?r=nigusina&vista=" + v, v);
    print("opened", v);
  }
  await page.close();
  if (process.env.QA_E2E_PROFILES?.startsWith("{")) {
    await require("./orders.cjs")({
      tab,
      views,
      print,
      setStep: (s) => (step = s),
      profiles: JSON.parse(process.env.QA_E2E_PROFILES),
    });
  }
  step = "runtime";
  assert.equal(connectionErrors + errors, 0);
  print("PASS", replies, "QA responses, zero JS or API errors");
}
test()
  .catch((e) => {
    print("FAIL", step, e.name, connectionErrors, errors);
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
