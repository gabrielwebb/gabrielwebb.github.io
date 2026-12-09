/* Coffee Journal. Plain JavaScript, no libraries, no network.
   Everything you log is kept in IndexedDB, in this browser only. */
"use strict";

const METHODS = [
  ["pourover", "Pour-over"],
  ["espresso", "Espresso"],
  ["aeropress", "AeroPress"],
  ["frenchpress", "French press"],
  ["moka", "Moka pot"],
  ["coldbrew", "Cold brew"],
  ["other", "Other"],
];
const ROAST_LEVELS = ["Light", "Medium-light", "Medium", "Medium-dark", "Dark"];
const FLAVOURS = ["Chocolate", "Caramel", "Nutty", "Brown sugar", "Honey", "Berry", "Citrus",
  "Stone fruit", "Tropical", "Floral", "Tea-like", "Spice", "Earthy", "Juicy", "Bright", "Bitter", "Sour"];
const RECIPE_FIELDS = ["dose", "water", "grind", "temp", "tempUnit", "timeSec", "steepHours", "steepWhere", "dilution"];
const OUT_CHEERS = ["Logged. Enjoy it!", "One for the tally. Enjoy!", "Noted. Someone else did the dishes.", "Logged. Treat yourself.", "Counted. Hope it's a good one."];
const BACKUP_FORMAT = "coffee-journal-backup";
const NUDGE_DAYS = 7;

/* ---------------- IndexedDB ---------------- */
const STORES = ["brews", "coffees", "equipment", "outings", "meetups", "meta"];
const db = {
  handle: null,
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("coffee-journal", 3);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, s === "meta" ? undefined : { keyPath: "id" });
      };
      req.onsuccess = () => { this.handle = req.result; resolve(); };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("The journal is open in another tab that needs to close first."));
    });
  },
  run(stores, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = this.handle.transaction(stores, mode);
      let result;
      Promise.resolve(fn(tx)).then((r) => { result = r; });
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Couldn't save. The browser may be out of storage."));
    });
  },
  all(store) {
    return this.run([store], "readonly", (tx) => new Promise((res) => {
      const r = tx.objectStore(store).getAll(); r.onsuccess = () => res(r.result);
    }));
  },
  getMeta(key) {
    return this.run(["meta"], "readonly", (tx) => new Promise((res) => {
      const r = tx.objectStore("meta").get(key); r.onsuccess = () => res(r.result);
    }));
  },
  setMeta(key, value) { return this.run(["meta"], "readwrite", (tx) => { tx.objectStore("meta").put(value, key); }); },
  del(store, id) { return this.run([store], "readwrite", (tx) => { tx.objectStore(store).delete(id); }); },
  /* puts: { storeName: [records] } in one transaction */
  putMany(puts) {
    const stores = Object.keys(puts).filter((k) => puts[k].length);
    if (!stores.length) return Promise.resolve();
    return this.run(stores, "readwrite", (tx) => { stores.forEach((s) => puts[s].forEach((v) => tx.objectStore(s).put(v))); });
  },
  clearAll() { return this.run(STORES, "readwrite", (tx) => { STORES.forEach((s) => tx.objectStore(s).clear()); }); },
};

/* ---------------- State ---------------- */
const state = { brews: [], coffees: new Map(), equipment: new Map(), outings: [], meetups: new Map(), meta: {} };
const ui = { q: "", coffee: "", method: "", sort: "rank", favOnly: false };

async function load() {
  const [brews, coffees, equipment, outings, meetups, lastExportAt, lastChangeAt, installDismissed] = await Promise.all([
    db.all("brews"), db.all("coffees"), db.all("equipment"), db.all("outings"), db.all("meetups"),
    db.getMeta("lastExportAt"), db.getMeta("lastChangeAt"), db.getMeta("installDismissed"),
  ]);
  state.brews = brews.sort(byNewest);
  state.coffees = new Map(coffees.map((c) => [c.id, c]));
  state.equipment = new Map(equipment.map((e) => [e.id, e]));
  state.outings = outings.sort((a, b) => b.at - a.at);
  state.meetups = new Map(meetups.map((m) => [m.id, m]));
  state.meta = { lastExportAt: lastExportAt || 0, lastChangeAt: lastChangeAt || 0, installDismissed: !!installDismissed };
}
async function touched() {
  const now = Date.now();
  await db.setMeta("lastChangeAt", now);
  state.meta.lastChangeAt = now;
  askToPersist();
}
function byNewest(a, b) {
  return (b.date || "").localeCompare(a.date || "") || (b.createdAt || 0) - (a.createdAt || 0);
}

/* ---------------- Small helpers ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const view = () => document.getElementById("view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const enc = encodeURIComponent;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const pad = (n) => String(n).padStart(2, "0");
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoDay(new Date());
const plural = (n, word, many = word + "s") => `${n} ${n === 1 ? word : many}`;
const methodLabel = (type) => METHODS.find((m) => m[0] === type)?.[1] || "Other";

/* A "recipe key" says which way a coffee was brewed: a built-in method ("m:espresso")
   or a piece of the user's own equipment ("eq:<id>"). Each coffee keeps one saved recipe per key. */
const brewKey = (b) => (b.equipmentId && state.equipment.has(b.equipmentId) ? `eq:${b.equipmentId}` : `m:${b.method || "other"}`);
function keyType(key) {
  if (key?.startsWith("eq:")) return state.equipment.get(key.slice(3))?.type || "other";
  return key?.startsWith("m:") ? key.slice(2) : "other";
}
function keyName(key) {
  if (key?.startsWith("eq:")) { const e = state.equipment.get(key.slice(3)); return e ? e.name : "Removed equipment"; }
  return methodLabel(keyType(key));
}
function methodName(b) {
  const e = b.equipmentId && state.equipment.get(b.equipmentId);
  if (e) return e.name;
  return b.method === "other" ? (b.methodOther || "Other") : methodLabel(b.method);
}
const coffeeOf = (b) => state.coffees.get(b.coffeeId);
const coffeeName = (b) => coffeeOf(b)?.name || "Unknown coffee";

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
function fmtDate(s, long) {
  const d = parseDate(s);
  if (!d) return s || "";
  return d.toLocaleDateString(undefined, long
    ? { weekday: "long", day: "numeric", month: "long", year: "numeric" }
    : { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
function ratio(dose, water) {
  if (!dose || !water) return "";
  return "1:" + (water / dose).toFixed(1).replace(/\.0$/, "");
}
function fmtTime(sec) {
  if (sec == null || sec === "") return "";
  return `${Math.floor(sec / 60)}:${pad(Math.round(sec % 60))}`;
}
const fmtTemp = (r) => (r.temp != null ? `${r.temp}°${r.tempUnit === "F" ? "F" : "C"}` : "");
const fmtG = (n) => (n != null ? `${n} g` : "");
const fmtSteep = (r) => (r.steepHours != null ? `${r.steepHours} h${r.steepWhere ? (r.steepWhere === "fridge" ? " in the fridge" : " at room temp") : ""}` : "");
const fmtDilution = (r) => (r.dilution != null ? (r.dilution === 0 ? "Undiluted" : `1:${r.dilution} with water`) : "");
function stars(r, { none = "Not rated", label = "Rated" } = {}) {
  if (!r) return `<span class="score muted">${none}</span>`;
  const n = Math.round(r);
  let dots = "";
  for (let i = 1; i <= 5; i++) dots += `<span class="${i <= n ? "on" : "off"}" aria-hidden="true">●</span>`;
  return `<span class="score">${dots}<span class="sr">${label} ${n} out of 5</span></span>`;
}
function daysOffRoast(b) {
  const roast = parseDate(coffeeOf(b)?.roastDate), brewed = parseDate(b.date);
  if (!roast || !brewed) return "";
  const days = Math.round((brewed - roast) / 86400000);
  return days >= 0 ? `${plural(days, "day")} off roast` : "";
}
function avgRating(brews) {
  const rated = brews.filter((b) => b.rating);
  return rated.length ? rated.reduce((s, b) => s + b.rating, 0) / rated.length : null;
}
const brewsOf = (coffeeId) => state.brews.filter((b) => b.coffeeId === coffeeId);
const recipeSummary = (r) => [fmtG(r.dose) && `${r.dose} g in`, fmtG(r.water) && `${r.water} g out`, ratio(r.dose, r.water), r.grind, fmtTemp(r), fmtTime(r.timeSec), fmtSteep(r), r.dilution != null ? fmtDilution(r) : ""].filter(Boolean).join(" · ");
let toastTimer;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.remove("show"); t.textContent = ""; }, 3500);
}
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
function ratingField(name, value, legend) {
  return `<fieldset class="stars bare"><legend>${legend}</legend>
    ${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="${name}" value="${n}"${value === n ? " checked" : ""}><span>${n}<span class="sr"> out of 5</span></span></label>`).join("")}
    <label><input type="radio" name="${name}" value=""${!value ? " checked" : ""}><span>None</span></label></fieldset>`;
}
const fact = (label, value) => (value || value === 0 ? `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>` : "");

/* ---------------- Storage safety and install ---------------- */
let persistAsked = false;
async function askToPersist() {
  if (persistAsked || !navigator.storage?.persist) return;
  persistAsked = true;
  try { if (!(await navigator.storage.persisted())) await navigator.storage.persist(); } catch { /* not supported */ }
}
const isInstalled = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); installPrompt = e;
  if (["brews", "data"].includes(route().name) && db.handle) { render.focus = false; render(); }
});
window.addEventListener("appinstalled", () => { installPrompt = null; toast("Installed. Open it from your Home Screen."); });
/* iPhone and iPad have no install prompt, so explain Add to Home Screen instead.
   iPadOS reports itself as a Mac, so a touch screen gives it away. */
const UA = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
const isIOSSafari = isIOS && /Safari\//.test(UA) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|FBAN|FBAV|Instagram|Line\//.test(UA);
function iosInstallNote() {
  const how = isIOSSafari
    ? "Tap Share, then Add to Home Screen."
    : "Open this page in Safari, or use this browser's Share › Add to Home Screen.";
  return `<div class="note" role="note"><p><strong>Add Coffee Journal to your Home Screen?</strong> ${how} It opens like an app, works offline, and Safari won't clear your journal after a few weeks away.</p>
    <p>Already logged brews in Safari? Save a backup first, then restore it in the Home Screen app. They keep separate storage.</p>
    <div class="row"><button class="btn small quiet" type="button" data-action="dismiss-install">Not now</button></div></div>`;
}
function installNote() {
  if (isInstalled() || state.meta.installDismissed) return "";
  if (isIOS) return iosInstallNote();
  if (!installPrompt) return "";
  return `<div class="note" role="note"><p><strong>Install Coffee Journal?</strong> It opens like an app, works offline, and the browser is less likely to clear your journal.</p>
    <div class="row"><button class="btn small primary" type="button" data-action="install">Install</button><button class="btn small quiet" type="button" data-action="dismiss-install">Not now</button></div></div>`;
}
function needsBackup() {
  const count = state.brews.length + state.outings.length;
  if (!count) return false;
  const { lastExportAt, lastChangeAt } = state.meta;
  if (lastExportAt && lastChangeAt <= lastExportAt) return false;
  const since = lastExportAt || Math.min(...[...state.brews, ...state.outings].map((b) => b.createdAt || b.at || Date.now()));
  return state.brews.length >= 5 || Date.now() - since > NUDGE_DAYS * 86400000;
}
function backupNote() {
  if (!needsBackup()) return "";
  const when = state.meta.lastExportAt
    ? `Your last backup was ${new Date(state.meta.lastExportAt).toLocaleDateString()}.`
    : "You haven't saved a backup yet.";
  return `<div class="note" role="note"><p><strong>Save a backup now and then.</strong> ${when} Your journal lives only in this browser, so a backup file is the only copy if the browser clears it.</p>
    <div class="row"><button class="btn small primary" type="button" data-action="export-json">Save backup</button><a class="btn small quiet" href="#/data">More about backups</a></div></div>`;
}

/* ---------------- Router ---------------- */
const route = () => {
  const p = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  return { name: p[0] || "brews", p };
};
function render() {
  const { name, p } = route();
  const tab = { brews: "brews", new: "brews", brew: "brews", coffees: "coffees", coffee: "coffees", out: "out", together: "together", data: "data" }[name] || "brews";
  document.querySelectorAll(".tabs a").forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  if (name === "new") renderForm({ fromId: p[1] === "from" ? p[2] : null, recipe: p[1] === "recipe" ? { coffeeId: p[2], key: p[3] } : null, meetupId: p[1] === "meetup" ? p[2] : null });
  else if (name === "brew") p[2] === "edit" ? renderForm({ editId: p[1] }) : renderBrew(p[1]);
  else if (name === "coffees") renderCoffees();
  else if (name === "coffee") {
    if (p[1] === "new") renderCoffeeForm(null);
    else if (p[2] === "edit") renderCoffeeForm(p[1]);
    else if (p[2] === "recipe") renderRecipeForm(p[1], p[3]);
    else renderCoffee(p[1]);
  } else if (name === "out") renderOut();
  else if (name === "together") {
    if (p[1] === "new") renderMeetupForm(null);
    else if (p[2] === "edit") renderMeetupForm(p[1]);
    else if (p[1]) renderMeetup(p[1]);
    else renderTogether();
  }
  else if (name === "data") renderData();
  else renderBrews();
  const h1 = $("h1", view());
  if (h1) document.title = `${h1.textContent} · Coffee Journal`;
  if (render.focus) { (h1 || view()).setAttribute("tabindex", "-1"); (h1 || view()).focus(); window.scrollTo(0, 0); }
  render.focus = true;
}
function notFound(msg) {
  view().innerHTML = `<h1>Not found</h1><p>${esc(msg)}</p><p><a class="btn" href="#/brews">Back to brews</a></p>`;
}

/* ---------------- Method options (built-in + the user's equipment) ---------------- */
function methodOptions(selected, { forFilter = false } = {}) {
  const eq = [...state.equipment.values()].sort((a, b) => a.name.localeCompare(b.name));
  const opt = (v, label) => `<option value="${esc(v)}"${selected === v ? " selected" : ""}>${esc(label)}</option>`;
  return (eq.length ? `<optgroup label="Your equipment">${eq.map((e) => opt(`eq:${e.id}`, `${e.name} (${methodLabel(e.type)})`)).join("")}</optgroup>` : "") +
    `<optgroup label="Methods">${METHODS.map(([v, n]) => opt(`m:${v}`, forFilter ? `${n} (all)` : n)).join("")}</optgroup>` +
    (forFilter ? "" : `<option value="__neweq"${selected === "__neweq" ? " selected" : ""}>Name your own equipment…</option>`);
}

/* ---------------- Brews list ---------------- */
function renderBrews() {
  const coffeeOpts = [...state.coffees.values()].sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => `<option value="${esc(c.id)}"${ui.coffee === c.id ? " selected" : ""}>${esc(c.name)}</option>`).join("");
  view().innerHTML = `
    <div class="head"><div><h1>Brews</h1><p class="sub">Saved only in this browser, on this device. <a href="#/data">Backup &amp; privacy</a></p></div></div>
    ${todayNote()}${installNote()}${backupNote()}
    ${state.brews.length ? `
    <form class="filters" role="search" aria-label="Find brews" data-form="filters">
      <div class="field search"><label for="f-q">Search</label><input id="f-q" type="search" name="q" value="${esc(ui.q)}" placeholder="Coffee, roaster, notes…" autocomplete="off"></div>
      <div class="field"><label for="f-coffee">Coffee</label><select id="f-coffee" name="coffee"><option value="">All coffees</option>${coffeeOpts}</select></div>
      <div class="field"><label for="f-method">Method</label><select id="f-method" name="method"><option value="">All methods</option>${methodOptions(ui.method, { forFilter: true })}</select></div>
    </form>
    <p class="count" id="count" role="status"></p>
    <div id="results"></div>` : `
    <div class="empty"><p><strong>No brews yet.</strong></p><p>Log your first cup: the coffee, how you brewed it, and how it tasted.</p><a class="btn primary" href="#/new">Log a brew</a></div>`}`;
  if (state.brews.length) renderResults();
}
function matches(b) {
  if (ui.coffee && b.coffeeId !== ui.coffee) return false;
  if (ui.method.startsWith("eq:") && brewKey(b) !== ui.method) return false;
  if (ui.method.startsWith("m:") && b.method !== ui.method.slice(2)) return false;
  if (!ui.q.trim()) return true;
  const c = coffeeOf(b) || {};
  const hay = [c.name, c.roaster, c.origin, c.roastLevel, methodName(b), methodLabel(b.method), b.grind, b.notes, (b.flavours || []).join(" "), fmtDate(b.date)].join(" ").toLowerCase();
  return ui.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
function brewCard(b) {
  const c = coffeeOf(b);
  const bits = [methodName(b), ratio(b.dose, b.water), b.method === "coldbrew" ? fmtSteep(b) : fmtTime(b.timeSec)].filter(Boolean).join(" · ");
  return `<li class="card">
    <div>
      <h3><a href="#/brew/${enc(b.id)}">${esc(coffeeName(b))}</a></h3>
      <p class="meta">${esc(fmtDate(b.date))}${c?.roaster ? ` · ${esc(c.roaster)}` : ""}</p>
      <p class="meta">${esc(bits)}</p>
      ${(b.flavours || []).length ? `<div>${b.flavours.map((f) => `<span class="tag">${esc(f)}</span>`).join("")}</div>` : ""}
    </div>
    <div class="side">${stars(b.rating)}<a class="btn small" href="#/new/from/${enc(b.id)}" aria-label="Brew again: ${esc(coffeeName(b))}, ${esc(methodName(b))}, ${esc(fmtDate(b.date))}">Brew again</a></div>
  </li>`;
}
function renderResults() {
  const list = state.brews.filter(matches);
  const filtered = ui.q || ui.coffee || ui.method;
  $("#count").textContent = !list.length ? "No brews match."
    : filtered ? `${list.length} of ${plural(state.brews.length, "brew")}` : plural(list.length, "brew");
  $("#results").innerHTML = list.length
    ? `<ul class="list">${list.map(brewCard).join("")}</ul>`
    : `<div class="empty"><p>Nothing matches that search.</p><button class="btn" type="button" data-action="clear-filters">Clear search and filters</button></div>`;
}

/* ---------------- Brew detail ---------------- */
function renderBrew(id) {
  const b = state.brews.find((x) => x.id === id);
  if (!b) return notFound("That brew isn't in this journal.");
  const c = coffeeOf(b) || {};
  const cold = b.method === "coldbrew";
  const e = b.equipmentId && state.equipment.get(b.equipmentId);
  view().innerHTML = `
    <a class="back" href="#/brews">← All brews</a>
    <div class="head"><div><h1>${esc(coffeeName(b))}</h1><p class="sub">${esc(methodName(b))}${e ? ` (${esc(methodLabel(e.type))})` : ""} · ${esc(fmtDate(b.date, true))}</p></div>${stars(b.rating)}</div>
    <div class="row">
      <a class="btn primary" href="#/new/from/${enc(b.id)}">Brew again</a>
      <a class="btn" href="#/brew/${enc(b.id)}/edit">Edit</a>
      <button class="btn danger" type="button" data-action="delete-brew" data-id="${esc(b.id)}">Delete</button>
    </div>
    ${b.meetupId && state.meetups.has(b.meetupId) ? `<p class="plain-note">Shared over <a href="#/together/${enc(b.meetupId)}">${esc(meetupLabel(state.meetups.get(b.meetupId)))}</a></p>` : ""}
    <h2>Recipe</h2>
    <dl class="facts">
      ${fact("Dose", fmtG(b.dose))}${fact(cold ? "Water" : "Water", fmtG(b.water))}${fact("Ratio", ratio(b.dose, b.water))}${fact("Grind", b.grind)}
      ${cold ? fact("Steep", fmtSteep(b)) + fact("Dilution", fmtDilution(b)) : fact("Water temp", fmtTemp(b)) + fact("Brew time", fmtTime(b.timeSec))}
    </dl>
    <h2>Coffee</h2>
    <dl class="facts">
      ${fact("Coffee", c.name)}${fact("Roaster", c.roaster)}${fact("Origin", c.origin)}${fact("Roast", c.roastLevel)}
      ${fact("Roasted", c.roastDate ? fmtDate(c.roastDate) : "")}${fact("Age", daysOffRoast(b))}
    </dl>
    ${c.id ? `<p><a href="#/coffee/${enc(c.id)}">This coffee's page: saved recipes and all its brews</a></p>` : ""}
    <h2>Tasting</h2>
    ${(b.flavours || []).length ? `<p>${b.flavours.map((f) => `<span class="tag">${esc(f)}</span>`).join("")}</p>` : ""}
    ${b.notes ? `<div class="notes">${esc(b.notes)}</div>` : `<p class="muted">No tasting notes.</p>`}`;
}

/* ---------------- Brew form (new, edit, brew again, from a saved recipe) ---------------- */
function renderForm({ editId, fromId, recipe, meetupId }) {
  const editing = editId ? state.brews.find((x) => x.id === editId) : null;
  if (editId && !editing) return notFound("That brew isn't in this journal.");
  const source = fromId ? state.brews.find((x) => x.id === fromId) : null;
  const last = state.brews[0];
  const coffees = [...state.coffees.values()].sort((a, c) => a.name.localeCompare(c.name));

  // Which coffee and which method/equipment, then the recipe values to start from.
  let coffeeId, key, values = {}, intro;
  if (editing) {
    coffeeId = editing.coffeeId; key = brewKey(editing); values = editing;
  } else if (source || recipe) {
    coffeeId = source ? source.coffeeId : recipe.coffeeId;
    key = source ? brewKey(source) : recipe.key;
    const saved = state.coffees.get(coffeeId)?.recipes?.[key];
    values = saved || source || {};
    intro = saved ? `Starting from your saved ${keyName(key)} recipe for ${state.coffees.get(coffeeId)?.name}. Change anything, then save.`
      : source ? `Recipe copied from your ${methodName(source)} of ${fmtDate(source.date)}. Change anything, then save.`
      : `A new ${keyName(key)} brew of ${state.coffees.get(coffeeId)?.name || "this coffee"}.`;
  } else {
    coffeeId = last?.coffeeId; key = last ? brewKey(last) : "m:pourover";
    const saved = state.coffees.get(coffeeId)?.recipes?.[key];
    if (saved) { values = saved; intro = `Filled in from your saved ${keyName(key)} recipe. Change anything, then save.`; }
  }
  if (!state.coffees.has(coffeeId)) coffeeId = coffees[0]?.id || "__new";
  if (key.startsWith("eq:") && !state.equipment.has(key.slice(3))) key = "m:other";
  const v = { tempUnit: last?.tempUnit || "C", ...values };
  const title = editing ? "Edit brew" : source ? "Brew again" : "Log a brew";
  const flavours = [...new Set([...FLAVOURS, ...(editing?.flavours || [])])];
  const picked = new Set(editing?.flavours || []);
  const min = v.timeSec != null ? Math.floor(v.timeSec / 60) : "";
  const sec = v.timeSec != null ? Math.round(v.timeSec % 60) : "";
  const val = (x) => (x == null ? "" : esc(x));
  const meetup = meetupId ? state.meetups.get(meetupId) : null;
  const sharedId = editing ? editing.meetupId || "" : meetup ? meetup.id : "";
  const back = editing ? `#/brew/${enc(editing.id)}` : recipe ? `#/coffee/${enc(recipe.coffeeId)}` : meetup ? `#/together/${enc(meetup.id)}` : "#/brews";
  if (meetup && !intro) intro = `What you drank over ${meetupLabel(meetup)}.`;

  view().innerHTML = `
    <a class="back" href="${back}">← ${editing ? "Back to this brew" : recipe ? "Back to this coffee" : meetup ? "Back to Coffee &amp; Chill" : "All brews"}</a>
    <h1>${title}</h1>
    <p class="sub" id="form-intro">${esc(intro || "Only the date, coffee and method are needed. Everything else is up to you.")}</p>
    <form data-form="brew" novalidate>
      <fieldset>
        <legend>Coffee</legend>
        <div class="grid">
          <div class="field"><label for="b-date">Date</label><input id="b-date" name="date" type="date" required value="${val(editing?.date || (meetup ? isoDay(lastOccurrence(meetup) || new Date()) : today()))}"></div>
          <div class="field" ${coffees.length ? "" : "hidden"}><label for="b-coffee">Coffee</label>
            <select id="b-coffee" name="coffeeId">${coffees.map((c) => `<option value="${esc(c.id)}"${c.id === coffeeId ? " selected" : ""}>${esc(c.name)}${c.roaster ? ` (${esc(c.roaster)})` : ""}</option>`).join("")}<option value="__new"${coffeeId === "__new" ? " selected" : ""}>Add a new coffee…</option></select>
          </div>
        </div>
        <div id="new-coffee" ${coffeeId === "__new" ? "" : "hidden"}>
          <p class="muted">${coffees.length ? "A new bag. Add the rest of its details on its page later." : "Your first bag. Add the rest of its details on its page later."}</p>
          <div class="grid">
            <div class="field"><label for="c-name">Coffee name</label><input id="c-name" name="cName" autocomplete="off" placeholder="e.g. Finca La Esperanza"></div>
            <div class="field"><label for="c-roaster">Roaster</label><input id="c-roaster" name="cRoaster" autocomplete="off"></div>
            <div class="field"><label for="c-origin">Origin</label><input id="c-origin" name="cOrigin" autocomplete="off" placeholder="e.g. Huila, Colombia"></div>
            <div class="field"><label for="c-roast">Roast date</label><input id="c-roast" name="cRoastDate" type="date"></div>
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend>Recipe</legend>
        <div class="grid">
          <div class="field"><label for="b-method">Method or equipment</label><select id="b-method" name="key">${methodOptions(key)}</select></div>
          <div class="field" id="other-wrap" ${key === "m:other" ? "" : "hidden"}><label for="b-other">Which method?</label><input id="b-other" name="methodOther" value="${val(editing?.methodOther || source?.methodOther)}" autocomplete="off" placeholder="e.g. Siphon"></div>
        </div>
        <div id="new-eq" class="grid" hidden>
          <div class="field"><label for="q-name">Name it</label><input id="q-name" name="eqName" autocomplete="off" placeholder="e.g. My machine"></div>
          <div class="field"><label for="q-type">What kind is it?</label><select id="q-type" name="eqType">${METHODS.map(([m, n]) => `<option value="${m}">${n}</option>`).join("")}</select></div>
        </div>
        <p class="recipe-bar" id="recipe-bar" hidden><button class="btn small" type="button" data-action="use-recipe">Use saved recipe</button> <span class="muted" id="recipe-bar-text"></span></p>
        <div class="grid">
          <div class="field"><label for="b-dose">Dose (g)</label><input id="b-dose" name="dose" type="number" inputmode="decimal" min="0" step="any" value="${val(v.dose)}" aria-describedby="h-dose" data-recipe><span class="hint after" id="h-dose">Ground coffee</span></div>
          <div class="field"><label for="b-water">Water (g)</label><input id="b-water" name="water" type="number" inputmode="decimal" min="0" step="any" value="${val(v.water)}" aria-describedby="h-water" data-recipe><span class="hint after" id="h-water">For espresso, the drink's weight</span></div>
          <div class="field"><span class="label-like" id="ratio-label">Ratio</span><output id="b-ratio" class="ratio" for="b-dose b-water" aria-labelledby="ratio-label" aria-live="polite">${ratio(v.dose, v.water) || "—"}</output></div>
          <div class="field"><label for="b-grind">Grind</label><input id="b-grind" name="grind" value="${val(v.grind)}" autocomplete="off" placeholder="e.g. 18 clicks, medium-fine" data-recipe></div>
          <div class="field" data-hot><label for="b-temp">Water temperature</label>
            <div class="inline"><input id="b-temp" name="temp" type="number" inputmode="decimal" step="any" value="${val(v.temp)}" data-recipe>
            <select name="tempUnit" aria-label="Temperature unit" data-recipe><option value="C"${v.tempUnit !== "F" ? " selected" : ""}>°C</option><option value="F"${v.tempUnit === "F" ? " selected" : ""}>°F</option></select></div>
          </div>
          <fieldset class="field bare" data-hot>
            <legend>Brew time</legend>
            <div class="inline">
              <div><label class="hint" for="b-min">Minutes</label><input id="b-min" name="min" type="number" inputmode="numeric" min="0" step="1" value="${min}" data-recipe></div>
              <div><label class="hint" for="b-sec">Seconds</label><input id="b-sec" name="sec" type="number" inputmode="numeric" min="0" max="59" step="1" value="${sec}" data-recipe></div>
            </div>
          </fieldset>
          <div class="field" data-cold><label for="b-steep">Steep time (hours)</label><input id="b-steep" name="steepHours" type="number" inputmode="decimal" min="0" step="any" value="${val(v.steepHours)}" data-recipe></div>
          <div class="field" data-cold><label for="b-where">Steeped</label><select id="b-where" name="steepWhere" data-recipe><option value="">—</option><option value="fridge"${v.steepWhere === "fridge" ? " selected" : ""}>In the fridge</option><option value="room"${v.steepWhere === "room" ? " selected" : ""}>At room temperature</option></select></div>
          <div class="field" data-cold><label for="b-dil">Dilution: water per part concentrate</label><input id="b-dil" name="dilution" type="number" inputmode="decimal" min="0" step="any" value="${val(v.dilution)}" aria-describedby="h-dil" data-recipe><span class="hint after" id="h-dil">1 means 1:1. 0 means you drink it straight.</span></div>
        </div>
        <label class="check"><input type="checkbox" name="saveRecipe" id="b-save"> <span id="save-label">Save as my recipe</span></label>
      </fieldset>

      <fieldset>
        <legend>Tasting</legend>
        ${ratingField("rating", editing?.rating || null, "Rating")}
        <p id="chips-label" class="label-like chips-label">Flavours <span class="hint">Tap to add or remove</span></p>
        <ul class="chips" aria-labelledby="chips-label">${flavours.map((f) => `<li><button type="button" class="chip" aria-pressed="${picked.has(f)}" data-flavour="${esc(f)}">${esc(f)}</button></li>`).join("")}</ul>
        ${state.meetups.size ? `<div class="field"><label for="b-meetup">Shared over</label><select id="b-meetup" name="meetupId"><option value="">Just me</option>${[...state.meetups.values()].sort((a, c) => meetupLabel(a).localeCompare(meetupLabel(c))).map((m) => `<option value="${esc(m.id)}"${m.id === sharedId ? " selected" : ""}>${esc(meetupLabel(m))}</option>`).join("")}</select></div>` : ""}
        <div class="field"><label for="b-notes">Tasting notes</label><textarea id="b-notes" name="notes" placeholder="What did you notice? What would you change next time?">${esc(editing?.notes || "")}</textarea></div>
      </fieldset>

      <div id="form-error" class="note" role="alert" hidden></div>
      <div class="actions-bar">
        <button class="btn primary" type="submit">${editing ? "Save changes" : "Save brew"}</button>
        <a class="btn quiet" href="${back}">Cancel</a>
      </div>
    </form>`;
  const form = $("form[data-form=brew]");
  form.dataset.editId = editing?.id || "";
  form.dataset.autofilled = !editing && Object.keys(values).length ? "1" : "0";
  syncForm(form, { initial: true });
}

/* Keep the form in step with the chosen coffee and method: cold-brew fields, the "save recipe" box,
   and the saved recipe for that pair. */
function formKey(form) {
  const k = form.key.value;
  return k === "__neweq" ? `new:${form.eqType.value}` : k;
}
function syncForm(form, { initial = false, changed = false } = {}) {
  const k = formKey(form);
  const type = k.startsWith("new:") ? k.slice(4) : keyType(k);
  form.querySelectorAll("[data-cold]").forEach((el) => { el.hidden = type !== "coldbrew"; });
  form.querySelectorAll("[data-hot]").forEach((el) => { el.hidden = type === "coldbrew"; });
  $("#other-wrap").hidden = k !== "m:other";
  $("#new-eq").hidden = form.key.value !== "__neweq";
  const coffeeId = form.coffeeId.value;
  const coffee = state.coffees.get(coffeeId);
  const saved = coffee?.recipes?.[k];
  const where = k.startsWith("new:") ? (form.eqName.value.trim() || "this equipment") : keyName(k);
  const what = coffee ? coffee.name : "this coffee";
  $("#save-label").textContent = saved ? `Update my saved recipe for ${what} with ${where}` : `Save as my recipe for ${what} with ${where}`;
  if (initial || changed) $("#b-save").checked = !saved && !form.dataset.editId;
  const bar = $("#recipe-bar");
  bar.hidden = !saved;
  if (saved) $("#recipe-bar-text").textContent = recipeSummary(saved);
  // Starting a new brew: switching coffee or method fills in its saved recipe, unless you've already typed one.
  if (changed && !form.dataset.editId && form.dataset.recipeDirty !== "1") {
    if (saved) {
      fillRecipe(form, saved);
      $("#form-intro").textContent = `Filled in from your saved ${where} recipe for ${coffee.name}.`;
    } else if (form.dataset.autofilled === "1") {
      // The amounts on screen came from another recipe, so they don't apply here.
      fillRecipe(form, { tempUnit: form.tempUnit.value });
      form.dataset.autofilled = "0";
      $("#form-intro").textContent = `No saved recipe for ${what} with ${where} yet. Fill it in, and it can be saved as your recipe.`;
    }
  }
}
function fillRecipe(form, r) {
  for (const f of ["dose", "water", "grind", "temp", "steepHours", "dilution"]) form[f].value = r[f] ?? "";
  form.tempUnit.value = r.tempUnit === "F" ? "F" : "C";
  form.steepWhere.value = r.steepWhere || "";
  form.min.value = r.timeSec != null ? Math.floor(r.timeSec / 60) : "";
  form.sec.value = r.timeSec != null ? Math.round(r.timeSec % 60) : "";
  $("#b-ratio").textContent = ratio(r.dose, r.water) || "—";
  form.dataset.recipeDirty = "0";
  form.dataset.autofilled = "1";
}

function readRecipe(f) {
  const s = (k) => String(f.get(k) || "").trim();
  const min = num(f.get("min")), sec = num(f.get("sec"));
  return {
    dose: num(f.get("dose")), water: num(f.get("water")), grind: s("grind"),
    temp: num(f.get("temp")), tempUnit: s("tempUnit") === "F" ? "F" : "C",
    timeSec: min == null && sec == null ? null : Math.max(0, (min || 0) * 60 + (sec || 0)),
    steepHours: num(f.get("steepHours")), steepWhere: ["fridge", "room"].includes(s("steepWhere")) ? s("steepWhere") : "",
    dilution: num(f.get("dilution")),
  };
}
async function saveBrew(form) {
  const f = new FormData(form);
  const s = (k) => String(f.get(k) || "").trim();
  const d = {
    date: s("date"), coffeeId: s("coffeeId") || "__new", key: s("key"),
    newCoffee: { name: s("cName"), roaster: s("cRoaster"), origin: s("cOrigin"), roastDate: s("cRoastDate") },
    eqName: s("eqName"), eqType: s("eqType"), methodOther: s("methodOther"),
    rating: num(f.get("rating")) || null, notes: String(f.get("notes") || "").trim(), meetupId: state.meetups.has(s("meetupId")) ? s("meetupId") : "",
    flavours: [...form.querySelectorAll(".chip[aria-pressed=true]")].map((c) => c.dataset.flavour),
    saveRecipe: form.saveRecipe.checked, recipe: readRecipe(f),
  };
  const errors = [];
  if (!parseDate(d.date)) errors.push(["b-date", "Add the date you brewed it."]);
  if (d.coffeeId === "__new" && !d.newCoffee.name) errors.push(["c-name", "Name the coffee."]);
  if (d.key === "__neweq" && !d.eqName) errors.push(["q-name", "Name your equipment."]);
  if (d.key === "m:other" && !d.methodOther) errors.push(["b-other", "Say which method you used."]);
  for (const [id, x] of [["b-dose", d.recipe.dose], ["b-water", d.recipe.water]]) if (x != null && x <= 0) errors.push([id, "Weights need to be more than 0."]);
  form.querySelectorAll("[aria-invalid]").forEach((el) => { el.removeAttribute("aria-invalid"); if (el.dataset.describedby) el.setAttribute("aria-describedby", el.dataset.describedby); else el.removeAttribute("aria-describedby"); });
  const box = $("#form-error");
  if (errors.length) {
    box.innerHTML = `<p><strong>Please fix ${errors.length === 1 ? "this" : "these"}:</strong></p><ul>${errors.map(([id, m]) => `<li><a href="#${id}" data-focus="${id}">${esc(m)}</a></li>`).join("")}</ul>`;
    box.hidden = false;
    errors.forEach(([id]) => { const el = document.getElementById(id); el.setAttribute("aria-invalid", "true"); el.dataset.describedby ??= el.getAttribute("aria-describedby") || ""; el.setAttribute("aria-describedby", `form-error ${el.dataset.describedby}`.trim()); });
    document.getElementById(errors[0][0]).focus();
    return;
  }
  box.hidden = true;
  const now = Date.now();
  const puts = { coffees: [], brews: [], equipment: [] };
  let coffee = d.coffeeId === "__new" ? { id: uid(), ...d.newCoffee, recipes: {}, createdAt: now, updatedAt: now } : { ...state.coffees.get(d.coffeeId) };
  let equipmentId = "", method;
  if (d.key === "__neweq") {
    const eq = { id: uid(), name: d.eqName, type: METHODS.some((m) => m[0] === d.eqType) ? d.eqType : "other", createdAt: now };
    puts.equipment.push(eq); equipmentId = eq.id; method = eq.type;
  } else if (d.key.startsWith("eq:")) { equipmentId = d.key.slice(3); method = keyType(d.key); }
  else method = d.key.slice(2);
  const cold = method === "coldbrew";
  const r = { ...d.recipe };
  if (cold) { r.temp = null; r.timeSec = null; } else { r.steepHours = null; r.steepWhere = ""; r.dilution = null; }
  const editId = form.dataset.editId;
  const prev = editId ? state.brews.find((x) => x.id === editId) : null;
  const brew = {
    id: prev?.id || uid(), date: d.date, coffeeId: coffee.id, method, equipmentId, methodOther: method === "other" && !equipmentId ? d.methodOther : "",
    ...r, rating: d.rating, flavours: d.flavours, notes: d.notes, meetupId: d.meetupId, createdAt: prev?.createdAt || now, updatedAt: now,
  };
  const key = equipmentId ? `eq:${equipmentId}` : `m:${method}`;
  if (d.saveRecipe) {
    coffee.recipes = { ...(coffee.recipes || {}), [key]: { ...r, notes: coffee.recipes?.[key]?.notes || "", updatedAt: now } };
    coffee.updatedAt = now;
  }
  if (d.coffeeId === "__new" || d.saveRecipe) puts.coffees.push(coffee);
  puts.brews.push(brew);
  try { await db.putMany(puts); } catch (e) { box.innerHTML = `<p><strong>Couldn't save.</strong> ${esc(e.message || e)}</p>`; box.hidden = false; return; }
  puts.equipment.forEach((e) => state.equipment.set(e.id, e));
  puts.coffees.forEach((c) => state.coffees.set(c.id, c));
  state.brews = [...state.brews.filter((x) => x.id !== brew.id), brew].sort(byNewest);
  await touched();
  toast(prev ? "Changes saved" : d.saveRecipe ? "Brew and recipe saved" : "Brew saved");
  go(`#/brew/${enc(brew.id)}`);
}

/* ---------------- Coffees: the bean catalog ---------------- */
function coffeeRows() {
  return [...state.coffees.values()].map((c) => {
    const brews = brewsOf(c.id);
    return { c, brews, avg: avgRating(brews), last: brews[0]?.date || "" };
  });
}
const SORTS = {
  rank: ["My ranking", (a, b) => (b.c.favourite ? 1 : 0) - (a.c.favourite ? 1 : 0) || (b.c.myRating || 0) - (a.c.myRating || 0) || (b.avg || 0) - (a.avg || 0) || a.c.name.localeCompare(b.c.name)],
  avg: ["Average of brews", (a, b) => (b.avg || 0) - (a.avg || 0) || b.brews.length - a.brews.length || a.c.name.localeCompare(b.c.name)],
  recent: ["Last brewed", (a, b) => b.last.localeCompare(a.last) || (b.c.createdAt || 0) - (a.c.createdAt || 0)],
  name: ["Name", (a, b) => a.c.name.localeCompare(b.c.name)],
};
function renderCoffees() {
  const rows = coffeeRows().filter((r) => !ui.favOnly || r.c.favourite).sort(SORTS[ui.sort]?.[1] || SORTS.rank[1]);
  const total = state.coffees.size;
  view().innerHTML = `
    <div class="head"><div><h1>Coffees</h1><p class="sub">Your beans: what you thought of each, and how you like to brew it.</p></div><a class="btn" href="#/coffee/new">Add coffee</a></div>
    ${total ? `
    <form class="filters two" data-form="coffee-filters" aria-label="Sort coffees">
      <div class="field"><label for="s-sort">Sort by</label><select id="s-sort" name="sort">${Object.entries(SORTS).map(([k, [n]]) => `<option value="${k}"${ui.sort === k ? " selected" : ""}>${n}</option>`).join("")}</select></div>
      <div class="field check-field"><label class="check"><input type="checkbox" name="favOnly"${ui.favOnly ? " checked" : ""}> Favourites only</label></div>
    </form>
    <p class="count" role="status">${ui.favOnly ? `${plural(rows.length, "favourite")} of ${plural(total, "coffee")}` : plural(total, "coffee")}</p>
    ${rows.length ? `<ol class="list ranked">${rows.map((r, i) => coffeeCard(r, ui.sort === "rank" ? i + 1 : null)).join("")}</ol>`
      : `<div class="empty"><p>No favourites yet. Open a coffee and tap <strong>Favourite</strong>.</p></div>`}`
    : `<div class="empty"><p><strong>No coffees yet.</strong></p><p>Add a bag you're drinking, or log a brew and add it there.</p><div class="row center"><a class="btn primary" href="#/coffee/new">Add coffee</a><a class="btn" href="#/new">Log a brew</a></div></div>`}
    ${equipmentSection()}`;
}
function coffeeCard({ c, brews, avg }, rank) {
  return `<li class="card coffee"><div>
      <h3>${rank ? `<span class="rank" aria-hidden="true">${rank}</span>` : ""}<a href="#/coffee/${enc(c.id)}">${rank ? `<span class="sr">Number ${rank}: </span>` : ""}${esc(c.name)}</a>${c.favourite ? ` <span class="fav">Favourite</span>` : ""}</h3>
      <p class="meta">${esc([c.roaster, c.origin, c.roastLevel].filter(Boolean).join(" · ") || "No details yet")}</p>
      <p class="meta">${brews.length ? `${plural(brews.length, "brew")}${avg ? ` · brews average ${avg.toFixed(1)}` : ""}` : "Not brewed yet"}${Object.keys(c.recipes || {}).length ? ` · ${plural(Object.keys(c.recipes).length, "saved recipe")}` : ""}</p>
    </div><div class="side"><span class="side-label">My rating</span>${stars(c.myRating, { none: "Not rated", label: "My rating" })}</div></li>`;
}
function equipmentSection() {
  const eq = [...state.equipment.values()].sort((a, b) => a.name.localeCompare(b.name));
  return `<h2>Your equipment</h2>
    ${eq.length ? `<ul class="list">${eq.map((e) => {
      const used = state.brews.some((b) => b.equipmentId === e.id);
      return `<li class="panel eq-row"><form data-form="equipment" data-id="${esc(e.id)}" class="inline-form">
        <div class="field"><label for="eq-${esc(e.id)}">Name</label><input id="eq-${esc(e.id)}" name="name" value="${esc(e.name)}" autocomplete="off"></div>
        <div class="field"><label for="eqt-${esc(e.id)}">Kind</label><select id="eqt-${esc(e.id)}" name="type">${METHODS.map(([m, n]) => `<option value="${m}"${e.type === m ? " selected" : ""}>${n}</option>`).join("")}</select></div>
        <div class="row"><button class="btn small" type="submit">Save</button>${used ? "" : `<button class="btn small danger" type="button" data-action="delete-equipment" data-id="${esc(e.id)}">Remove</button>`}</div>
      </form></li>`;
    }).join("")}</ul>` : `<p class="muted">Name your own gear, like "My machine" or "Travel AeroPress", from the method list when you log a brew. Each coffee can keep a saved recipe for each one.</p>`}`;
}

function renderCoffee(id) {
  const c = state.coffees.get(id);
  if (!c) return notFound("That coffee isn't in this journal.");
  const brews = brewsOf(id), avg = avgRating(brews);
  const recipes = Object.entries(c.recipes || {}).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
  const usedKeys = new Set(recipes.map(([k]) => k));
  const newKeys = [...[...state.equipment.values()].map((e) => `eq:${e.id}`), ...METHODS.map(([m]) => `m:${m}`)].filter((k) => !usedKeys.has(k));
  view().innerHTML = `
    <a class="back" href="#/coffees">← All coffees</a>
    <div class="head"><div><h1>${esc(c.name)}</h1><p class="sub">${esc([c.roaster, c.origin, c.roastLevel].filter(Boolean).join(" · "))}</p></div>
      <button class="btn fav-toggle" type="button" data-action="toggle-fav" data-id="${esc(c.id)}" aria-pressed="${!!c.favourite}">${c.favourite ? "★ Favourite" : "☆ Favourite"}</button></div>
    <div class="row">
      <a class="btn primary" href="${recipes[0] ? `#/new/recipe/${enc(c.id)}/${enc(recipes[0][0])}` : brews[0] ? `#/new/from/${enc(brews[0].id)}` : "#/new"}">Brew it</a>
      <a class="btn" href="#/coffee/${enc(c.id)}/edit">Edit coffee</a>
    </div>
    <h2>My take</h2>
    <dl class="facts">
      <div><dt>My rating</dt><dd>${c.myRating ? `${c.myRating} of 5` : "Not rated"}</dd></div>
      <div><dt>Brews average</dt><dd>${avg ? `${avg.toFixed(1)} of 5` : "No rated brews"}</dd></div>
      <div><dt>Brews</dt><dd>${brews.length}</dd></div>
    </dl>
    ${c.notes ? `<div class="notes">${esc(c.notes)}</div>` : ""}
    <h2>Bag</h2>
    <dl class="facts">
      ${fact("Roaster", c.roaster)}${fact("Origin", c.origin)}${fact("Roast", c.roastLevel)}${fact("Roasted", c.roastDate ? fmtDate(c.roastDate) : "")}
      ${fact("Bag size", c.size != null ? `${c.size} g` : "")}${fact("Price", c.price)}
    </dl>
    ${c.roaster || c.origin || c.roastDate || c.price ? "" : `<p class="muted">Add the roaster, origin, roast and price with <a href="#/coffee/${enc(c.id)}/edit">Edit coffee</a>.</p>`}
    <h2>Saved recipes</h2>
    ${recipes.length ? `<ul class="list">${recipes.map(([k, r]) => `<li class="card recipe"><div>
        <h3>${esc(keyName(k))}${k.startsWith("eq:") ? ` <span class="muted small">${esc(methodLabel(keyType(k)))}</span>` : ""}</h3>
        <p class="meta">${esc(recipeSummary(r) || "No amounts yet")}</p>
        ${r.notes ? `<p class="meta recipe-notes">${esc(r.notes)}</p>` : ""}
      </div><div class="side"><a class="btn small primary" href="#/new/recipe/${enc(c.id)}/${enc(k)}" aria-label="Brew with ${esc(keyName(k))} recipe">Brew this</a><a class="btn small" href="#/coffee/${enc(c.id)}/recipe/${enc(k)}" aria-label="Edit ${esc(keyName(k))} recipe">Edit</a></div></li>`).join("")}</ul>`
      : `<p class="muted">No saved recipes yet. When you log a brew, tick "Save as my recipe", or add one here.</p>`}
    ${newKeys.length ? `<form class="row add-recipe" data-form="add-recipe" data-id="${esc(c.id)}"><div class="field"><label for="ar-key">Add a recipe for</label><select id="ar-key" name="key">${newKeys.map((k) => `<option value="${esc(k)}">${esc(keyName(k))}</option>`).join("")}</select></div><button class="btn" type="submit">Add recipe</button></form>` : ""}
    <h2>Brews</h2>
    ${brews.length ? `<ul class="list">${brews.map(brewCard).join("")}</ul>` : `<p class="muted">No brews of this coffee yet.</p>`}`;
}

function renderCoffeeForm(id) {
  const c = id ? state.coffees.get(id) : { name: "", recipes: {} };
  if (!c) return notFound("That coffee isn't in this journal.");
  const count = id ? brewsOf(id).length : 0;
  const back = id ? `#/coffee/${enc(id)}` : "#/coffees";
  view().innerHTML = `
    <a class="back" href="${back}">← ${id ? "Back to this coffee" : "All coffees"}</a>
    <h1>${id ? "Edit coffee" : "Add coffee"}</h1>
    <form data-form="coffee" data-id="${esc(id || "")}" novalidate>
      <fieldset><legend>Bag</legend><div class="grid">
        <div class="field"><label for="e-name">Coffee name</label><input id="e-name" name="name" required value="${esc(c.name)}" autocomplete="off"></div>
        <div class="field"><label for="e-roaster">Roaster</label><input id="e-roaster" name="roaster" value="${esc(c.roaster)}" autocomplete="off"></div>
        <div class="field"><label for="e-origin">Origin</label><input id="e-origin" name="origin" value="${esc(c.origin)}" autocomplete="off" placeholder="e.g. Guji, Ethiopia"></div>
        <div class="field"><label for="e-level">Roast level</label><select id="e-level" name="roastLevel"><option value="">—</option>${ROAST_LEVELS.map((l) => `<option${c.roastLevel === l ? " selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label for="e-roast">Roast date</label><input id="e-roast" name="roastDate" type="date" value="${esc(c.roastDate)}"></div>
        <div class="field"><label for="e-size">Bag size (g)</label><input id="e-size" name="size" type="number" inputmode="decimal" min="0" step="any" value="${esc(c.size ?? "")}"></div>
        <div class="field"><label for="e-price">Price</label><input id="e-price" name="price" value="${esc(c.price)}" autocomplete="off" placeholder="e.g. 14.50"></div>
      </div></fieldset>
      <fieldset><legend>My take</legend>
        ${ratingField("myRating", c.myRating || null, "My rating for this coffee")}
        <label class="check spaced"><input type="checkbox" name="favourite"${c.favourite ? " checked" : ""}> Favourite</label>
        <div class="field"><label for="e-notes">Notes on this coffee</label><textarea id="e-notes" name="notes" placeholder="What it tastes like at its best, whether you'd buy it again…">${esc(c.notes)}</textarea></div>
      </fieldset>
      <div id="form-error" class="note" role="alert" hidden></div>
      <div class="actions-bar">
        <button class="btn primary" type="submit">${id ? "Save changes" : "Add coffee"}</button>
        <a class="btn quiet" href="${back}">Cancel</a>
      </div>
    </form>
    ${id ? `<h2>Remove</h2>${count ? `<p class="muted">This coffee has ${plural(count, "brew")}. Delete ${count === 1 ? "it" : "them"} first to remove the coffee.</p>`
      : `<button class="btn danger" type="button" data-action="delete-coffee" data-id="${esc(id)}">Delete this coffee</button>`}` : ""}`;
}
async function saveCoffee(form) {
  const f = new FormData(form), s = (k) => String(f.get(k) || "").trim();
  const name = s("name");
  if (!name) {
    const box = $("#form-error"); box.innerHTML = `<p><a href="#e-name" data-focus="e-name">Name the coffee.</a></p>`; box.hidden = false;
    $("#e-name").setAttribute("aria-invalid", "true"); $("#e-name").focus(); return;
  }
  const now = Date.now();
  const prev = form.dataset.id ? state.coffees.get(form.dataset.id) : null;
  const c = {
    ...(prev || { id: uid(), recipes: {}, createdAt: now }), name, roaster: s("roaster"), origin: s("origin"),
    roastLevel: ROAST_LEVELS.includes(s("roastLevel")) ? s("roastLevel") : "", roastDate: s("roastDate"),
    size: num(f.get("size")), price: s("price"), myRating: num(f.get("myRating")) || null, favourite: f.get("favourite") === "on",
    notes: String(f.get("notes") || "").trim(), updatedAt: now,
  };
  await db.putMany({ coffees: [c] });
  state.coffees.set(c.id, c);
  await touched();
  toast(prev ? "Coffee saved" : "Coffee added");
  go(`#/coffee/${enc(c.id)}`);
}

function renderRecipeForm(coffeeId, key) {
  const c = state.coffees.get(coffeeId);
  if (!c || !(key.startsWith("m:") || state.equipment.has(key.slice(3)))) return notFound("That recipe isn't in this journal.");
  const r = c.recipes?.[key] || {};
  const cold = keyType(key) === "coldbrew";
  const val = (x) => (x == null ? "" : esc(x));
  const back = `#/coffee/${enc(coffeeId)}`;
  view().innerHTML = `
    <a class="back" href="${back}">← Back to ${esc(c.name)}</a>
    <h1>${esc(keyName(key))} recipe</h1>
    <p class="sub">Your go-to way to brew ${esc(c.name)} with ${esc(keyName(key))}. "Brew this" starts from it.</p>
    <form data-form="recipe" data-id="${esc(coffeeId)}" data-key="${esc(key)}" novalidate>
      <fieldset><legend>Recipe</legend><div class="grid">
        <div class="field"><label for="r-dose">Dose (g)</label><input id="r-dose" name="dose" type="number" inputmode="decimal" min="0" step="any" value="${val(r.dose)}"></div>
        <div class="field"><label for="r-water">Water (g)</label><input id="r-water" name="water" type="number" inputmode="decimal" min="0" step="any" value="${val(r.water)}"></div>
        <div class="field"><span class="label-like" id="r-ratio-label">Ratio</span><output id="r-ratio" class="ratio" aria-labelledby="r-ratio-label" aria-live="polite">${ratio(r.dose, r.water) || "—"}</output></div>
        <div class="field"><label for="r-grind">Grind</label><input id="r-grind" name="grind" value="${val(r.grind)}" autocomplete="off"></div>
        ${cold ? `
        <div class="field"><label for="r-steep">Steep time (hours)</label><input id="r-steep" name="steepHours" type="number" inputmode="decimal" min="0" step="any" value="${val(r.steepHours)}"></div>
        <div class="field"><label for="r-where">Steeped</label><select id="r-where" name="steepWhere"><option value="">—</option><option value="fridge"${r.steepWhere === "fridge" ? " selected" : ""}>In the fridge</option><option value="room"${r.steepWhere === "room" ? " selected" : ""}>At room temperature</option></select></div>
        <div class="field"><label for="r-dil">Dilution: water per part concentrate</label><input id="r-dil" name="dilution" type="number" inputmode="decimal" min="0" step="any" value="${val(r.dilution)}"></div>` : `
        <div class="field"><label for="r-temp">Water temperature</label><div class="inline"><input id="r-temp" name="temp" type="number" inputmode="decimal" step="any" value="${val(r.temp)}">
          <select name="tempUnit" aria-label="Temperature unit"><option value="C"${r.tempUnit !== "F" ? " selected" : ""}>°C</option><option value="F"${r.tempUnit === "F" ? " selected" : ""}>°F</option></select></div></div>
        <fieldset class="field bare"><legend>Brew time</legend><div class="inline">
          <div><label class="hint" for="r-min">Minutes</label><input id="r-min" name="min" type="number" inputmode="numeric" min="0" step="1" value="${r.timeSec != null ? Math.floor(r.timeSec / 60) : ""}"></div>
          <div><label class="hint" for="r-sec">Seconds</label><input id="r-sec" name="sec" type="number" inputmode="numeric" min="0" max="59" step="1" value="${r.timeSec != null ? Math.round(r.timeSec % 60) : ""}"></div></div></fieldset>`}
      </div>
      <div class="field"><label for="r-notes">Recipe notes</label><textarea id="r-notes" name="notes" placeholder="e.g. Bloom 45 s with 40 g, swirl, then pour in two goes.">${esc(r.notes || "")}</textarea></div>
      </fieldset>
      <div class="actions-bar">
        <button class="btn primary" type="submit">Save recipe</button>
        <a class="btn quiet" href="${back}">Cancel</a>
      </div>
    </form>
    ${c.recipes?.[key] ? `<h2>Remove</h2><button class="btn danger" type="button" data-action="delete-recipe" data-id="${esc(coffeeId)}" data-key="${esc(key)}">Delete this saved recipe</button>` : ""}`;
}
async function saveRecipe(form) {
  const f = new FormData(form);
  const c = { ...state.coffees.get(form.dataset.id) };
  const key = form.dataset.key;
  const r = readRecipe(f);
  if (keyType(key) === "coldbrew") { r.temp = null; r.timeSec = null; } else { r.steepHours = null; r.steepWhere = ""; r.dilution = null; }
  c.recipes = { ...(c.recipes || {}), [key]: { ...r, notes: String(f.get("notes") || "").trim(), updatedAt: Date.now() } };
  c.updatedAt = Date.now();
  await db.putMany({ coffees: [c] });
  state.coffees.set(c.id, c);
  await touched();
  toast("Recipe saved");
  go(`#/coffee/${enc(c.id)}`);
}

/* ---------------- Bought out: a light-hearted tally ---------------- */
function startOfWeek(d = new Date()) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function renderOut() {
  const now = new Date();
  const week = startOfWeek(now).getTime(), month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const inWeek = state.outings.filter((o) => o.at >= week).length, inMonth = state.outings.filter((o) => o.at >= month).length;
  const monthStr = isoDay(new Date(month));
  const homeMonth = state.brews.filter((b) => b.date >= monthStr).length;
  const shops = [...new Set(state.outings.map((o) => o.shop).filter(Boolean))].slice(0, 30);
  const topShop = (() => {
    const counts = {}; state.outings.forEach((o) => { if (o.shop) counts[o.shop] = (counts[o.shop] || 0) + 1; });
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return best && best[1] > 1 ? best : null;
  })();
  view().innerHTML = `
    <h1>Bought out</h1>
    <p class="sub">Sometimes the best cup is one somebody else made. Tap when you buy one; it's just for fun.</p>
    <form class="panel out-form" data-form="out">
      <div class="field"><label for="o-shop">Where? <span class="hint">Optional</span></label><input id="o-shop" name="shop" list="o-shops" autocomplete="off" placeholder="The place on the corner">
      <datalist id="o-shops">${shops.map((s) => `<option value="${esc(s)}">`).join("")}</datalist></div>
      <button class="btn primary big" type="submit">+1 bought out</button>
    </form>
    <dl class="facts counters" aria-live="polite">
      <div><dt>This week</dt><dd>${inWeek}</dd></div>
      <div><dt>This month</dt><dd>${inMonth}</dd></div>
      <div><dt>All time</dt><dd>${state.outings.length}</dd></div>
    </dl>
    <p class="muted">${homeMonth || inMonth ? `This month: ${plural(homeMonth, "brew")} at home, ${inMonth} bought out.` : "Nothing logged this month yet."}${topShop ? ` Your usual: ${esc(topShop[0])} (${topShop[1]} visits).` : ""}</p>
    <h2>Recent</h2>
    ${state.outings.length ? `<ul class="list compact">${state.outings.slice(0, 20).map((o) => `<li class="card slim"><div><p class="meta-strong">${esc(new Date(o.at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }))}, ${esc(new Date(o.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))}</p>${o.shop ? `<p class="meta">${esc(o.shop)}</p>` : ""}</div>
      <div class="side"><button class="btn small quiet" type="button" data-action="delete-out" data-id="${esc(o.id)}" aria-label="Remove the one from ${esc(new Date(o.at).toLocaleString())}">Remove</button></div></li>`).join("")}</ul>`
      : `<p class="muted">None yet.</p>`}`;
}
async function logOut(form) {
  const shop = String(new FormData(form).get("shop") || "").trim().slice(0, 100);
  const o = { id: uid(), at: Date.now(), shop };
  await db.putMany({ outings: [o] });
  state.outings.unshift(o);
  await touched();
  toast(OUT_CHEERS[state.outings.length % OUT_CHEERS.length]);
  render.focus = false; render();
  $("#o-shop")?.focus();
}

/* ---------------- Coffee & Chill: mornings for a cuppa together over a video call ----------------
   Kept on this device like everything else. The app never talks to Zoom: you paste the meeting link,
   Join simply opens it, and reminders come from your own calendar via an .ics file. */
const REPEATS = [["", "Just once"], ["weekly", "Every week"], ["fortnightly", "Every 2 weeks"], ["monthly", "Every month"]];
const DURATIONS = [15, 20, 30, 45, 60, 90, 120];
const repeatLabel = (r) => REPEATS.find((x) => x[0] === r)?.[1] || "Just once";
const localTZ = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };
const meetupLabel = (m) => `${m.name || "Coffee & Chill"}${m.with ? ` with ${m.with}` : ""}`;
const durMs = (m) => (m.durationMin || 30) * 60000;

/* The n-th occurrence, worked out from the first one in local wall-clock time, so a 9:00 morning
   stays at 9:00 across daylight-saving changes. Monthly ones skip months without that day (like the calendar). */
function occurrence(m, n) {
  const [y, mo, d] = m.date.split("-").map(Number), [h, mi] = m.time.split(":").map(Number);
  if (m.repeat === "weekly" || m.repeat === "fortnightly") return new Date(y, mo - 1, d + n * (m.repeat === "weekly" ? 7 : 14), h, mi);
  if (m.repeat === "monthly") { const x = new Date(y, mo - 1 + n, d, h, mi); return x.getDate() === d ? x : null; }
  return n === 0 ? new Date(y, mo - 1, d, h, mi) : null;
}
/* The next one that hasn't finished yet (null for a one-off that's over). */
function nextOccurrence(m, now = Date.now()) {
  if (!m.repeat) { const o = occurrence(m, 0); return o.getTime() + durMs(m) > now ? o : null; }
  const first = occurrence(m, 0).getTime();
  const stepDays = m.repeat === "weekly" ? 7 : m.repeat === "fortnightly" ? 14 : 28;
  let n = Math.max(0, Math.floor((now - first) / (stepDays * 86400000)) - 2);
  for (let guard = 0; guard < 200; guard++, n++) {
    const o = occurrence(m, n);
    if (o && o.getTime() + durMs(m) > now) return o;
  }
  return null;
}
/* The most recent one that has started (for "what we drank"). */
function lastOccurrence(m, now = Date.now()) {
  const next = nextOccurrence(m, now);
  if (next && next.getTime() <= now) return next;
  let last = null;
  for (let n = 0; n < 2000; n++) {
    const o = occurrence(m, n);
    if (!m.repeat && n > 0) break;
    if (o === null) continue;
    if (o.getTime() > now) break;
    last = o;
  }
  return last;
}
function whenText(d, m) {
  const now = new Date(), day = isoDay(d);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (d.getTime() <= now.getTime() && d.getTime() + durMs(m) > now.getTime()) return `Now, until ${new Date(d.getTime() + durMs(m)).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  if (day === isoDay(now)) return `Today, ${time}`;
  if (day === isoDay(tomorrow)) return `Tomorrow, ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" })}, ${time}`;
}
const soon = (d, m) => d && d.getTime() - 15 * 60000 <= Date.now() && d.getTime() + durMs(m) > Date.now();
function joinButton(m, d, { small = false } = {}) {
  if (!m.link) return "";
  const hot = soon(d, m);
  return `<a class="btn${small ? " small" : ""}${hot ? " primary" : ""}" href="${esc(m.link)}" target="_blank" rel="noopener noreferrer" aria-label="Join ${esc(meetupLabel(m))} (opens the call link)">${hot ? "Join now" : "Join"}</a>`;
}
function upcoming() {
  return [...state.meetups.values()].map((m) => ({ m, next: nextOccurrence(m) })).filter((x) => x.next).sort((a, b) => a.next - b.next);
}
/* A quiet line on the Brews page when one is today. */
function todayNote() {
  const first = upcoming()[0];
  if (!first || isoDay(first.next) !== today()) return "";
  return `<div class="note together-note" role="note"><p><strong>${esc(meetupLabel(first.m))}</strong>: ${esc(whenText(first.next, first.m))}.</p>
    <div class="row">${joinButton(first.m, first.next, { small: true })}<a class="btn small quiet" href="#/together/${enc(first.m.id)}">Details</a></div></div>`;
}
function meetupCard({ m, next }) {
  const drank = state.brews.filter((b) => b.meetupId === m.id).length;
  return `<li class="card"><div>
      <h3><a href="#/together/${enc(m.id)}">${esc(meetupLabel(m))}</a></h3>
      <p class="meta-strong">${esc(next ? whenText(next, m) : whenText(occurrence(m, 0), m))}</p>
      <p class="meta">${esc([repeatLabel(m.repeat), `${m.durationMin || 30} min`, m.link ? "" : "No call link yet", drank ? plural(drank, "brew") + " logged" : ""].filter(Boolean).join(" · "))}</p>
    </div><div class="side">${next ? joinButton(m, next, { small: true }) : ""}</div></li>`;
}
function renderTogether() {
  const up = upcoming();
  const past = [...state.meetups.values()].filter((m) => !nextOccurrence(m)).sort((a, b) => occurrence(b, 0) - occurrence(a, 0));
  view().innerHTML = `
    <div class="head"><div><h1>Coffee &amp; Chill</h1><p class="sub">Mornings for a cuppa together over Zoom. Your calendar does the reminding, so add each one there.</p></div>
    ${state.meetups.size ? `<a class="btn primary" href="#/together/new">Plan a morning</a>` : ""}</div>
    ${up.length ? `<h2>Coming up</h2><ul class="list">${up.map(meetupCard).join("")}</ul>` : `
    <div class="empty"><p><strong>Nothing planned yet.</strong></p><p>Pick a morning, paste your Zoom link, then add it to your calendar and send the invite.</p><a class="btn primary" href="#/together/new">Plan a morning</a></div>`}
    ${past.length ? `<h2>Earlier</h2><ul class="list">${past.map((m) => meetupCard({ m, next: null })).join("")}</ul>` : ""}
    <div class="panel">
      <h3>How it works</h3>
      <ul class="status-list">
        <li>Make the meeting in Zoom first. A recurring Zoom meeting keeps the same link, so you only paste it once.</li>
        <li><strong>Add to my calendar</strong> gives your phone a calendar entry with a reminder 10 minutes before.</li>
        <li><strong>Send invite</strong> sends the time and link through Messages, WhatsApp or email. They don't need this app.</li>
        <li>This journal never contacts Zoom and has no way to remind you itself.</li>
      </ul>
    </div>`;
}
function renderMeetup(id) {
  const m = state.meetups.get(id);
  if (!m) return notFound("That Coffee & Chill morning isn't in this journal.");
  const next = nextOccurrence(m);
  const drank = state.brews.filter((b) => b.meetupId === m.id);
  const afterNext = [];
  if (next && m.repeat) { let t = next.getTime() + durMs(m); for (let i = 0; i < 3; i++) { const o = nextOccurrence(m, t); if (!o) break; afterNext.push(o); t = o.getTime() + durMs(m); } }
  view().innerHTML = `
    <a class="back" href="#/together">← Coffee &amp; Chill</a>
    <h1>${esc(meetupLabel(m))}</h1>
    <p class="sub">${esc(next ? whenText(next, m) : `Was ${whenText(occurrence(m, 0), m)}`)} · ${esc(repeatLabel(m.repeat))} · ${m.durationMin || 30} min</p>
    <div class="row">
      ${next ? joinButton(m, next) : ""}
      <button class="btn" type="button" data-action="meetup-ics" data-id="${esc(m.id)}">Add to my calendar</button>
      <button class="btn" type="button" data-action="meetup-share" data-id="${esc(m.id)}" hidden>Send invite…</button>
      <button class="btn" type="button" data-action="meetup-copy" data-id="${esc(m.id)}">Copy invite</button>
      <button class="btn" type="button" data-action="meetup-share-ics" data-id="${esc(m.id)}" hidden>Send calendar file…</button>
    </div>
    ${m.link ? "" : `<p class="note" role="note">No call link yet. <a href="#/together/${enc(m.id)}/edit">Add your Zoom link</a> so Join works and the invite includes it.</p>`}
    <dl class="facts">
      ${fact("With", m.with)}${fact(m.repeat ? "First one" : "When", whenText(occurrence(m, 0), m))}${fact("Repeats", repeatLabel(m.repeat))}
    </dl>
    <ul class="status-list">
      ${afterNext.length ? `<li>After that: ${esc(afterNext.map((o) => whenText(o, m)).join("; "))}</li>` : ""}
      ${m.tz ? `<li>Times are ${esc(m.tz.replace(/_/g, " "))} time.</li>` : ""}
      ${m.link ? `<li class="link-cell">Call link: <a href="${esc(m.link)}" target="_blank" rel="noopener noreferrer">${esc(m.link)}</a></li>` : ""}
    </ul>
    ${m.notes ? `<div class="notes">${esc(m.notes)}</div>` : ""}
    <p class="muted small-print">Changed the time? Delete the old calendar entry, add the new one, and send a fresh invite.</p>
    <h2>What we drank</h2>
    ${drank.length ? `<ul class="list">${drank.map(brewCard).join("")}</ul>` : `<p class="muted">Nothing logged for it yet.</p>`}
    <p><a class="btn" href="#/new/meetup/${enc(m.id)}">Log what I drank</a></p>
    <div class="row actions-bar">
      <a class="btn" href="#/together/${enc(m.id)}/edit">Edit</a>
      <button class="btn danger" type="button" data-action="delete-meetup" data-id="${esc(m.id)}">Delete</button>
    </div>`;
  if (navigator.share) $("[data-action=meetup-share]").hidden = false;
  try { if (navigator.canShare?.({ files: [new File(["x"], "x.ics", { type: "text/calendar" })] })) $("[data-action=meetup-share-ics]").hidden = false; } catch { /* no file sharing */ }
}
function renderMeetupForm(id) {
  const m = id ? state.meetups.get(id) : null;
  if (id && !m) return notFound("That Coffee & Chill morning isn't in this journal.");
  const t = new Date(); const tomorrow = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1);
  const last = [...state.meetups.values()].sort((a, b) => b.createdAt - a.createdAt)[0];
  const v = m || { name: "Coffee & Chill", with: last?.with || "", date: isoDay(tomorrow), time: last?.time || "09:00", durationMin: last?.durationMin || 30, repeat: "", link: last?.link || "", notes: "" };
  const back = m ? `#/together/${enc(m.id)}` : "#/together";
  view().innerHTML = `
    <a class="back" href="${back}">← ${m ? "Back" : "Coffee &amp; Chill"}</a>
    <h1>${m ? "Edit morning" : "Plan a morning"}</h1>
    <p class="sub">Only the day and time are needed.</p>
    <form data-form="meetup" novalidate>
      <div class="grid">
        <div class="field"><label for="m-with">Who's joining?</label><input id="m-with" name="with" value="${esc(v.with)}" autocomplete="off" placeholder="e.g. Sam, or the Sunday crew"></div>
        <div class="field"><label for="m-name">Call it</label><input id="m-name" name="name" value="${esc(v.name)}" autocomplete="off"></div>
        <div class="field"><label for="m-date">Day</label><input id="m-date" name="date" type="date" required value="${esc(v.date)}"></div>
        <div class="field"><label for="m-time">Time</label><input id="m-time" name="time" type="time" required value="${esc(v.time)}" aria-describedby="h-time"><span class="hint after" id="h-time">Your local time${localTZ() ? ` (${esc(localTZ().replace(/_/g, " "))})` : ""}</span></div>
        <div class="field"><label for="m-dur">How long</label><select id="m-dur" name="durationMin">${DURATIONS.map((d) => `<option value="${d}"${d === v.durationMin ? " selected" : ""}>${d < 60 ? `${d} minutes` : d === 60 ? "1 hour" : `${d / 60} hours`}</option>`).join("")}</select></div>
        <div class="field"><label for="m-rep">Repeats</label><select id="m-rep" name="repeat">${REPEATS.map(([r, n]) => `<option value="${r}"${r === v.repeat ? " selected" : ""}>${n}</option>`).join("")}</select></div>
      </div>
      <div class="field"><label for="m-link">Zoom link</label><input id="m-link" name="link" type="url" inputmode="url" value="${esc(v.link)}" autocomplete="off" placeholder="https://…zoom.us/j/…" aria-describedby="h-link"><span class="hint after" id="h-link">Paste the meeting link, or the whole Zoom invite and the link is picked out. Any https call link works.</span></div>
      <div class="field"><label for="m-notes">Notes</label><textarea id="m-notes" name="notes" placeholder="e.g. Bring the new beans. Passcode is in the link.">${esc(v.notes)}</textarea></div>
      <div id="form-error" class="note" role="alert" hidden></div>
      <div class="actions-bar">
        <button class="btn primary" type="submit">${m ? "Save changes" : "Save"}</button>
        <a class="btn quiet" href="${back}">Cancel</a>
      </div>
    </form>`;
  $("form[data-form=meetup]").dataset.id = m?.id || "";
}
/* Accept a bare link or a whole pasted invite; keep only an https URL. */
function pickLink(text) {
  const s = String(text || "").trim();
  if (!s) return { link: "" };
  const found = /^https:\/\//i.test(s) && !/\s/.test(s) ? s : (s.match(/https:\/\/[^\s<>"']+/i) || [])[0];
  if (!found) return { error: /^http:\/\//i.test(s) ? "Use the https:// link." : "That doesn't look like a call link. It should start with https://" };
  try { const u = new URL(found.replace(/[).,;]+$/, "")); return u.protocol === "https:" ? { link: u.href } : { error: "Use the https:// link." }; } catch { return { error: "That link isn't complete." }; }
}
async function saveMeetup(form) {
  const f = new FormData(form); const s = (k) => String(f.get(k) || "").trim();
  const errors = [];
  const date = s("date"), time = s("time");
  if (!parseDate(date)) errors.push(["m-date", "Pick a day."]);
  if (!/^\d{2}:\d{2}$/.test(time)) errors.push(["m-time", "Pick a time."]);
  const picked = pickLink(f.get("link"));
  if (picked.error) errors.push(["m-link", picked.error]);
  const box = $("#form-error");
  form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
  if (errors.length) {
    box.innerHTML = `<p><strong>Please fix ${errors.length === 1 ? "this" : "these"}:</strong></p><ul>${errors.map(([id, msg]) => `<li><a href="#${id}" data-focus="${id}">${esc(msg)}</a></li>`).join("")}</ul>`;
    box.hidden = false;
    errors.forEach(([id]) => document.getElementById(id).setAttribute("aria-invalid", "true"));
    document.getElementById(errors[0][0]).focus();
    return;
  }
  const prev = form.dataset.id ? state.meetups.get(form.dataset.id) : null;
  const now = Date.now();
  const dur = num(f.get("durationMin"));
  const m = {
    id: prev?.id || uid(), name: s("name").slice(0, 100) || "Coffee & Chill", with: s("with").slice(0, 200), date, time,
    durationMin: DURATIONS.includes(dur) ? dur : 30, repeat: REPEATS.some((r) => r[0] === s("repeat")) ? s("repeat") : "",
    link: picked.link, notes: String(f.get("notes") || "").trim().slice(0, 5000), tz: localTZ(),
    seq: prev ? (prev.seq || 0) + 1 : 0, createdAt: prev?.createdAt || now, updatedAt: now,
  };
  try { await db.putMany({ meetups: [m] }); } catch (e) { box.innerHTML = `<p><strong>Couldn't save.</strong> ${esc(e.message || e)}</p>`; box.hidden = false; return; }
  state.meetups.set(m.id, m);
  await touched();
  toast(prev ? "Changes saved. Update your calendar too." : "Saved. Now add it to your calendar.");
  go(`#/together/${enc(m.id)}`);
}
const cleanMeetup = (m) => {
  if (!m || typeof m !== "object" || !m.id || !parseDate(m.date) || !/^\d{2}:\d{2}$/.test(String(m.time))) return null;
  const dur = numOrNull(m.durationMin);
  return { id: str(m.id, 100), name: str(m.name, 100) || "Coffee & Chill", with: str(m.with, 200), date: m.date, time: m.time,
    durationMin: DURATIONS.includes(dur) ? dur : 30, repeat: REPEATS.some((r) => r[0] === m.repeat) ? m.repeat : "",
    link: pickLink(m.link).link || "", notes: str(m.notes, 5000), tz: /^[A-Za-z0-9_+\-/]{1,64}$/.test(String(m.tz || "")) ? m.tz : "",
    seq: numOrNull(m.seq) || 0, createdAt: numOrNull(m.createdAt) || Date.now(), updatedAt: numOrNull(m.updatedAt) || Date.now() };
};

/* ----- Calendar file (iCalendar, RFC 5545) and invite text ----- */
const icsEsc = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function icsFold(line) {
  const te = new TextEncoder(); const out = []; let cur = "";
  for (const ch of line) {
    if (te.encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ch; } else cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}
const icsLocal = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const icsUTC = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function icsFor(m) {
  const start = occurrence(m, 0);
  const rrule = { weekly: "FREQ=WEEKLY", fortnightly: "FREQ=WEEKLY;INTERVAL=2", monthly: "FREQ=MONTHLY" }[m.repeat];
  const desc = [m.link && `Join: ${m.link}`, m.notes].filter(Boolean).join("\n\n");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Coffee Journal//Coffee and Chill//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${m.id}@coffee-journal`, `SEQUENCE:${m.seq || 0}`, `DTSTAMP:${icsUTC(new Date())}`,
    // With a time zone name, calendars keep it at the same local time through daylight-saving changes.
    m.tz ? `DTSTART;TZID=${m.tz}:${icsLocal(start)}` : `DTSTART:${icsLocal(start)}`,
    `DURATION:PT${m.durationMin || 30}M`,
    rrule && `RRULE:${rrule}`,
    `SUMMARY:${icsEsc(meetupLabel(m))}`,
    m.link && `LOCATION:${icsEsc(m.link)}`,
    m.link && `URL;VALUE=URI:${m.link}`,
    desc && `DESCRIPTION:${icsEsc(desc)}`,
    "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsEsc(meetupLabel(m))} in 10 minutes`, "TRIGGER:-PT10M", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean);
  return lines.map(icsFold).join("\r\n") + "\r\n";
}
const icsName = (m) => `coffee-and-chill-${m.date}.ics`;
const icsFile = (m) => new File([icsFor(m)], icsName(m), { type: "text/calendar" });
function meetupICS(m) {
  if (!m) return;
  download(new Blob([icsFor(m)], { type: "text/calendar" }), icsName(m));
  toast("Calendar file saved. Open it to add it to your calendar.");
}
function inviteText(m) {
  const start = nextOccurrence(m) || occurrence(m, 0);
  const day = start.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const time = start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const rep = { weekly: ", and every week after", fortnightly: ", and every 2 weeks after", monthly: ", and every month after" }[m.repeat] || "";
  return [`${m.name || "Coffee & Chill"}? Grab a cuppa and join me ${day} at ${time}${rep}.`, m.link && `Zoom: ${m.link}`, m.notes].filter(Boolean).join("\n\n");
}
async function shareInvite(m, withFile) {
  if (!m) return;
  const data = withFile ? { files: [icsFile(m)], title: meetupLabel(m) } : { title: meetupLabel(m), text: inviteText(m) };
  try { await navigator.share(data); } catch (e) { if (e.name !== "AbortError") { toast("Couldn't share. Try Copy invite instead."); } }
}
async function copyInvite(m) {
  if (!m) return;
  try { await navigator.clipboard.writeText(inviteText(m)); toast("Invite copied. Paste it into a message."); }
  catch { toast("Couldn't copy. Select the details on this page instead."); }
}

/* ---------------- Backup, export, import ---------------- */
function renderData() {
  const nb = state.brews.length, nc = state.coffees.size, no = state.outings.length, nm = state.meetups.size, any = nb + nc + no + nm + state.equipment.size;
  view().innerHTML = `
    <h1>Backup &amp; privacy</h1>
    <p class="sub">Your journal is kept only in this browser, on this device. There's no account and no cloud copy, and nothing is ever sent anywhere.</p>
    <div class="panel">
      <h3>Where your journal is</h3>
      <ul class="status-list">
        <li>${plural(nb, "brew")}, ${plural(nc, "coffee")}, ${no} bought out and ${plural(nm, "Coffee &amp; Chill morning")}, in this browser.</li>
        <li>Last backup: <strong>${state.meta.lastExportAt ? esc(new Date(state.meta.lastExportAt).toLocaleString()) : "never"}</strong>.</li>
        <li id="persist-status">Checking whether this browser will keep your journal…</li>
        <li>${isInstalled() ? "Opened from your Home Screen." : "Opened in a browser tab. Installing it helps it stay put."}</li>
      </ul>
      <p>Browsers can clear a site's storage: when you clear browsing data, when you use a private window, or when the device runs short of space. <strong>Safari on iPhone and iPad can remove it from a site you haven't opened for a few weeks</strong>, unless you've added the site to your Home Screen. So save a backup now and then, and keep it somewhere safe, such as your Drive, Files or iCloud Drive.</p>
    </div>

    <h2>Back up</h2>
    <div class="panel">
      <h3>Full backup (JSON)</h3>
      <p>Everything: brews, coffees, saved recipes, equipment, the bought-out tally and your Coffee &amp; Chill mornings. Import it here, in this or another browser, to get it all back.</p>
      <div class="row"><button class="btn primary" type="button" data-action="export-json"${any ? "" : " disabled"}>Save backup</button>
      <button class="btn" type="button" data-action="share-json" hidden>Share backup…</button></div>
    </div>
    <div class="panel">
      <h3>Spreadsheets (CSV)</h3>
      <p>For Sheets, Excel or Numbers. They can't be imported back, so keep a JSON backup too.</p>
      <div class="row"><button class="btn" type="button" data-action="export-csv"${nb ? "" : " disabled"}>Brews CSV</button><button class="btn" type="button" data-action="export-coffees-csv"${nc ? "" : " disabled"}>Coffees CSV</button></div>
    </div>

    <h2>Restore</h2>
    <div class="panel">
      <h3>Import a backup</h3>
      <p>Choose a Coffee Journal backup (.json). Everything in it is added to this journal. Anything with the same ID as something already here is replaced by the backup's copy. Nothing else changes.</p>
      <div class="row"><span class="btn file-btn"><label for="import-file" class="file-label">Choose backup file…</label><input id="import-file" type="file" accept=".json,application/json"></span></div>
    </div>

    <h2>Install</h2>
    <div class="panel">
      ${installPrompt && !isInstalled() ? `<div class="row install-row"><button class="btn primary" type="button" data-action="install">Install Coffee Journal</button></div>` : ""}
      <p><strong>Android:</strong> in Chrome, open the ⋮ menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</p>
      <p><strong>iPhone and iPad:</strong> in Safari, tap the Share button, then <strong>Add to Home Screen</strong>.</p>
      <p>Once installed, it opens like an app and works without a connection.</p>
    </div>

    <h2>Start over</h2>
    <div class="panel">
      <p>Delete every brew, coffee, recipe, piece of equipment, bought-out tally and Coffee &amp; Chill morning from this browser. This can't be undone, so save a backup first.</p>
      <div class="row"><button class="btn danger" type="button" data-action="clear-all"${any ? "" : " disabled"}>Delete everything…</button></div>
    </div>

    <footer class="small"><p>Coffee Journal is a small experiment by Gabriel Webb. It has no analytics, no ads and no third-party code. <a href="privacy.html">Privacy note</a> · <a href="../">gabrielwebb.github.io</a></p></footer>`;
  const share = $("[data-action=share-json]");
  try { if (any && navigator.canShare?.({ files: [new File(["{}"], "test.json", { type: "application/json" })] })) share.hidden = false; } catch { /* no share */ }
  const status = $("#persist-status");
  const unknown = "This browser doesn't say how long it keeps site data, so backups matter.";
  if (navigator.storage?.persisted) {
    navigator.storage.persisted().then((p) => {
      status.textContent = p ? "This browser has agreed to keep your journal unless you clear it yourself." : "This browser hasn't promised to keep your journal, so backups matter.";
    }).catch(() => { status.textContent = unknown; });
  } else status.textContent = unknown;
}

const stamp = () => today();
function backupBlob() {
  const data = {
    format: BACKUP_FORMAT, version: 3, exportedAt: new Date().toISOString(),
    coffees: [...state.coffees.values()], brews: state.brews, equipment: [...state.equipment.values()], outings: state.outings, meetups: [...state.meetups.values()],
  };
  return new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
}
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function markExported() {
  const now = Date.now();
  await db.setMeta("lastExportAt", now);
  state.meta.lastExportAt = now;
}
async function exportJSON() {
  download(backupBlob(), `coffee-journal-${stamp()}.json`);
  await markExported();
  toast("Backup saved");
  render.focus = false; render();
}
async function shareJSON() {
  const file = new File([backupBlob()], `coffee-journal-${stamp()}.json`, { type: "application/json" });
  try {
    await navigator.share({ files: [file], title: "Coffee Journal backup" });
    await markExported();
    toast("Backup shared");
    render.focus = false; render();
  } catch (e) { if (e.name !== "AbortError") toast("Couldn't share. Try Save backup instead."); }
}
function csvCell(v, text) {
  let s = v == null ? "" : String(v);
  if (text && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets reading it as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csv(head, rows) { return new Blob(["﻿" + [head.join(","), ...rows.map((r) => r.map(([v, t]) => csvCell(v, t)).join(","))].join("\r\n")], { type: "text/csv" }); }
function exportCSV() {
  const head = ["date", "coffee", "roaster", "origin", "roast_level", "roast_date", "method", "equipment", "dose_g", "water_g", "ratio", "grind", "water_temp", "temp_unit", "brew_time", "steep_hours", "steeped", "dilution_water_per_concentrate", "rating", "flavours", "notes"];
  const rows = state.brews.map((b) => {
    const c = coffeeOf(b) || {}, e = b.equipmentId && state.equipment.get(b.equipmentId);
    return [[b.date], [c.name, 1], [c.roaster, 1], [c.origin, 1], [c.roastLevel], [c.roastDate], [b.method === "other" ? b.methodOther || "Other" : methodLabel(b.method), 1], [e ? e.name : "", 1],
      [b.dose], [b.water], [ratio(b.dose, b.water)], [b.grind, 1], [b.temp], [b.temp != null ? b.tempUnit : ""], [fmtTime(b.timeSec)],
      [b.steepHours], [b.steepWhere], [b.dilution], [b.rating], [(b.flavours || []).join("; "), 1], [b.notes, 1]];
  });
  download(csv(head, rows), `coffee-journal-brews-${stamp()}.csv`);
  toast("CSV saved");
}
function exportCoffeesCSV() {
  const head = ["coffee", "roaster", "origin", "roast_level", "roast_date", "bag_size_g", "price", "my_rating", "favourite", "brews", "brews_average", "saved_recipes", "notes"];
  const rows = coffeeRows().sort(SORTS.rank[1]).map(({ c, brews, avg }) => [[c.name, 1], [c.roaster, 1], [c.origin, 1], [c.roastLevel], [c.roastDate], [c.size], [c.price, 1], [c.myRating],
    [c.favourite ? "yes" : ""], [brews.length], [avg ? avg.toFixed(2) : ""], [Object.keys(c.recipes || {}).map(keyName).join("; "), 1], [c.notes, 1]]);
  download(csv(head, rows), `coffee-journal-coffees-${stamp()}.csv`);
  toast("CSV saved");
}

const str = (v, max = 2000) => (typeof v === "string" ? v.slice(0, max) : v == null ? "" : String(v).slice(0, max));
const numOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : num(v));
const methodOk = (m) => (METHODS.some((x) => x[0] === m) ? m : "other");
function cleanRecipe(r) {
  if (!r || typeof r !== "object") return null;
  return { dose: numOrNull(r.dose), water: numOrNull(r.water), grind: str(r.grind, 200), temp: numOrNull(r.temp), tempUnit: r.tempUnit === "F" ? "F" : "C",
    timeSec: numOrNull(r.timeSec), steepHours: numOrNull(r.steepHours), steepWhere: ["fridge", "room"].includes(r.steepWhere) ? r.steepWhere : "",
    dilution: numOrNull(r.dilution), notes: str(r.notes, 5000), updatedAt: numOrNull(r.updatedAt) || Date.now() };
}
function cleanCoffee(c) {
  if (!c || typeof c !== "object" || !c.id) return null;
  const recipes = {};
  if (c.recipes && typeof c.recipes === "object") for (const [k, r] of Object.entries(c.recipes).slice(0, 50)) { const x = cleanRecipe(r); if (x && /^(m|eq):/.test(k)) recipes[str(k, 120)] = x; }
  const my = numOrNull(c.myRating);
  return { id: str(c.id, 100), name: str(c.name, 200) || "Unnamed coffee", roaster: str(c.roaster, 200), origin: str(c.origin, 200),
    roastLevel: ROAST_LEVELS.includes(c.roastLevel) ? c.roastLevel : "", roastDate: parseDate(c.roastDate) ? c.roastDate : "",
    size: numOrNull(c.size), price: str(c.price, 50), myRating: my >= 1 && my <= 5 ? Math.round(my) : null, favourite: c.favourite === true,
    notes: str(c.notes, 5000), recipes, createdAt: numOrNull(c.createdAt) || Date.now(), updatedAt: numOrNull(c.updatedAt) || Date.now() };
}
function cleanBrew(b) {
  if (!b || typeof b !== "object" || !b.id || !parseDate(b.date)) return null;
  const rating = numOrNull(b.rating);
  return {
    id: str(b.id, 100), date: b.date, coffeeId: str(b.coffeeId, 100), method: methodOk(b.method), equipmentId: str(b.equipmentId, 100), methodOther: str(b.methodOther, 100),
    ...cleanRecipe(b), rating: rating >= 1 && rating <= 5 ? Math.round(rating) : null,
    flavours: Array.isArray(b.flavours) ? b.flavours.map((f) => str(f, 60)).filter(Boolean).slice(0, 40) : [],
    notes: str(b.notes, 10000), meetupId: str(b.meetupId, 100), createdAt: numOrNull(b.createdAt) || Date.now(), updatedAt: numOrNull(b.updatedAt) || Date.now(),
  };
}
const cleanEquipment = (e) => (e && e.id && e.name ? { id: str(e.id, 100), name: str(e.name, 100), type: methodOk(e.type), createdAt: numOrNull(e.createdAt) || Date.now() } : null);
const cleanOuting = (o) => (o && o.id && numOrNull(o.at) ? { id: str(o.id, 100), at: numOrNull(o.at), shop: str(o.shop, 100) } : null);

async function importFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast("That file isn't a backup this journal can read."); return; }
  if (!data || data.format !== BACKUP_FORMAT || !Array.isArray(data.brews) || !Array.isArray(data.coffees)) {
    toast("That file isn't a Coffee Journal backup."); return;
  }
  const arr = (x) => (Array.isArray(x) ? x : []);
  const raw = { coffees: data.coffees, brews: data.brews, equipment: arr(data.equipment), outings: arr(data.outings), meetups: arr(data.meetups) };
  const clean = { coffees: raw.coffees.map(cleanCoffee), brews: raw.brews.map(cleanBrew), equipment: raw.equipment.map(cleanEquipment), outings: raw.outings.map(cleanOuting), meetups: raw.meetups.map(cleanMeetup) };
  let skipped = 0;
  for (const k of Object.keys(clean)) { const before = clean[k].length; clean[k] = clean[k].filter(Boolean); skipped += before - clean[k].length; }
  const replacing = clean.brews.filter((b) => state.brews.some((x) => x.id === b.id)).length;
  const msg = `Import ${plural(clean.brews.length, "brew")}, ${plural(clean.coffees.length, "coffee")}, ${plural(clean.equipment.length, "piece")} of equipment, ${clean.outings.length} bought out and ${plural(clean.meetups.length, "Coffee & Chill morning")} from this backup?` +
    (replacing ? `\n\n${plural(replacing, "brew is", "brews are")} already here and will be replaced by the backup's copy.` : "") +
    (skipped ? `\n\n${plural(skipped, "unreadable entry", "unreadable entries")} will be skipped.` : "");
  if (!confirm(msg)) return;
  try { await db.putMany(clean); } catch (e) { toast(`Couldn't import: ${e.message || e}`); return; }
  await load();
  await touched();
  if (!state.meta.lastExportAt) await markExported(); // the backup file is itself a backup
  toast(`Imported ${plural(clean.brews.length, "brew")}`);
  render.focus = false; render();
}

/* ---------------- Events ---------------- */
document.addEventListener("click", async (e) => {
  const focusLink = e.target.closest("[data-focus]");
  if (focusLink) { e.preventDefault(); document.getElementById(focusLink.dataset.focus)?.focus(); return; }
  const chip = e.target.closest(".chip");
  if (chip) { chip.setAttribute("aria-pressed", chip.getAttribute("aria-pressed") === "true" ? "false" : "true"); return; }
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === "export-json") exportJSON();
  else if (action === "share-json") shareJSON();
  else if (action === "export-csv") exportCSV();
  else if (action === "export-coffees-csv") exportCoffeesCSV();
  else if (action === "install" && installPrompt) {
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    installPrompt = null; render.focus = false; render();
    if (outcome === "accepted") toast("Installing…");
  } else if (action === "dismiss-install") {
    state.meta.installDismissed = true; await db.setMeta("installDismissed", true); render.focus = false; render();
  } else if (action === "clear-filters") { ui.q = ui.coffee = ui.method = ""; render.focus = false; render(); $("#f-q")?.focus(); }
  else if (action === "use-recipe") {
    const form = btn.form; const saved = state.coffees.get(form.coffeeId.value)?.recipes?.[formKey(form)];
    if (saved) { fillRecipe(form, saved); toast("Saved recipe filled in"); $("#b-dose").focus(); }
  } else if (action === "toggle-fav") {
    const c = { ...state.coffees.get(btn.dataset.id) }; c.favourite = !c.favourite; c.updatedAt = Date.now();
    await db.putMany({ coffees: [c] }); state.coffees.set(c.id, c); await touched();
    render.focus = false; render(); $("[data-action=toggle-fav]")?.focus();
    toast(c.favourite ? "Added to favourites" : "Removed from favourites");
  } else if (action === "delete-brew") {
    const b = state.brews.find((x) => x.id === btn.dataset.id);
    if (!b || !confirm(`Delete this brew of ${coffeeName(b)} from ${fmtDate(b.date)}? This can't be undone.`)) return;
    await db.del("brews", b.id);
    state.brews = state.brews.filter((x) => x.id !== b.id);
    await touched(); toast("Brew deleted"); go("#/brews");
  } else if (action === "delete-coffee") {
    const c = state.coffees.get(btn.dataset.id);
    if (!c || brewsOf(c.id).length || !confirm(`Delete ${c.name} and its saved recipes? This can't be undone.`)) return;
    await db.del("coffees", c.id);
    state.coffees.delete(c.id);
    await touched(); toast("Coffee deleted"); go("#/coffees");
  } else if (action === "delete-recipe") {
    const c = { ...state.coffees.get(btn.dataset.id) }; const k = btn.dataset.key;
    if (!confirm(`Delete your saved ${keyName(k)} recipe for ${c.name}? Your brews stay.`)) return;
    c.recipes = { ...c.recipes }; delete c.recipes[k]; c.updatedAt = Date.now();
    await db.putMany({ coffees: [c] }); state.coffees.set(c.id, c); await touched();
    toast("Recipe deleted"); go(`#/coffee/${enc(c.id)}`);
  } else if (action === "delete-equipment") {
    const eq = state.equipment.get(btn.dataset.id);
    if (!eq || state.brews.some((b) => b.equipmentId === eq.id) || !confirm(`Remove ${eq.name}? Saved recipes for it are removed too.`)) return;
    const changed = [...state.coffees.values()].filter((c) => c.recipes?.[`eq:${eq.id}`]).map((c) => { const x = { ...c, recipes: { ...c.recipes } }; delete x.recipes[`eq:${eq.id}`]; return x; });
    await db.putMany({ coffees: changed }); await db.del("equipment", eq.id);
    changed.forEach((c) => state.coffees.set(c.id, c)); state.equipment.delete(eq.id);
    await touched(); toast("Equipment removed"); render.focus = false; render();
  } else if (action === "meetup-ics") meetupICS(state.meetups.get(btn.dataset.id));
  else if (action === "meetup-share") shareInvite(state.meetups.get(btn.dataset.id), false);
  else if (action === "meetup-share-ics") shareInvite(state.meetups.get(btn.dataset.id), true);
  else if (action === "meetup-copy") copyInvite(state.meetups.get(btn.dataset.id));
  else if (action === "delete-meetup") {
    const m = state.meetups.get(btn.dataset.id);
    if (!m || !confirm(`Delete ${meetupLabel(m)}? Brews you logged for it stay. If you added it to your calendar, delete it there too.`)) return;
    const linked = state.brews.filter((b) => b.meetupId === m.id).map((b) => ({ ...b, meetupId: "" }));
    await db.putMany({ brews: linked }); await db.del("meetups", m.id);
    linked.forEach((b) => { const i = state.brews.findIndex((x) => x.id === b.id); state.brews[i] = b; });
    state.meetups.delete(m.id);
    await touched(); toast("Deleted"); go("#/together");
  } else if (action === "delete-out") {
    await db.del("outings", btn.dataset.id);
    state.outings = state.outings.filter((o) => o.id !== btn.dataset.id);
    await touched(); toast("Removed"); render.focus = false; render();
  } else if (action === "clear-all") {
    const n = state.brews.length + state.coffees.size + state.outings.length + state.equipment.size + state.meetups.size;
    if (!confirm(`Delete everything in this journal (${plural(state.brews.length, "brew")}, ${plural(state.coffees.size, "coffee")}, ${state.outings.length} bought out, ${plural(state.meetups.size, "Coffee & Chill morning")}) from this browser?\n\nThis can't be undone. If you might want it later, cancel and save a backup first.`) || !n) return;
    await db.clearAll();
    await load();
    ui.q = ui.coffee = ui.method = ""; ui.favOnly = false;
    toast("Journal cleared");
    render.focus = false; render();
  }
});
document.addEventListener("input", (e) => {
  const form = e.target.form;
  if (form?.dataset.form === "filters") { ui[e.target.name] = e.target.value; renderResults(); return; }
  if (form?.dataset.form === "brew" && e.target.hasAttribute("data-recipe")) form.dataset.recipeDirty = "1";
  if (form?.dataset.form === "brew" && e.target.name === "eqName") syncForm(form);
  if ((form?.dataset.form === "brew" || form?.dataset.form === "recipe") && (e.target.name === "dose" || e.target.name === "water")) {
    $(form.dataset.form === "brew" ? "#b-ratio" : "#r-ratio").textContent = ratio(num(form.dose.value), num(form.water.value)) || "—";
  }
});
document.addEventListener("change", (e) => {
  const form = e.target.form;
  if (form?.dataset.form === "filters") { ui[e.target.name] = e.target.value; renderResults(); }
  if (form?.dataset.form === "coffee-filters") {
    if (e.target.name === "sort") ui.sort = e.target.value; else ui.favOnly = e.target.checked;
    const focusName = e.target.name; render.focus = false; render(); $(`[data-form=coffee-filters] [name=${focusName}]`)?.focus();
  }
  if (form?.dataset.form === "brew") {
    if (e.target.id === "b-coffee") {
      $("#new-coffee").hidden = e.target.value !== "__new";
      syncForm(form, { changed: true });
      if (e.target.value === "__new") $("#c-name").focus();
    } else if (e.target.id === "b-method" || e.target.id === "q-type") {
      syncForm(form, { changed: true });
      if (e.target.value === "m:other") $("#b-other").focus();
      if (e.target.value === "__neweq") $("#q-name").focus();
    } else if (e.target.hasAttribute("data-recipe")) form.dataset.recipeDirty = "1";
  }
  if (e.target.id === "import-file" && e.target.files[0]) { importFile(e.target.files[0]); e.target.value = ""; }
});
document.addEventListener("submit", (e) => {
  const form = e.target;
  const handlers = {
    filters: null, "coffee-filters": null,
    brew: saveBrew, coffee: saveCoffee, recipe: saveRecipe, out: logOut, meetup: saveMeetup,
    "add-recipe": (f) => go(`#/coffee/${enc(f.dataset.id)}/recipe/${enc(f.key.value)}`),
    equipment: async (f) => {
      const name = f.name.value.trim(); if (!name) { f.name.focus(); return; }
      const eq = { ...state.equipment.get(f.dataset.id), name, type: methodOk(f.type.value) };
      await db.putMany({ equipment: [eq] }); state.equipment.set(eq.id, eq);
      state.brews.filter((b) => b.equipmentId === eq.id && b.method !== eq.type).forEach((b) => { b.method = eq.type; });
      await db.putMany({ brews: state.brews.filter((b) => b.equipmentId === eq.id) });
      await touched(); toast("Equipment saved");
    },
  };
  if (form.dataset.form in handlers) { e.preventDefault(); handlers[form.dataset.form]?.(form); }
});
document.addEventListener("paste", (e) => {
  if (e.target.id !== "m-link") return;
  const text = e.clipboardData?.getData("text") || "";
  if (!/\s/.test(text.trim())) return;
  const { link } = pickLink(text);
  if (link) { e.preventDefault(); e.target.value = link; toast("Picked the link out of the invite"); }
});
window.addEventListener("hashchange", render);

/* ---------------- Start ---------------- */
(async function start() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  try {
    await db.open();
    await load();
  } catch (e) {
    view().innerHTML = `<h1>Can't open the journal</h1><p>This browser isn't letting the page store data${e?.message ? ` (${esc(e.message)})` : ""}. Private windows and some privacy settings block it. Try a normal window.</p>`;
    return;
  }
  render.focus = false;
  render();
})();
