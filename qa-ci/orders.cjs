// One authorised test run, using disposable profiles and a free QA table only.
const assert = require("node:assert/strict");
const jsQR = require("jsqr");
module.exports = async ({ tab, views, print, setStep, profiles }) => {
  const { admin, cocina: cook, superadmin: sa } = views;
  const service = "https://csxmywbnafviduxmmhpk.supabase.co";
  const order = async (page, button, op = "status") => {
    const [res] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url() === service + "/rest/v1/rpc/nigusina_api" &&
          r.request().method() === "POST" &&
          r.request().postDataJSON().op === op,
      ),
      button.click(),
    ]);
    assert(res.ok());
    return res.json();
  };
  for (const role of ["superadmin", "admin", "cocina"]) {
    setStep("identity " + role);
    const page = views[role],
      account = profiles[role];
    assert(/^preview-(admin|cocina|superadmin)-[a-f0-9]{12}@example\.com$/.test(account.email));
    const pref = role === "superadmin" ? "#superAdmin" : "#admin";
    await page.fill(pref + "Email", account.email);
    await page.fill(pref + "PinInput", account.password);
    await page.click(pref + "LoginSubmitBtn");
    await page.waitForSelector(role === "cocina" ? "#kdsShell.active" : pref + "Shell.active");
    print("authenticated", role);
  }
  setStep("commercial");
  await sa.click("[data-sa-page=restaurants]");
  assert.match(await sa.innerText("#superAdminShell"), /NIGUSINA/i);
  await admin.click("[data-tab=kitchen]");
  await admin.waitForSelector("#saveKitchen");
  await admin.click("[data-tab=tables]");
  setStep("table QR");
  const card = admin.locator("#admQrGrid .qr-card").filter({ hasText: "Abrir mesa 5" });
  assert.equal(await card.count(), 1);
  setStep("free table");
  assert.match(await card.innerText(), /Mesa Libre/i);
  setStep("QR canvas");
  const pix = await card
    .locator("canvas")
    .evaluate((c) => ({
      width: c.width,
      height: c.height,
      rgba: Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data),
    }));
  setStep("decode QR");
  const qr = jsQR(Uint8ClampedArray.from(pix.rgba), pix.width, pix.height)?.data;
  assert(qr && qr === (await card.locator("a").getAttribute("href")));
  setStep("QR origin and table");
  const url = new URL(qr);
  assert(
    url.origin === new URL(admin.url()).origin &&
      url.searchParams.get("mesa") === "5" &&
      url.searchParams.get("r") === "nigusina",
  );
  setStep("verify mobile table");
  const guest = await tab(url.pathname + url.search + url.hash);
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.waitForSelector("#menuContainer .product-card");
  assert.equal(await guest.evaluate(() => selectedTable), "5");
  print("commercial listing, kitchen settings, decoded QR and mobile table 5");
  await admin.click("[data-tab=orders]");
  const refresh = (p) => p.evaluate(() => CloudSync.pullAll(true));
  const dismiss = async () => {
    if (await guest.isVisible("#closeClientPopupBtn")) await guest.click("#closeClientPopupBtn");
  };
  let ticket;
  for (const [ix, note] of ["Prueba Vercel A", "Prueba Vercel B"].entries()) {
    setStep("submit " + (ix + 1));
    await refresh(guest);
    await dismiss();
    await guest.locator(".product-card .btn-gold").first().click();
    await guest.click("#pmAddBtn");
    await guest.click("#viewOrderBtn");
    await guest.fill("#kitchenNotes", note);
    const rec = await order(guest, guest.locator("#sendWhatsAppBtn"), "submit");
    assert(rec.id && rec.number && rec.round === ix + 1);
    if (ticket) assert(rec.id === ticket.id);
    ticket = rec;
    await guest.waitForSelector("#waSuccessBox");
    await guest.click("#closeCartModalBtn");
    const row = admin.locator("#admOrdersTbody tr").filter({ hasText: ticket.number });
    setStep("approve " + (ix + 1));
    await refresh(admin);
    await order(admin, row.getByRole("button", { name: /Aprobar/ }));
    setStep("prepare " + (ix + 1));
    await refresh(cook);
    const command = cook.locator(".kds-card").filter({ hasText: ticket.number });
    await command.filter({ hasText: note }).waitFor({ state: "visible" });
    if (ix) assert(!(await command.innerText()).includes("Prueba Vercel A"));
    await order(cook, command.locator(".kds-btn-ready"));
    setStep("service " + (ix + 1));
    await refresh(admin);
    await order(admin, row.getByRole("button", { name: /Marcar Servido/ }));
    print("round", ix + 1, "received, approved, kitchen current notes, ready, served");
  }
  setStep("bill");
  await refresh(guest);
  await dismiss();
  await order(guest, guest.locator(".btn-bill-request"));
  await refresh(admin);
  if (await admin.isVisible("#closeBillAlertBtn")) await admin.click("#closeBillAlertBtn");
  const row = admin.locator("#admOrdersTbody tr").filter({ hasText: ticket.number });
  await row.getByRole("button", { name: /Cerrar Cuenta/ }).click();
  await admin.fill("#closeAccTipAmount", "4");
  const total = await admin.textContent("#closeAccFinalTotal");
  assert(/46[.,]55/.test(total));
  await order(admin, admin.locator("#confirmCloseAccountBtn"));
  setStep("receipt");
  await guest.reload({ waitUntil: "domcontentloaded" });
  await guest.waitForSelector("#clientLiveOrdersSection:visible");
  assert.match(await guest.textContent("#clientLiveOrdersSection"), /46[.,]55/);
  print("bill 46.55 closed, persisted after reload, no payment processor");
};
