const fonts = [
  "Cormorant Garamond",
  "Plus Jakarta Sans",
  "Georgia",
  "Arial",
  "Times New Roman",
  "Verdana",
  "Trebuchet MS",
  "Playfair Display",
  "Montserrat",
  "Poppins",
  "Inter",
  "Oswald",
  "Lora",
  "Cinzel",
  "Bodoni Moda",
  "Dancing Script",
];
const colors = {
  primary: "#151316",
  secondary: "#cfc5b7",
  accent: "#d7b77b",
  background: "#0b0b0d",
  surface: "#181719",
  title: "#fff6e5",
  text: "#f3ede4",
  price: "#e7c789",
  button: "#d7b77b",
  border: "#443c32",
};
const light = {
  primary: "#ffffff",
  secondary: "#595449",
  accent: "#765126",
  background: "#faf8f3",
  surface: "#ffffff",
  title: "#1f2522",
  text: "#312f2c",
  price: "#71451c",
  button: "#243c33",
  border: "#d8d6ca",
};
const DESIGN_DEFAULTS = {
  ...colors,
  mode: "dark",
  titleFont: fonts[0],
  bodyFont: fonts[1],
  priceFont: fonts[1],
  titleSize: 30,
  bodySize: 15,
  priceSize: 18,
  weight: 600,
  layout: "editorial",
  categories: "tabs",
  buttons: "pill",
  radius: 16,
  gap: 20,
  logoSize: 52,
  position: "left",
  header: "full",
  backgroundStyle: "solid",
  gradient: "#33291c",
  kitchenFont: fonts[1],
  kitchenText: "#f7fafc",
  kitchenBackground: "#101923",
  kitchenColumns: 2,
  kitchenSize: 21,
  kitchenOrder: "old",
  kitchenCard: "regular",
  kitchenControls: "bottom",
};
const templates = {
  "Luxury Cinematic": {},
  "Luxury Minimalist": {
    ...light,
    mode: "light",
    titleFont: "Bodoni Moda",
    layout: "grid",
    gap: 30,
    radius: 4,
    buttons: "square",
    position: "center",
  },
  "Artisan Premium": {
    ...light,
    mode: "light",
    background: "#f2e8d9",
    surface: "#fff9ee",
    button: "#814321",
    title: "#49321c",
    titleFont: "Lora",
    priceFont: "Georgia",
    layout: "list",
    categories: "list",
    gap: 22,
    radius: 10,
  },
  "Urban Contemporary": {
    titleFont: "Oswald",
    bodyFont: "Inter",
    weight: 700,
    background: "#101218",
    surface: "#1c212a",
    button: "#b8eb67",
    accent: "#b8eb67",
    price: "#ffffff",
    layout: "hero",
    categories: "tiles",
    gap: 14,
    radius: 6,
    buttons: "soft",
  },
};
const options = {
  mode: ["Modo", "dark|Oscuro", "light|Claro"],
  layout: [
    "Productos",
    "editorial|Editorial",
    "grid|Cuadrícula",
    "list|Lista",
    "compact|Compacto",
    "hero|Fotografía",
  ],
  categories: ["Categorías", "tabs|Pestañas", "list|Lista", "tiles|Mosaicos"],
  position: ["Posición del logo", "left|Izquierda", "center|Centrado", "right|Derecha"],
  header: ["Encabezado", "full|Con portada", "compact|Solo cabecera"],
  buttons: ["Botón", "pill|Píldora", "soft|Redondeado", "square|Recto"],
  backgroundStyle: ["Fondo", "solid|Sólido", "gradient|Degradado", "image|Imagen"],
  kitchenOrder: ["Orden", "old|Primero los antiguos", "new|Primero los recientes"],
  kitchenCard: ["Tarjetas", "regular|Normales", "large|Grandes", "dense|Compactas"],
  kitchenControls: ["Controles", "bottom|Abajo", "top|Arriba"],
};
const labels = {
  titleFont: "Títulos",
  bodyFont: "Textos",
  priceFont: "Precios",
  primary: "Principal",
  secondary: "Secundario",
  accent: "Acento",
  background: "Fondo general",
  surface: "Tarjeta",
  title: "Títulos",
  text: "Textos",
  price: "Precios",
  button: "Botones",
  border: "Bordes",
  gradient: "Fin del degradado",
  kitchenFont: "Tipografía",
  kitchenBackground: "Fondo",
  kitchenText: "Texto",
};
const bounds = {
  titleSize: ["Títulos (px)", 18, 48],
  bodySize: ["Texto (px)", 13, 23],
  priceSize: ["Precios (px)", 14, 32],
  weight: ["Grosor de títulos", 400, 800],
  radius: ["Radio", 0, 36],
  gap: ["Espacio", 8, 36],
  logoSize: ["Logo (px)", 36, 96],
  kitchenSize: ["Texto (px)", 16, 34],
  kitchenColumns: ["Columnas", 1, 5],
};
const validHex = (x) => /^#[a-f0-9]{6}$/i.test(x);
function luminance(c) {
  const [r, g, b] = c
    .slice(1)
    .match(/../g)
    .map((x) => parseInt(x, 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ink(bg, fg) {
  const l = luminance(bg),
    f = luminance(fg);
  return (Math.max(l, f) + 0.05) / (Math.min(l, f) + 0.05) >= 4.5 ? fg : l > 0.179 ? "#000000" : "#ffffff";
}
let designDraft = {},
  bgPhoto = "";
function normalizeDesign(raw = {}) {
  const d = { ...DESIGN_DEFAULTS };
  if (raw?.mode === "light") Object.assign(d, light);
  for (const k in d) {
    const v = raw?.[k];
    if (v == null || v === "") continue;
    if (bounds[k]) {
      if (Number.isFinite(+v)) d[k] = Math.max(bounds[k][1], Math.min(bounds[k][2], Math.round(+v)));
    } else if (
      options[k]
        ? options[k].slice(1).some((x) => x.split("|")[0] === v)
        : k.endsWith("Font")
          ? fonts.includes(v)
          : validHex(v)
    )
      d[k] = v;
  }
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(raw?.bgPhoto)) d.bgPhoto = raw.bgPhoto;
  return d;
}
const designFor = (s) => normalizeDesign({ accent: s.goldColor, button: s.goldColor, ...s.design });
function readDesign() {
  const raw = { bgPhoto };
  for (const k in DESIGN_DEFAULTS) raw[k] = el("design_" + k).value;
  return normalizeDesign(raw);
}
function fillDesign(raw) {
  const d = normalizeDesign(raw);
  bgPhoto = d.bgPhoto || "";
  for (const k in DESIGN_DEFAULTS) {
    el("design_" + k).value = d[k];
    const hex = el("hex_" + k);
    if (hex) hex.value = d[k];
  }
  previewDesign();
}
function initDraft(s) {
  designDraft = { logoDataUrl: s.logoDataUrl, bannerImageDataUrl: s.bannerImageDataUrl };
  fillDesign(designFor(s));
}
function initDesigner() {
  const host = el("designFields");
  for (const [label, keys] of [
    ["Composición", "layout categories buttons radius gap header position logoSize"],
    ["Tipografía", "titleFont titleSize bodyFont bodySize priceFont priceSize weight"],
    [
      "Color y fondo",
      "mode backgroundStyle primary secondary accent background surface title text price button border gradient",
    ],
    [
      "Cocina · KDS",
      "kitchenFont kitchenSize kitchenColumns kitchenOrder kitchenCard kitchenControls kitchenBackground kitchenText",
    ],
  ]) {
    const section = document.createElement("details");
    section.open = label === "Composición";
    const heading = document.createElement("summary");
    heading.textContent = label;
    const grid = document.createElement("div");
    grid.className = "form-grid";
    section.append(heading, grid);
    host.append(section);
    for (const k of keys.split(" ")) {
      const label = document.createElement("label");
      label.textContent = labels[k] || bounds[k]?.[0] || options[k][0];
      const sel = k.endsWith("Font") || options[k],
        input = document.createElement(sel ? "select" : "input");
      input.id = "design_" + k;
      input.className = "light-input";
      label.htmlFor = input.id;
      label.append(input);
      if (sel) {
        for (const item of options[k]?.slice(1) || fonts) {
          const [v, n] = item.split("|");
          input.add(new Option(n || v, v));
        }
      } else if (bounds[k])
        Object.assign(input, {
          type: "number",
          min: bounds[k][1],
          max: bounds[k][2],
          step: k === "weight" ? 100 : 1,
        });
      else {
        input.type = "color";
        const hex = document.createElement("input");
        hex.id = "hex_" + k;
        hex.className = "light-input";
        hex.setAttribute("aria-label", labels[k] + " HEX");
        hex.maxLength = 7;
        input.oninput = () => (hex.value = input.value);
        hex.oninput = () => {
          if (validHex(hex.value)) input.value = hex.value;
        };
        grid.append(label, hex);
        continue;
      }
      grid.append(label);
    }
    if (keys.includes("gradient")) {
      const uploader = document.createElement("input");
      uploader.type = "file";
      uploader.accept = "image/jpeg,image/webp,image/png";
      uploader.setAttribute("aria-label", "Imagen de fondo");
      uploader.onchange = () =>
        compressUploadedImage(uploader.files[0], 1280, (img) =>
          fillDesign({ ...readDesign(), bgPhoto: img, backgroundStyle: "image" }),
        );
      section.append(uploader);
    }
  }
  el("design_mode").onchange = () =>
    fillDesign({ ...readDesign(), ...(el("design_mode").value === "light" ? light : colors) });
  for (const [name, values] of Object.entries(templates)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn-adm-secondary";
    b.textContent = name;
    b.onclick = () =>
      fillDesign({
        ...DESIGN_DEFAULTS,
        ...values,
        ...Object.fromEntries(Object.entries(readDesign()).filter(([k]) => k.startsWith("kitchen"))),
      });
    el("presets").append(b);
  }
  host.oninput = previewDesign;
  el("designReset").onclick = () => fillDesign(DESIGN_DEFAULTS);
  el("designCancel").onclick = () => {
    renderAdminAll();
    showToast("Cambios descartados");
  };
  for (const key of ["setBrandName", "setSubEs", "setHeroTitleEs", "setBannerMode", "setCurrency"])
    el(key).addEventListener("input", previewDesign);
}
function applyRestaurantDesign(root, d) {
  const vars = {
    "bg-deep": d.background,
    "bg-surface": d.surface,
    "bg-elevated": d.surface,
    "bg-card-hover": d.surface,
    gold: ink(d.surface, d.accent),
    "gold-hover": ink(d.surface, d.accent),
    "gold-soft": d.accent + "22",
    "gold-border": d.border,
    "text-primary": ink(d.surface, d.text),
    "text-secondary": ink(d.surface, d.secondary),
    "text-muted": ink(d.surface, d.secondary),
    "font-serif": d.titleFont + ", Georgia, serif",
    "font-sans": d.bodyFont + ", sans-serif",
    primary: d.primary,
    "head-text": ink(d.primary, d.title),
    "head-sub": ink(d.primary, d.secondary),
    heading: ink(d.background, d.title),
    title: ink(d.surface, d.title),
    price: ink(d.surface, d.price),
    button: d.button,
    "btn-ink": ink(d.button, "#ffffff"),
    "price-font": d.priceFont + ",sans-serif",
    "price-size": d.priceSize + "px",
    "body-size": d.bodySize + "px",
    "title-size": d.titleSize + "px",
    weight: d.weight,
    space: d.gap + "px",
    radius: d.radius + "px",
    logo: d.logoSize + "px",
    "btn-radius": { soft: "10px", square: "0", pill: "99px" }[d.buttons],
  };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty("--" + k, v);
  for (const k of ["position", "layout", "categories", "header", "mode"]) root.dataset[k] = d[k];
  root.style.backgroundImage =
    d.backgroundStyle === "gradient"
      ? "linear-gradient(155deg," + d.background + "," + d.gradient + ")"
      : d.backgroundStyle === "image" && d.bgPhoto
        ? "linear-gradient(" + d.background + "d9," + d.background + 'd9),url("' + d.bgPhoto + '")'
        : "none";
}
function applyThemeTokens() {
  const d = designFor(appState.settings);
  for (const id of ["clientShell", "cartModal", "productModal"]) applyRestaurantDesign(el(id), d);
}
function previewDesign() {
  const d = readDesign(),
    root = el("designPreview");
  root.replaceChildren();
  applyRestaurantDesign(root, d);
  function make(parent, tag, cls, text) {
    const n = document.createElement(tag);
    n.className = cls;
    n.textContent = text || "";
    parent.append(n);
    return n;
  }
  const banner = make(root, "div", "brand-group");
  if (designDraft.logoDataUrl) {
    const img = make(make(banner, "div", "brand-logo-wrap"), "img", "");
    img.src = designDraft.logoDataUrl;
    img.alt = "Logo";
  }
  make(banner, "h3", "brand-name", el("setBrandName").value);
  const hero = make(root, "div", "hero-band");
  if (designDraft.bannerImageDataUrl && el("setBannerMode").value === "image") {
    hero.classList.add("has-banner-img");
    hero.style.backgroundImage = 'url("' + designDraft.bannerImageDataUrl + '")';
  }
  make(hero, "div", "hero-title", el("setHeroTitleEs").value);
  const nav = make(root, "div", "cat-nav");
  for (const [i, c] of appState.categories.slice(0, 3).entries())
    make(nav, "span", "cat-pill" + (i ? "" : " active"), c.nameEs);
  const grid = make(root, "div", "product-grid");
  for (const p of appState.products.slice(0, 2)) {
    const card = make(grid, "article", "product-card");
    if (p.image) {
      const img = make(make(card, "div", "product-media"), "img", "");
      img.src = p.image;
      img.alt = p.nameEs;
    }
    const body = make(card, "div", "product-body");
    make(body, "h3", "product-title", p.nameEs);
    make(body, "div", "product-price", el("setCurrency").value + Number(p.price).toFixed(2));
    make(body, "p", "product-desc", p.descEs);
    make(body, "span", "btn-gold", p.available ? "Agregar" : "Agotado");
  }
  el("contrastHint").textContent = ["text", "title", "secondary", "price", "accent"].some(
    (k) => ink(d.surface, d[k]) !== d[k],
  )
    ? "Ajustamos el contraste del texto para facilitar la lectura."
    : "";
}
function applyKitchenDesign() {
  const d = designFor(appState.settings),
    k = el("kdsShell");
  for (const [key, value] of Object.entries({
    columns: d.kitchenColumns,
    size: d.kitchenSize + "px",
    font: d.kitchenFont + ", sans-serif",
    paper: d.kitchenBackground,
    ink: ink(d.kitchenBackground, d.kitchenText),
    padding: { regular: 20, dense: 12, large: 32 }[d.kitchenCard] + "px",
  }))
    k.style.setProperty("--k-" + key, value);
  k.dataset.controls = d.kitchenControls;
}
const pages = {
  overview: "Panel general",
  restaurants: "Restaurantes",
  register: "Registro de restaurantes",
  subscriptions: "Suscripciones",
  payments: "Pagos y facturación",
  settings: "Configuración",
  security: "Seguridad",
};
function selectPage(id) {
  for (const b of document.querySelectorAll("[data-sa-page]"))
    b.setAttribute("aria-current", b.dataset.saPage === id ? "page" : "false");
  for (const n of document.querySelectorAll("[data-sa-section]")) n.hidden = n.dataset.saSection !== id;
  el("saPageTitle").textContent = pages[id];
  window.scrollTo(0, 0);
}
const baseIdentity = { theme: "blue", blue: "#09274e", cyan: "#73dcff", logo: "", size: 52 };
let corporateLogo = "";
function identity() {
  return {
    theme: el("saAppearance").value,
    blue: el("saBlue").value,
    cyan: el("saCyan").value,
    size: +el("saSize").value,
    logo: corporateLogo,
  };
}
function drawIdentity() {
  const d = identity(),
    white = d.theme === "white",
    main = luminance(d.blue) < 0.13 ? d.blue : baseIdentity.blue;
  document.body.dataset.corporate = d.theme;
  document.body.style.setProperty("--navy", main);
  document.body.style.setProperty("--action", white ? main : ink(main, d.cyan));
  document.body.style.setProperty("--action-ink", ink(white ? main : ink(main, d.cyan), "#ffffff"));
  const box = el("identityPreview"),
    logo = el("saCorporateLogo");
  box.replaceChildren();
  logo.replaceChildren();
  logo.hidden = !d.logo;
  if (d.logo) {
    const img = new Image();
    img.width = d.size;
    img.height = d.size;
    img.src = d.logo;
    img.alt = "Logotipo EREINEXO";
    box.append(img);
    logo.append(img.cloneNode());
  }
  box.append("EREINEXO SUPER ADMIN QR");
}
function fillIdentity(raw) {
  const d = { ...baseIdentity, ...raw };
  corporateLogo = d.logo || "";
  el("saAppearance").value = d.theme;
  el("saSize").value = d.size;
  el("saBlue").value = d.blue;
  el("saCyan").value = d.cyan;
  drawIdentity();
}
function initCorporate() {
  for (const [k, label] of Object.entries(pages)) {
    const b = document.createElement("button");
    b.dataset.saPage = k;
    b.textContent = label;
    b.onclick = () => selectPage(k);
    document.querySelector(".sa-nav").append(b);
  }
  selectPage("overview");
  el("saQuickAdd").onclick = () => selectPage("register");
  for (const id of ["saAppearance", "saSize", "saBlue", "saCyan"]) el(id).oninput = drawIdentity;
  el("saLogoFile").onchange = (e) =>
    compressUploadedImage(e.target.files[0], 420, (data) => {
      corporateLogo = data;
      drawIdentity();
    });
  el("saRemoveLogo").onclick = () => {
    corporateLogo = "";
    el("saLogoFile").value = "";
    drawIdentity();
  };
  el("saReset").onclick = () => fillIdentity(baseIdentity);
  el("saSaveIdentity").onclick = async () => {
    if (await CloudSync.write("identity", { data: identity() })) showToast("Identidad guardada");
  };
  if (currentView === "superadmin") fillIdentity();
}
function renderContracts(rows, edit, traffic) {
  const sorted = rows
    .slice()
    .sort((a, b) => (a.next_due_date || "9999").localeCompare(b.next_due_date || "9999"));
  for (const id of ["saUpcoming", "subscriptionList"]) {
    const list = el(id);
    list.replaceChildren();
    const contracts = id === "saUpcoming" ? sorted.filter((r) => r.next_due_date).slice(0, 6) : sorted;
    if (!contracts.length) list.textContent = "Sin vencimientos registrados";
    for (const r of contracts) {
      const row = document.createElement("div");
      row.className = "contract";
      for (const text of [
        r.name,
        r.currency + " " + Number(r.monthly_amount).toFixed(2) + " / mes",
        r.next_due_date || "Sin fecha",
        traffic(r).label,
      ]) {
        const cell = document.createElement("span");
        cell.textContent = text;
        row.append(cell);
      }
      if (id === "subscriptionList") {
        const b = document.createElement("button");
        b.className = "btn-adm-secondary";
        b.textContent = "Editar";
        b.onclick = () => edit(r);
        row.append(b);
      }
      list.append(row);
    }
  }
}
