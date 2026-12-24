const el = (id) => document.getElementById(id);
function sheetValue(value) {
  const text = String(value ?? "");
  return /^\s*[=+@-]/.test(text) ? "'" + text : text;
}
function setMarkup(node, html) {
  const tr = node.tagName === "TR",
    tbody = node.tagName === "TBODY";
  if (tr) html = "<table><tbody><tr>" + html + "</tr></tbody></table>";
  if (tbody) html = "<table><tbody>" + html + "</tbody></table>";
  const cleaned = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      "div",
      "span",
      "strong",
      "em",
      "br",
      "b",
      "td",
      "tr",
      "th",
      "table",
      "tbody",
      "thead",
      "option",
      "p",
      "small",
      "h2",
      "h3",
      "code",
      "hr",
    ],
    ALLOWED_ATTR: ["class", "value", "colspan", "style"],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  node.replaceChildren(...(tr || tbody ? cleaned.querySelector(tr ? "tr" : "tbody") : cleaned).childNodes);
}
function safeLoadState(doc) {
  const st = structuredClone(DEFAULT_STATE);
  if (currentSlug !== "nigusina" || doc) {
    st.products = [];
    st.categories = [];
    st.tables = [];
    st.waiters = [];
    st.settings.brandName = currentSlug;
    st.settings.bannerImageDataUrl = "";
  }
  if (doc) {
    for (const k of ["products", "categories", "tables", "waiters"])
      if (Array.isArray(doc[k])) st[k] = doc[k];
    st.settings = { ...st.settings, ...doc.settings };
    for (const k of ["tableWaiterMap", "tableAccountSeq"])
      if (doc[k] && typeof doc[k] === "object") st[k] = doc[k];
    delete st.settings.adminPin;
    for (const w of st.waiters) delete w.pin;
  }
  return st;
}
function safeSaveState(st) {
  return CloudSync.pushConfig(st);
}
function configOf(st) {
  const { settings, categories, products, tables, waiters, tableWaiterMap, tableAccountSeq } = st;
  return structuredClone({
    settings,
    categories,
    products,
    tables,
    waiters,
    tableWaiterMap,
    tableAccountSeq,
  });
}
function detectTableFromUrl() {
  return (URL_PARAMS.get("mesa") || URL_PARAMS.get("table") || "").trim();
}
const CloudSync = (() => {
  let cfg,
    token,
    revision,
    codes = {},
    role,
    fetching = false,
    version = 0,
    poll,
    queued = Promise.resolve(),
    pending = 0,
    blocked = false;
  const qr = new URLSearchParams(location.hash.slice(1)).get("q") || "";
  let device;
  const privateQA = document.querySelector('meta[name="nigusina-private-preview"]') !== null;
  const loginPrefix = () => (currentView === "superadmin" ? "superAdmin" : "admin");
  async function configure() {
    const path = privateQA ? "/private-qa/config?view=" + currentView : "/api/config";
    const res = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw Error("Configuración no disponible");
    const conf = await res.json();
    if (typeof conf.configured !== "boolean") throw Error("Configuración incompleta");
    cfg = conf;
    if (!cfg.preview) return;
    el("testNav").hidden = false;
    document.body.classList.add("testing");
    for (const a of el("testNav").querySelectorAll("a")) {
      const target = a.dataset.screen;
      a.href =
        location.pathname +
        "?r=" +
        encodeURIComponent(currentSlug) +
        (target === "client" ? "" : "&vista=" + target);
      if (target === currentView) a.setAttribute("aria-current", "page");
    }
    if (privateQA && cfg.sampleTable && currentSlug === "nigusina") {
      el("testNav").querySelector("[data-screen=client]").textContent = "Mesa 1";
      if (currentView === "client" && !detectTableFromUrl() && !qr) URL_PARAMS.set("mesa", "1");
    }
  }
  function failedStart() {
    el("openingTitle").textContent = "No se pudo abrir esta pantalla";
    el("openingMessage").textContent =
      "Comprueba la conexión y vuelve a cargar. Si el enlace es privado, ábrelo con la cuenta que tiene acceso.";
    el("opening").hidden = false;
  }
  async function start() {
    try {
      await configure();
      if (currentView === "client") {
        restoreCart();
        const ok = await pullAll();
        if (!ok && el("clientShell").classList.contains("hidden")) failedStart();
        else el("opening").hidden = true;
        if (cfg.configured) subscribe();
        return;
      }
      const prefix = loginPrefix();
      const kitchen = currentView === "cocina";
      if (kitchen) el("admLoginTitle").textContent = "Acceso a cocina";
      document.title =
        currentView === "superadmin"
          ? "EREINEXO SUPER ADMIN QR"
          : (kitchen ? "Cocina" : "Administración") + " · " + currentSlug;
      if (privateQA && cfg.profile) {
        const email = el(prefix + "Email"),
          pass = el(prefix + "PinInput");
        email.value = cfg.profile.address;
        email.readOnly = true;
        const first = cfg.profile.first;
        pass.autocomplete = first ? "new-password" : "current-password";
        pass.placeholder = first ? "Mínimo 12 caracteres" : "Tu contraseña de prueba";
        const message = el(prefix + "Intro");
        message.hidden = false;
        message.textContent = first
          ? "Primer acceso. Elige una contraseña de prueba de 12 a 64 caracteres para este perfil."
          : "Usa la contraseña que elegiste para este perfil de prueba.";
        el(prefix + "LoginSubmitBtn").textContent = first ? "Activar y entrar" : "Entrar";
        if (cfg.profile.session) {
          const restored = await login(currentView === "superadmin", true);
          if (restored) {
            el("opening").hidden = true;
            return;
          }
        }
      }
      el("opening").hidden = true;
      el(prefix + "LoginModal").classList.add("open");
    } catch (error) {
      failedStart();
    }
  }
  function context() {
    const seat = detectTableFromUrl();
    if (currentView === "client" && !device) {
      const k = "diner:" + currentSlug + ":" + seat;
      try {
        device = localStorage.getItem(k) || crypto.randomUUID();
        localStorage.setItem(k, device);
      } catch (e) {
        device = crypto.randomUUID();
        showToast("Sin almacenamiento local. Mantén esta pestaña abierta.");
      }
    }
    return { slug: currentSlug, view: currentView, seat, qr, device };
  }
  function badge(ok, msg) {
    for (const id of ["cloudStatusBadge", "saCloudBadge", "kdsCloudBadge", "clientConnection"]) {
      const b = el(id);
      b.textContent = msg || (ok ? "Sincronizado" : "Sin conexión · Reintentando");
      b.className = "cloud-pill " + (ok ? "online" : "local");
      if (id === "clientConnection") b.hidden = ok;
    }
  }
  async function request(path, body) {
    if (!cfg) await configure();
    if (!cfg.configured) throw Error("Vista previa sin base de pruebas. Pedidos desactivados.");
    const demo =
      privateQA &&
      cfg.preview &&
      cfg.sampleTable &&
      currentView === "client" &&
      currentSlug === "nigusina" &&
      detectTableFromUrl() === "1" &&
      !qr &&
      path === "/rest/v1/rpc/nigusina_api";
    const r = await fetch(demo ? "/private-qa/api/mesa" : cfg.url + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: cfg.anonKey,
        ...(demo ? { "x-qa-table": "one" } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) {
      if ((r.status === 401 || r.status === 403) && token && role) {
        token = null;
        location.reload();
      }
      const reason = await r.json().catch(() => ({}));
      const err = new Error(
        {
          activation: "Usa entre 12 y 64 caracteres y un máximo de 72 bytes.",
          offline: "No se pudo contactar con la base de pruebas. Vuelve a intentarlo.",
          P0002: "No se encontró una cuenta verificada.",
          stale: "Hubo otro cambio. Recarga antes de continuar.",
          "changed price": "El precio cambió. Revisa el carrito.",
          "payment mismatch": "Importe o moneda diferente al contrato.",
          "wait for service": "Espera a que termine la ronda actual.",
          "active table": "Hay una mesa con cuenta abierta.",
        }[reason.code === "P0002" ? reason.code : reason.message] ||
          (r.status === 409
            ? "Registro duplicado. Actualiza los datos."
            : r.status === 403
              ? "Acceso denegado. Revisa la sesión o el QR."
              : "No se pudo confirmar la operación."),
      );
      err.rejected = r.status >= 400 && r.status < 500;
      throw err;
    }
    return r.status === 204 ? true : r.json();
  }
  async function rpc(op, params = {}) {
    const result = await request("/rest/v1/rpc/nigusina_api", { op, p: { ...context(), ...params } });
    if (op === "dashboard" && currentView === "superadmin") renderDemoAccess(result?.demos);
    return result;
  }
  async function write(op, params) {
    try {
      const data = await rpc(op, params);
      if (!data?.ok) throw Error("Sin confirmación");
      badge(true);
      return true;
    } catch (e) {
      showToast(e.message);
      badge(false, "Operación no confirmada");
      return false;
    }
  }
  async function login(superUser, resume = false) {
    const prefix = superUser ? "superAdmin" : "admin",
      error = el(prefix + "PinError"),
      pass = el(prefix + "PinInput");
    const button = el(prefix + "LoginSubmitBtn");
    error.style.display = "none";
    if (button.disabled) return false;
    button.disabled = true;
    try {
      if (
        privateQA &&
        cfg.profile?.first &&
        !resume &&
        (pass.value.length < 12 || pass.value.length > 64 || new TextEncoder().encode(pass.value).length > 72)
      ) {
        error.textContent = "Usa de 12 a 64 caracteres y un máximo de 72 bytes.";
        error.style.display = "block";
        return false;
      }
      const a = await request("/auth/v1/token?grant_type=password", {
        ...(privateQA ? { view: currentView, resume, nonce: cfg.nonce } : {}),
        email: el(prefix + "Email").value.trim(),
        password: pass.value,
      });
      token = a.access_token;
      if (!token) throw Error("Sesión no válida");
      if (superUser) {
        if (!(await SuperAdminCtrl.loadAndRender())) throw Error("Acceso comercial no autorizado");
        role = "commercial";
        el("superAdminShell").classList.add("active");
      } else {
        if (!(await pullAll()) || !["owner", "staff", "kitchen"].includes(role))
          throw Error("Sin acceso al restaurante");
        if (currentView === "cocina") KdsCtrl.open();
        else {
          adminAuthenticated = true;
          openAdminPanel();
        }
        subscribe();
      }
      el(prefix + "LoginModal").classList.remove("open");
      return true;
    } catch (e) {
      token = null;
      error.textContent = privateQA
        ? "No se pudo entrar. Verifica la contraseña y la conexión. Si el problema continúa, recarga la página."
        : cfg?.configured
          ? "No se pudo iniciar sesión. Verifica tus datos y permisos."
          : e.message;
      error.style.display = "block";
      return false;
    } finally {
      button.disabled = false;
      pass.value = "";
    }
  }
  async function logout() {
    clearInterval(poll);
    try {
      if (token) await request("/auth/v1/logout?scope=local", privateQA ? { view: currentView } : {});
    } catch (e) {
      console.warn("No se pudo revocar la sesión remota.");
    } finally {
      token = null;
      location.reload();
    }
  }
  async function pullAll(force = false) {
    if ((fetching && !force) || pending || currentView === "superadmin") return false;
    fetching = true;
    const ticket = ++version;
    try {
      const result = await rpc("snapshot", { revision });
      if (ticket !== version) return false;
      if (result.paused) {
        el("opening").hidden = true;
        showPausedScreen(result.name);
        revision = null;
        return true;
      }
      if (!result.role || !Array.isArray(result.orders)) throw Error("Datos incompletos");
      role = result.role;
      const old = appState.orders;
      const changed = result.config != null;
      if (changed) {
        if (revision && currentView === "admin") {
          blocked = true;
          badge(false, "Cambios externos · Recarga para editar");
        } else {
          appState = safeLoadState(result.config);
          revision = result.revision;
          codes = result.codes || {};
        }
      }
      const orders = result.orders.map(mapRowToOrder);
      const different =
        orders.length !== old.length ||
        orders.some((o, i) => o.id !== old[i]?.id || o.version !== old[i]?.version);
      appState.orders = orders;
      if (!blocked) badge(true);
      if (!changed && !different && !force) return true;
      for (const o of orders) {
        const before = old.find((x) => x.id === o.id);
        if (before?.status === o.status) continue;
        if (currentView === "admin" && o.status === "PIDIO_CUENTA") triggerAdminBillAlert(o);
        if (currentView === "cocina" && o.status === "EN_COCINA") KdsCtrl.notifyNewOrder(o.orderNumber);
        if (currentView === "client" && before) showClientStatusPopup(o, o.status);
      }
      if (currentView === "client") {
        el("pausedScreen").classList.remove("active");
        el("clientShell").classList.remove("hidden");
        selectedTable = result.validTable ? detectTableFromUrl() : "";
        if (changed) {
          applyThemeTokens();
          renderClientHeaderAndHero();
          renderCategories();
          renderMenu();
          renderStickyBar();
        }
        renderClientLiveOrders();
        el("opening").hidden = true;
      } else if (currentView === "cocina") {
        applyKitchenDesign();
        KdsCtrl.render();
      } else if (adminAuthenticated) {
        renderAdminOrders();
        renderAdminTables();
        renderAdminStaff();
      }
      return true;
    } catch (e) {
      if (ticket === version) badge(false, cfg?.configured === false ? e.message : undefined);
      if (e.rejected && token && role) {
        token = null;
        location.reload();
      }
      if (currentView === "client" && !revision && currentSlug === "nigusina" && cfg?.configured === false) {
        el("clientShell").classList.remove("hidden");
        applyThemeTokens();
        renderClientHeaderAndHero();
        renderCategories();
        renderMenu();
        renderStickyBar();
      }
      return false;
    } finally {
      if (ticket === version) fetching = false;
    }
  }
  function subscribe() {
    clearInterval(poll);
    poll = setInterval(() => {
      if (!document.hidden) pullAll();
    }, 4000);
  }
  function pushConfig(st) {
    if (role !== "owner" || !revision || blocked) {
      showToast("Sin guardar. Recarga la configuración.");
      return Promise.resolve(false);
    }
    const config = configOf(st);
    pending++;
    version++;
    fetching = false;
    badge(false, "Guardando…");
    queued = queued.then(async () => {
      try {
        if (blocked) throw Error("Recarga antes de guardar.");
        const r = await rpc("save", { config, revision });
        if (!r.revision) throw Error("Sin confirmación");
        revision = r.revision;
        codes = r.codes || {};
        renderAdminTables();
        badge(true);
        return true;
      } catch (e) {
        blocked = true;
        badge(false, "Sin guardar · Recarga para continuar");
        showToast(e.message);
        return false;
      } finally {
        pending--;
      }
    });
    return queued;
  }
  async function updateOrderStatus(o, status, params = {}) {
    const ok = await write("status", { id: o.id, status, version: o.version, ...params });
    await pullAll(true);
    return ok;
  }
  return {
    login,
    logout,
    write,
    rpc,
    pullAll,
    pushConfig,
    updateOrderStatus,
    subscribe,
    context,
    code: (t) => codes[t],
    role: () => role,
    init: start,
    pushOrder: (payload) => rpc("submit", payload),
    clearOrders: async () => {
      if (await write("archive")) {
        await pullAll(true);
        showToast("Historial cerrado archivado");
      }
    },
  };
})();

// One durable intent per restaurant and table. Unknown outcomes must retry the same payload.
let sending = false,
  intent = null;
function draftKey() {
  return "cart.v3:" + currentSlug + ":" + detectTableFromUrl();
}
function saveCart() {
  if (currentView !== "client") return;
  try {
    if (cart.length || intent)
      localStorage.setItem(draftKey(), JSON.stringify({ cart, intent, notes: el("kitchenNotes").value }));
    else localStorage.removeItem(draftKey());
    return true;
  } catch (e) {
    showToast("No se pudo conservar el carrito en este dispositivo.");
    return false;
  }
}
function restoreCart() {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey()));
    if (Array.isArray(d?.cart)) {
      cart = d.cart;
      intent = d.intent;
      el("kitchenNotes").value = d.notes || "";
      if (intent) el("orderSync").textContent = "Envío sin confirmar. Reintenta para recuperar el resultado.";
    }
  } catch (e) {
    showToast("No se pudo recuperar el carrito.");
  }
  el("kitchenNotes").oninput = saveCart;
}
async function handleSendWhatsApp() {
  if (sending || !selectedTable || !cart.length) return;
  const info = el("orderSync");
  sending = true;
  try {
    if (!intent)
      intent = {
        request: crypto.randomUUID(),
        cart: structuredClone(cart),
        notes: el("kitchenNotes").value,
        expected: OrderEngine.calcCartSubtotal(cart, appState.products),
      };
    if (!saveCart()) {
      intent = null;
      throw Error("Sin espacio local");
    }
    renderCartModal();
    info.textContent = "Enviando pedido…";
    const r = await CloudSync.pushOrder(intent);
    if (!r?.id || !r.number || !r.round || !Array.isArray(r.lines)) throw Error("Respuesta incompleta");
    intent = null;
    cart = [];
    el("kitchenNotes").value = "";
    saveCart();
    rememberClientOrder(r.number);
    info.textContent = "";
    el("waSuccessTitle").textContent = I18N[currentLang].waReady(r.number, r.prep, r.code);
    el("waPreviewBox").textContent = [
      r.number + " · " + selectedTable + " · R" + r.round,
      ...r.lines.map((i) => i.qty + " × " + i.nameEs + "   " + fmtPrice(i.lineTotal)),
      fmtPrice(r.total),
    ].join("\n");
    el("waDirectLink").hidden = true;
    el("waSuccessBox").style.display = "block";
    renderMenu();
    renderStickyBar();
    await CloudSync.pullAll(true);
  } catch (e) {
    if (e.rejected) {
      intent = null;
      saveCart();
    }
    info.textContent =
      "Pedido sin confirmar. Conservamos tu carrito. " + (e.rejected ? e.message : "Reintenta con conexión.");
  } finally {
    sending = false;
    renderCartModal();
  }
}
async function updateOrderStatusLocalAndCloud(orderNumber, status) {
  const o = appState.orders.find((x) => x.orderNumber === orderNumber);
  if (o && (await CloudSync.updateOrderStatus(o, status)))
    showToast(orderNumber + " · " + getOrderStatusLabel(status, "es"));
}
async function compressUploadedImage(file, maxW, callback, quality = 0.84) {
  try {
    if (
      !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
      !file.size ||
      file.size > 5 * 1024 * 1024
    )
      throw Error();
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const type =
      bytes[0] === 255 && bytes[1] === 216
        ? "image/jpeg"
        : bytes[0] === 137 && bytes[1] === 80
          ? "image/png"
          : String.fromCharCode(...bytes.slice(8)) === "WEBP"
            ? "image/webp"
            : "";
    if (type !== file.type) throw Error();
    const bitmap = await createImageBitmap(file);
    if (bitmap.width * bitmap.height > 20000000) {
      bitmap.close();
      throw Error();
    }
    const k = Math.min(1, maxW / Math.max(bitmap.width, bitmap.height)),
      c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bitmap.width * k));
    c.height = Math.max(1, Math.round(bitmap.height * k));
    c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
    bitmap.close();
    const data = c.toDataURL("image/webp", quality);
    if (data.length > 1200000) throw Error();
    callback(data);
  } catch (e) {
    showToast("Imagen inválida. Usa PNG, JPEG o WebP de hasta 5 MB.");
  }
}
function mapRowToOrder(row) {
  const rawItems = row.items;
  const isV2 = rawItems && !Array.isArray(rawItems) && typeof rawItems === "object" && rawItems._v === 2;
  const flatItems = isV2
    ? Array.isArray(rawItems.flatItems)
      ? rawItems.flatItems
      : []
    : Array.isArray(rawItems)
      ? rawItems
      : [];
  const rounds =
    isV2 && Array.isArray(rawItems.rounds)
      ? rawItems.rounds
      : [
          {
            roundNumber: 1,
            createdAt: row.created_at || new Date().toISOString(),
            status: row.status || "PENDIENTE",
            kitchenNotes: row.note || "",
            items: flatItems,
            subtotal: Number(row.subtotal || 0),
          },
        ];
  return {
    id: row.id,
    version: row.version,
    orderNumber: row.display_number || row.id,
    table: row.table_name,
    items: flatItems,
    rounds,
    kitchenNotes: row.note || "",
    subtotal: Number(row.subtotal || 0),
    status: row.status || "PENDIENTE",
    prepTime: row.prep_time || "15–20 min",
    verifyCode: row.verify_code || "",
    createdAt: row.created_at || new Date().toISOString(),
    waiterId: isV2 ? rawItems.waiterId || "" : "",
    waiterName: isV2 ? rawItems.waiterName || "Sin asignar" : "Sin asignar",
    managerName: isV2 ? rawItems.managerName || "" : "",
    taxRate:
      isV2 && rawItems.taxRate !== undefined
        ? Number(rawItems.taxRate)
        : Number(appState.settings?.taxRate ?? 15),
    tipAmount: isV2 ? Number(rawItems.tipAmount || 0) : 0,
    paymentMethod: isV2 ? rawItems.paymentMethod || "" : "",
    closedAt: isV2 ? rawItems.closedAt || null : null,
  };
}
