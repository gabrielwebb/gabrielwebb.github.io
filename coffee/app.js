/* Coffee Journal. Plain JavaScript, no libraries, no network.
   Your brews and coffees are kept in IndexedDB, in this browser only. */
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
const FLAVOURS = ["Chocolate", "Caramel", "Nutty", "Brown sugar", "Honey", "Berry", "Citrus",
  "Stone fruit", "Tropical", "Floral", "Tea-like", "Spice", "Earthy", "Juicy", "Bright", "Bitter", "Sour"];
const BACKUP_FORMAT = "coffee-journal-backup";
const NUDGE_DAYS = 7;

/* ---------------- IndexedDB ---------------- */
const db = {
  handle: null,
  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("coffee-journal", 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains("brews")) d.createObjectStore("brews", { keyPath: "id" });
        if (!d.objectStoreNames.contains("coffees")) d.createObjectStore("coffees", { keyPath: "id" });
        if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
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
  put(store, value) { return this.run([store], "readwrite", (tx) => { tx.objectStore(store).put(value); }); },
  del(store, id) { return this.run([store], "readwrite", (tx) => { tx.objectStore(store).delete(id); }); },
  putMany(coffees, brews) {
    return this.run(["coffees", "brews"], "readwrite", (tx) => {
      coffees.forEach((c) => tx.objectStore("coffees").put(c));
      brews.forEach((b) => tx.objectStore("brews").put(b));
    });
  },
  clearAll() {
    return this.run(["coffees", "brews", "meta"], "readwrite", (tx) => {
      tx.objectStore("coffees").clear(); tx.objectStore("brews").clear(); tx.objectStore("meta").clear();
    });
  },
};

/* ---------------- State ---------------- */
const state = { brews: [], coffees: new Map(), meta: {} };
const ui = { q: "", coffee: "", method: "" };

async function load() {
  const [brews, coffees, lastExportAt, lastChangeAt] = await Promise.all([
    db.all("brews"), db.all("coffees"), db.getMeta("lastExportAt"), db.getMeta("lastChangeAt"),
  ]);
  state.brews = brews.sort(byNewest);
  state.coffees = new Map(coffees.map((c) => [c.id, c]));
  state.meta = { lastExportAt: lastExportAt || 0, lastChangeAt: lastChangeAt || 0 };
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
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const pad = (n) => String(n).padStart(2, "0");
const methodName = (b) => b.method === "other" ? (b.methodOther || "Other") : (METHODS.find((m) => m[0] === b.method)?.[1] || "Other");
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
  const r = water / dose;
  return "1:" + r.toFixed(1).replace(/\.0$/, "");
}
function fmtTime(sec) {
  if (sec == null || sec === "") return "";
  return `${Math.floor(sec / 60)}:${pad(Math.round(sec % 60))}`;
}
function fmtTemp(b) { return b.temp != null ? `${b.temp}°${b.tempUnit === "F" ? "F" : "C"}` : ""; }
function fmtG(n) { return n != null ? `${n} g` : ""; }
function stars(r, label = true) {
  if (!r) return label ? `<span class="score muted">Not rated</span>` : "";
  let dots = "";
  for (let i = 1; i <= 5; i++) dots += `<span class="${i <= r ? "on" : "off"}" aria-hidden="true">●</span>`;
  return `<span class="score">${dots}<span class="sr">Rated ${r} out of 5</span></span>`;
}
function daysOffRoast(b) {
  const roast = parseDate(coffeeOf(b)?.roastDate), brewed = parseDate(b.date);
  if (!roast || !brewed) return "";
  const days = Math.round((brewed - roast) / 86400000);
  return days >= 0 ? `${days} day${days === 1 ? "" : "s"} off roast` : "";
}
function avgRating(brews) {
  const rated = brews.filter((b) => b.rating);
  if (!rated.length) return null;
  return rated.reduce((s, b) => s + b.rating, 0) / rated.length;
}
let toastTimer;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.remove("show"); t.textContent = ""; }, 3500);
}
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }

/* ---------------- Storage safety ---------------- */
let persistAsked = false;
async function askToPersist() {
  if (persistAsked || !navigator.storage?.persist) return;
  persistAsked = true;
  try { if (!(await navigator.storage.persisted())) await navigator.storage.persist(); } catch { /* not supported */ }
}
const isInstalled = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
function needsBackup() {
  if (!state.brews.length) return false;
  const { lastExportAt, lastChangeAt } = state.meta;
  if (lastExportAt && lastChangeAt <= lastExportAt) return false;
  const since = lastExportAt || Math.min(...state.brews.map((b) => b.createdAt || Date.now()));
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
function route() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  return { name: parts[0] || "brews", id: parts[1] ? decodeURIComponent(parts[1]) : null, sub: parts[2] || null };
}
function render() {
  const r = route();
  const tab = { brews: "brews", new: "brews", brew: "brews", coffees: "coffees", coffee: "coffees", data: "data" }[r.name] || "brews";
  document.querySelectorAll(".tabs a").forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  const pages = {
    brews: renderBrews,
    new: () => renderForm(null, r.id === "from" ? r.sub : null),
    brew: () => (r.sub === "edit" ? renderForm(r.id) : renderBrew(r.id)),
    coffees: renderCoffees,
    coffee: () => (r.sub === "edit" ? renderCoffeeForm(r.id) : renderCoffee(r.id)),
    data: renderData,
  };
  (pages[r.name] || renderBrews)();
  const h1 = $("h1", view());
  if (h1) { document.title = `${h1.textContent} · Coffee Journal`; }
  if (render.focus) { (h1 || view()).setAttribute("tabindex", "-1"); (h1 || view()).focus({ preventScroll: false }); window.scrollTo(0, 0); }
  render.focus = true;
}

/* ---------------- Brews list ---------------- */
function renderBrews() {
  const coffeeOpts = [...state.coffees.values()].sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => `<option value="${esc(c.id)}"${ui.coffee === c.id ? " selected" : ""}>${esc(c.name)}</option>`).join("");
  const methodOpts = METHODS.map(([v, n]) => `<option value="${v}"${ui.method === v ? " selected" : ""}>${n}</option>`).join("");
  view().innerHTML = `
    <div class="head"><div><h1>Brews</h1><p class="sub">Saved only in this browser, on this device. <a href="#/data">Backup &amp; privacy</a></p></div></div>
    ${backupNote()}
    ${state.brews.length ? `
    <form class="filters" role="search" aria-label="Find brews" data-form="filters">
      <div class="field search"><label for="f-q">Search</label><input id="f-q" type="search" name="q" value="${esc(ui.q)}" placeholder="Coffee, roaster, notes…" autocomplete="off"></div>
      <div class="field"><label for="f-coffee">Coffee</label><select id="f-coffee" name="coffee"><option value="">All coffees</option>${coffeeOpts}</select></div>
      <div class="field"><label for="f-method">Method</label><select id="f-method" name="method"><option value="">All methods</option>${methodOpts}</select></div>
    </form>
    <p class="count" id="count" role="status"></p>
    <div id="results"></div>` : `
    <div class="empty"><p><strong>No brews yet.</strong></p><p>Log your first cup: the coffee, how you brewed it, and how it tasted.</p><a class="btn primary" href="#/new">Log a brew</a></div>`}`;
  if (state.brews.length) renderResults();
}
function matches(b) {
  if (ui.coffee && b.coffeeId !== ui.coffee) return false;
  if (ui.method && b.method !== ui.method) return false;
  if (!ui.q.trim()) return true;
  const c = coffeeOf(b) || {};
  const hay = [c.name, c.roaster, c.origin, methodName(b), b.grind, b.notes, (b.flavours || []).join(" "), fmtDate(b.date)].join(" ").toLowerCase();
  return ui.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
function brewCard(b) {
  const c = coffeeOf(b);
  const bits = [methodName(b), ratio(b.dose, b.water), fmtTime(b.timeSec)].filter(Boolean).join(" · ");
  return `<li class="card">
    <div>
      <h3><a href="#/brew/${encodeURIComponent(b.id)}">${esc(coffeeName(b))}</a></h3>
      <p class="meta">${esc(fmtDate(b.date))}${c?.roaster ? ` · ${esc(c.roaster)}` : ""}</p>
      <p class="meta">${esc(bits)}</p>
      ${(b.flavours || []).length ? `<div>${b.flavours.map((f) => `<span class="tag">${esc(f)}</span>`).join("")}</div>` : ""}
    </div>
    <div class="side">${stars(b.rating)}<a class="btn small" href="#/new/from/${encodeURIComponent(b.id)}" aria-label="Brew again: ${esc(coffeeName(b))}, ${esc(methodName(b))}, ${esc(fmtDate(b.date))}">Brew again</a></div>
  </li>`;
}
function renderResults() {
  const list = state.brews.filter(matches);
  const filtered = ui.q || ui.coffee || ui.method;
  $("#count").textContent = !list.length ? "No brews match."
    : filtered ? `${list.length} of ${state.brews.length} brews` : `${list.length} brew${list.length === 1 ? "" : "s"}`;
  $("#results").innerHTML = list.length
    ? `<ul class="list">${list.map(brewCard).join("")}</ul>`
    : `<div class="empty"><p>Nothing matches that search.</p><button class="btn" type="button" data-action="clear-filters">Clear search and filters</button></div>`;
}

/* ---------------- Brew detail ---------------- */
function renderBrew(id) {
  const b = state.brews.find((x) => x.id === id);
  if (!b) return notFound("That brew isn't in this journal.");
  const c = coffeeOf(b) || {};
  const fact = (label, value) => value ? `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>` : "";
  view().innerHTML = `
    <a class="back" href="#/brews">← All brews</a>
    <div class="head"><div><h1>${esc(coffeeName(b))}</h1><p class="sub">${esc(methodName(b))} · ${esc(fmtDate(b.date, true))}</p></div>${stars(b.rating)}</div>
    <div class="row">
      <a class="btn primary" href="#/new/from/${encodeURIComponent(b.id)}">Brew again</a>
      <a class="btn" href="#/brew/${encodeURIComponent(b.id)}/edit">Edit</a>
      <button class="btn danger" type="button" data-action="delete-brew" data-id="${esc(b.id)}">Delete</button>
    </div>
    <h2>Recipe</h2>
    <dl class="facts">
      ${fact("Dose", fmtG(b.dose))}${fact("Water", fmtG(b.water))}${fact("Ratio", ratio(b.dose, b.water))}
      ${fact("Grind", b.grind)}${fact("Water temp", fmtTemp(b))}${fact("Brew time", fmtTime(b.timeSec))}
    </dl>
    <h2>Coffee</h2>
    <dl class="facts">
      ${fact("Coffee", c.name)}${fact("Roaster", c.roaster)}${fact("Origin", c.origin)}
      ${fact("Roasted", c.roastDate ? fmtDate(c.roastDate) : "")}${fact("Age", daysOffRoast(b))}
    </dl>
    ${c.id ? `<p><a href="#/coffee/${encodeURIComponent(c.id)}">All brews of this coffee</a></p>` : ""}
    <h2>Tasting</h2>
    ${(b.flavours || []).length ? `<p>${b.flavours.map((f) => `<span class="tag">${esc(f)}</span>`).join("")}</p>` : ""}
    ${b.notes ? `<div class="notes">${esc(b.notes)}</div>` : `<p class="muted">No tasting notes.</p>`}`;
}
function notFound(msg) {
  view().innerHTML = `<h1>Not found</h1><p>${esc(msg)}</p><p><a class="btn" href="#/brews">Back to brews</a></p>`;
}

/* ---------------- Brew form (new, edit, brew again) ---------------- */
function renderForm(editId, fromId) {
  const editing = editId ? state.brews.find((x) => x.id === editId) : null;
  if (editId && !editing) return notFound("That brew isn't in this journal.");
  const source = fromId ? state.brews.find((x) => x.id === fromId) : null;
  const last = state.brews[0];
  let b;
  if (editing) b = { ...editing };
  else if (source) b = { coffeeId: source.coffeeId, method: source.method, methodOther: source.methodOther, dose: source.dose, water: source.water,
    grind: source.grind, temp: source.temp, tempUnit: source.tempUnit, timeSec: source.timeSec, date: today() };
  else b = { coffeeId: last?.coffeeId, method: last?.method || "pourover", methodOther: last?.methodOther, tempUnit: last?.tempUnit || "C", date: today() };
  if (b.coffeeId && !state.coffees.has(b.coffeeId)) b.coffeeId = "";

  const coffees = [...state.coffees.values()].sort((a, c) => a.name.localeCompare(c.name));
  const hasCoffees = coffees.length > 0;
  const selected = hasCoffees ? (b.coffeeId || coffees[0].id) : "__new";
  const title = editing ? "Edit brew" : source ? "Brew again" : "Log a brew";
  const flavours = [...new Set([...FLAVOURS, ...(b.flavours || [])])];
  const picked = new Set(b.flavours || []);
  const min = b.timeSec != null ? Math.floor(b.timeSec / 60) : "";
  const sec = b.timeSec != null ? Math.round(b.timeSec % 60) : "";
  const val = (v) => (v == null ? "" : esc(v));

  view().innerHTML = `
    <a class="back" href="${editing ? `#/brew/${encodeURIComponent(editing.id)}` : "#/brews"}">← ${editing ? "Back to this brew" : "All brews"}</a>
    <h1>${title}</h1>
    ${source ? `<p class="sub">Recipe copied from your ${esc(methodName(source))} of ${esc(fmtDate(source.date))}. Change anything, then save.</p>` : `<p class="sub">Only the date, coffee and method are needed. Everything else is up to you.</p>`}
    <form data-form="brew" novalidate>
      <fieldset>
        <legend>Coffee</legend>
        <div class="grid">
          <div class="field"><label for="b-date">Date</label><input id="b-date" name="date" type="date" required value="${val(b.date)}"></div>
          <div class="field" ${hasCoffees ? "" : "hidden"}><label for="b-coffee">Coffee</label>
            <select id="b-coffee" name="coffeeId">${coffees.map((c) => `<option value="${esc(c.id)}"${c.id === selected ? " selected" : ""}>${esc(c.name)}${c.roaster ? ` (${esc(c.roaster)})` : ""}</option>`).join("")}<option value="__new"${selected === "__new" ? " selected" : ""}>New coffee…</option></select>
          </div>
        </div>
        <div id="new-coffee" ${selected === "__new" ? "" : "hidden"}>
          <p class="muted">${hasCoffees ? "A new bag. You'll pick it from the list next time." : "Your first bag. You'll pick it from a list next time."}</p>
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
          <div class="field"><label for="b-method">Method</label><select id="b-method" name="method">${METHODS.map(([v, n]) => `<option value="${v}"${b.method === v ? " selected" : ""}>${n}</option>`).join("")}</select></div>
          <div class="field" id="other-wrap" ${b.method === "other" ? "" : "hidden"}><label for="b-other">Which method?</label><input id="b-other" name="methodOther" value="${val(b.methodOther)}" autocomplete="off" placeholder="e.g. Siphon"></div>
          <div class="field"><label for="b-dose">Dose (g)</label><input id="b-dose" name="dose" type="number" inputmode="decimal" min="0" step="any" value="${val(b.dose)}" aria-describedby="h-dose"><span class="hint after" id="h-dose">Ground coffee</span></div>
          <div class="field"><label for="b-water">Water (g)</label><input id="b-water" name="water" type="number" inputmode="decimal" min="0" step="any" value="${val(b.water)}" aria-describedby="h-water"><span class="hint after" id="h-water">For espresso, the drink's weight</span></div>
          <div class="field"><span class="label-like" id="ratio-label"><strong>Ratio</strong></span><output id="b-ratio" class="ratio" for="b-dose b-water" aria-labelledby="ratio-label" aria-live="polite">${ratio(b.dose, b.water) || "—"}</output></div>
          <div class="field"><label for="b-grind">Grind</label><input id="b-grind" name="grind" value="${val(b.grind)}" autocomplete="off" placeholder="e.g. 18 clicks, medium-fine"></div>
          <div class="field"><label for="b-temp">Water temperature</label>
            <div class="inline"><input id="b-temp" name="temp" type="number" inputmode="decimal" step="any" value="${val(b.temp)}">
            <select name="tempUnit" aria-label="Temperature unit"><option value="C"${b.tempUnit !== "F" ? " selected" : ""}>°C</option><option value="F"${b.tempUnit === "F" ? " selected" : ""}>°F</option></select></div>
          </div>
          <fieldset class="field bare">
            <legend>Brew time</legend>
            <div class="inline">
              <div><label class="hint" for="b-min">Minutes</label><input id="b-min" name="min" type="number" inputmode="numeric" min="0" step="1" value="${min}"></div>
              <div><label class="hint" for="b-sec">Seconds</label><input id="b-sec" name="sec" type="number" inputmode="numeric" min="0" max="59" step="1" value="${sec}"></div>
            </div>
          </fieldset>
        </div>
      </fieldset>

      <fieldset>
        <legend>Tasting</legend>
        <fieldset class="stars bare">
          <legend>Rating</legend>
          ${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="rating" value="${n}"${b.rating === n ? " checked" : ""}><span>${n}<span class="sr"> out of 5</span></span></label>`).join("")}
          <label><input type="radio" name="rating" value=""${!b.rating ? " checked" : ""}><span>None</span></label>
        </fieldset>
        <p id="chips-label" class="label-like chips-label"><strong>Flavours</strong> <span class="hint">Tap to add or remove</span></p>
        <ul class="chips" aria-labelledby="chips-label">${flavours.map((f) => `<li><button type="button" class="chip" aria-pressed="${picked.has(f)}" data-flavour="${esc(f)}">${esc(f)}</button></li>`).join("")}</ul>
        <div class="field"><label for="b-notes">Tasting notes</label><textarea id="b-notes" name="notes" placeholder="What did you notice? What would you change next time?">${esc(b.notes || "")}</textarea></div>
      </fieldset>

      <div id="form-error" class="note" role="alert" hidden></div>
      <div class="actions-bar">
        <button class="btn primary" type="submit">${editing ? "Save changes" : "Save brew"}</button>
        <a class="btn quiet" href="${editing ? `#/brew/${encodeURIComponent(editing.id)}` : "#/brews"}">Cancel</a>
      </div>
    </form>`;
  const form = $("form[data-form=brew]");
  form.dataset.editId = editing?.id || "";
}

function readBrewForm(form) {
  const f = new FormData(form);
  const s = (k) => String(f.get(k) || "").trim();
  const min = num(f.get("min")), sec = num(f.get("sec"));
  return {
    date: s("date"), coffeeId: s("coffeeId") || "__new",
    newCoffee: { name: s("cName"), roaster: s("cRoaster"), origin: s("cOrigin"), roastDate: s("cRoastDate") },
    method: s("method"), methodOther: s("methodOther"),
    dose: num(f.get("dose")), water: num(f.get("water")), grind: s("grind"),
    temp: num(f.get("temp")), tempUnit: s("tempUnit") === "F" ? "F" : "C",
    timeSec: min == null && sec == null ? null : Math.max(0, (min || 0) * 60 + (sec || 0)),
    rating: num(f.get("rating")) || null,
    flavours: [...form.querySelectorAll(".chip[aria-pressed=true]")].map((c) => c.dataset.flavour),
    notes: String(f.get("notes") || "").trim(),
  };
}

async function saveBrew(form) {
  const d = readBrewForm(form);
  const errors = [];
  if (!parseDate(d.date)) errors.push(["b-date", "Add the date you brewed it."]);
  if (d.coffeeId === "__new" && !d.newCoffee.name) errors.push(["c-name", "Name the coffee."]);
  if (d.method === "other" && !d.methodOther) errors.push(["b-other", "Say which method you used."]);
  for (const [id, v] of [["b-dose", d.dose], ["b-water", d.water]]) if (v != null && v <= 0) errors.push([id, "Weights need to be more than 0."]);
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
  let coffeeId = d.coffeeId;
  const newCoffee = coffeeId === "__new" ? { id: uid(), ...d.newCoffee, createdAt: now, updatedAt: now } : null;
  if (newCoffee) coffeeId = newCoffee.id;
  const editId = form.dataset.editId;
  const prev = editId ? state.brews.find((x) => x.id === editId) : null;
  const brew = {
    id: prev?.id || uid(), date: d.date, coffeeId, method: d.method, methodOther: d.method === "other" ? d.methodOther : "",
    dose: d.dose, water: d.water, grind: d.grind, temp: d.temp, tempUnit: d.tempUnit, timeSec: d.timeSec,
    rating: d.rating, flavours: d.flavours, notes: d.notes, createdAt: prev?.createdAt || now, updatedAt: now,
  };
  try {
    await db.putMany(newCoffee ? [newCoffee] : [], [brew]);
  } catch (e) {
    box.innerHTML = `<p><strong>Couldn't save.</strong> ${esc(e.message || e)}</p>`; box.hidden = false; return;
  }
  if (newCoffee) state.coffees.set(newCoffee.id, newCoffee);
  state.brews = [...state.brews.filter((x) => x.id !== brew.id), brew].sort(byNewest);
  await touched();
  toast(prev ? "Changes saved" : "Brew saved");
  go(`#/brew/${encodeURIComponent(brew.id)}`);
}

/* ---------------- Coffees ---------------- */
function coffeeStats() {
  const map = new Map([...state.coffees.keys()].map((id) => [id, []]));
  state.brews.forEach((b) => { if (map.has(b.coffeeId)) map.get(b.coffeeId).push(b); });
  return map;
}
function renderCoffees() {
  const stats = coffeeStats();
  const list = [...state.coffees.values()].sort((a, b) => {
    const la = stats.get(a.id)[0]?.date || "", lb = stats.get(b.id)[0]?.date || "";
    return lb.localeCompare(la) || a.name.localeCompare(b.name);
  });
  view().innerHTML = `
    <div class="head"><div><h1>Coffees</h1><p class="sub">Each bag you've logged, with its brews and average rating.</p></div></div>
    ${list.length ? `<ul class="list">${list.map((c) => {
      const brews = stats.get(c.id), avg = avgRating(brews);
      return `<li class="card coffee"><div>
        <h3><a href="#/coffee/${encodeURIComponent(c.id)}">${esc(c.name)}</a></h3>
        <p class="meta">${esc([c.roaster, c.origin].filter(Boolean).join(" · ") || "No roaster or origin yet")}</p>
        <p class="meta">${brews.length} brew${brews.length === 1 ? "" : "s"}${brews[0] ? ` · last ${esc(fmtDate(brews[0].date))}` : ""}</p>
      </div><div class="side">${avg ? `${stars(Math.round(avg))}<span class="avg">avg ${avg.toFixed(1)}</span>` : `<span class="score muted">Not rated</span>`}</div></li>`;
    }).join("")}</ul>` : `<div class="empty"><p><strong>No coffees yet.</strong></p><p>Add one when you log your first brew.</p><a class="btn primary" href="#/new">Log a brew</a></div>`}`;
}
function renderCoffee(id) {
  const c = state.coffees.get(id);
  if (!c) return notFound("That coffee isn't in this journal.");
  const brews = state.brews.filter((b) => b.coffeeId === id), avg = avgRating(brews);
  const fact = (label, value) => value ? `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>` : "";
  view().innerHTML = `
    <a class="back" href="#/coffees">← All coffees</a>
    <div class="head"><div><h1>${esc(c.name)}</h1><p class="sub">${esc([c.roaster, c.origin].filter(Boolean).join(" · "))}</p></div></div>
    <div class="row">
      <a class="btn primary" href="${brews[0] ? `#/new/from/${encodeURIComponent(brews[0].id)}` : "#/new"}">${brews[0] ? "Brew again" : "Log a brew"}</a>
      <a class="btn" href="#/coffee/${encodeURIComponent(c.id)}/edit">Edit coffee</a>
    </div>
    <h2>Bag</h2>
    <dl class="facts">
      ${fact("Roaster", c.roaster)}${fact("Origin", c.origin)}${fact("Roasted", c.roastDate ? fmtDate(c.roastDate) : "")}
      <div><dt>Brews</dt><dd>${brews.length}</dd></div>
      <div><dt>Average</dt><dd>${avg ? `${avg.toFixed(1)} of 5` : "Not rated"}</dd></div>
    </dl>
    <h2>Brews</h2>
    ${brews.length ? `<ul class="list">${brews.map(brewCard).join("")}</ul>` : `<p class="muted">No brews of this coffee yet.</p>`}`;
}
function renderCoffeeForm(id) {
  const c = state.coffees.get(id);
  if (!c) return notFound("That coffee isn't in this journal.");
  const count = state.brews.filter((b) => b.coffeeId === id).length;
  view().innerHTML = `
    <a class="back" href="#/coffee/${encodeURIComponent(c.id)}">← Back to this coffee</a>
    <h1>Edit coffee</h1>
    <form data-form="coffee" data-id="${esc(c.id)}" novalidate>
      <fieldset><legend>Bag</legend><div class="grid">
        <div class="field"><label for="e-name">Coffee name</label><input id="e-name" name="name" required value="${esc(c.name)}" autocomplete="off"></div>
        <div class="field"><label for="e-roaster">Roaster</label><input id="e-roaster" name="roaster" value="${esc(c.roaster)}" autocomplete="off"></div>
        <div class="field"><label for="e-origin">Origin</label><input id="e-origin" name="origin" value="${esc(c.origin)}" autocomplete="off"></div>
        <div class="field"><label for="e-roast">Roast date</label><input id="e-roast" name="roastDate" type="date" value="${esc(c.roastDate)}"></div>
      </div></fieldset>
      <div id="form-error" class="note" role="alert" hidden></div>
      <div class="actions-bar">
        <button class="btn primary" type="submit">Save changes</button>
        <a class="btn quiet" href="#/coffee/${encodeURIComponent(c.id)}">Cancel</a>
      </div>
    </form>
    <h2>Remove</h2>
    ${count ? `<p class="muted">This coffee has ${count} brew${count === 1 ? "" : "s"}. Delete ${count === 1 ? "it" : "them"} first to remove the coffee.</p>`
      : `<button class="btn danger" type="button" data-action="delete-coffee" data-id="${esc(c.id)}">Delete this coffee</button>`}`;
}
async function saveCoffee(form) {
  const f = new FormData(form), s = (k) => String(f.get(k) || "").trim();
  const name = s("name");
  if (!name) {
    const box = $("#form-error"); box.innerHTML = `<p><a href="#e-name" data-focus="e-name">Name the coffee.</a></p>`; box.hidden = false;
    $("#e-name").setAttribute("aria-invalid", "true"); $("#e-name").focus(); return;
  }
  const c = { ...state.coffees.get(form.dataset.id), name, roaster: s("roaster"), origin: s("origin"), roastDate: s("roastDate"), updatedAt: Date.now() };
  await db.put("coffees", c);
  state.coffees.set(c.id, c);
  await touched();
  toast("Coffee saved");
  go(`#/coffee/${encodeURIComponent(c.id)}`);
}

/* ---------------- Backup, export, import ---------------- */
function renderData() {
  const nb = state.brews.length, nc = state.coffees.size;
  view().innerHTML = `
    <h1>Backup &amp; privacy</h1>
    <p class="sub">Your journal is kept only in this browser, on this device. There's no account and no cloud copy, and nothing is ever sent anywhere.</p>
    <div class="panel">
      <h3>Where your brews are</h3>
      <ul class="status-list">
        <li>${nb} brew${nb === 1 ? "" : "s"} and ${nc} coffee${nc === 1 ? "" : "s"} in this browser.</li>
        <li>Last backup: <strong>${state.meta.lastExportAt ? esc(new Date(state.meta.lastExportAt).toLocaleString()) : "never"}</strong>.</li>
        <li id="persist-status">Checking whether this browser will keep your journal…</li>
        <li>${isInstalled() ? "Opened from your Home Screen." : "Opened in a browser tab. Adding it to your Home Screen helps it stay put."}</li>
      </ul>
      <p>Browsers can clear a site's storage: when you clear browsing data, when you use a private window, or when the device runs short of space. <strong>Safari on iPhone and iPad can remove it from a site you haven't opened for a few weeks</strong>, unless you've added the site to your Home Screen. So save a backup now and then, and keep it somewhere safe, such as Files or iCloud Drive.</p>
    </div>

    <h2>Back up</h2>
    <div class="panel">
      <h3>Full backup (JSON)</h3>
      <p>Everything in your journal. Import it here, in this or another browser, to get it all back.</p>
      <div class="row"><button class="btn primary" type="button" data-action="export-json"${nb + nc ? "" : " disabled"}>Save backup</button>
      <button class="btn" type="button" data-action="share-json" hidden>Share backup…</button></div>
    </div>
    <div class="panel">
      <h3>Spreadsheet (CSV)</h3>
      <p>One row per brew, for Numbers, Excel or Google Sheets. It can't be imported back, so keep a JSON backup too.</p>
      <div class="row"><button class="btn" type="button" data-action="export-csv"${nb ? "" : " disabled"}>Save CSV</button></div>
    </div>

    <h2>Restore</h2>
    <div class="panel">
      <h3>Import a backup</h3>
      <p>Choose a Coffee Journal backup (.json). Brews and coffees in it are added to this journal. Any with the same ID as one already here are replaced by the backup's copy. Nothing else changes.</p>
      <div class="row"><span class="btn file-btn"><label for="import-file" class="file-label">Choose backup file…</label><input id="import-file" type="file" accept=".json,application/json"></span></div>
    </div>

    <h2>Install</h2>
    <div class="panel">
      <p><strong>iPhone and iPad:</strong> in Safari, tap the Share button, then <strong>Add to Home Screen</strong>.</p>
      <p><strong>Android:</strong> in Chrome, open the ⋮ menu and choose <strong>Add to Home screen</strong> or <strong>Install app</strong>.</p>
      <p>Once installed, it opens like an app and works without a connection.</p>
    </div>

    <h2>Start over</h2>
    <div class="panel">
      <p>Delete every brew and coffee from this browser. This can't be undone, so save a backup first.</p>
      <div class="row"><button class="btn danger" type="button" data-action="clear-all"${nb + nc ? "" : " disabled"}>Delete everything…</button></div>
    </div>

    <footer class="small"><p>Coffee Journal is a small experiment by Gabriel Webb. It has no analytics, no ads and no third-party code. <a href="privacy.html">Privacy note</a> · <a href="../">gabrielwebb.github.io</a></p></footer>`;
  const share = $("[data-action=share-json]");
  if (nb + nc && navigator.canShare?.({ files: [new File(["{}"], "test.json", { type: "application/json" })] })) share.hidden = false;
  const status = $("#persist-status");
  if (navigator.storage?.persisted) {
    navigator.storage.persisted().then((p) => {
      status.textContent = p
        ? "This browser has agreed to keep your journal unless you clear it yourself."
        : "This browser hasn't promised to keep your journal, so backups matter.";
    }).catch(() => { status.textContent = "This browser doesn't say how long it keeps site data, so backups matter."; });
  } else status.textContent = "This browser doesn't say how long it keeps site data, so backups matter.";
}

function stamp() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function backupBlob() {
  const data = {
    format: BACKUP_FORMAT, version: 1, exportedAt: new Date().toISOString(),
    coffees: [...state.coffees.values()], brews: state.brews,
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
function exportCSV() {
  const head = ["date", "coffee", "roaster", "origin", "roast_date", "method", "dose_g", "water_g", "ratio", "grind", "water_temp", "temp_unit", "brew_time", "rating", "flavours", "notes"];
  const rows = state.brews.map((b) => {
    const c = coffeeOf(b) || {};
    return [[b.date], [c.name, 1], [c.roaster, 1], [c.origin, 1], [c.roastDate], [methodName(b), 1], [b.dose], [b.water], [ratio(b.dose, b.water)],
      [b.grind, 1], [b.temp], [b.temp != null ? b.tempUnit : ""], [fmtTime(b.timeSec)], [b.rating], [(b.flavours || []).join("; "), 1], [b.notes, 1]]
      .map(([v, t]) => csvCell(v, t)).join(",");
  });
  download(new Blob(["﻿" + [head.join(","), ...rows].join("\r\n")], { type: "text/csv" }), `coffee-journal-${stamp()}.csv`);
  toast("CSV saved");
}

const str = (v, max = 2000) => (typeof v === "string" ? v.slice(0, max) : v == null ? "" : String(v).slice(0, max));
const numOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : num(v));
function cleanCoffee(c) {
  if (!c || typeof c !== "object" || !c.id) return null;
  return { id: str(c.id, 100), name: str(c.name, 200) || "Unnamed coffee", roaster: str(c.roaster, 200), origin: str(c.origin, 200),
    roastDate: parseDate(c.roastDate) ? c.roastDate : "", createdAt: numOrNull(c.createdAt) || Date.now(), updatedAt: numOrNull(c.updatedAt) || Date.now() };
}
function cleanBrew(b) {
  if (!b || typeof b !== "object" || !b.id || !parseDate(b.date)) return null;
  const rating = numOrNull(b.rating);
  return {
    id: str(b.id, 100), date: b.date, coffeeId: str(b.coffeeId, 100),
    method: METHODS.some((m) => m[0] === b.method) ? b.method : "other", methodOther: str(b.methodOther, 100),
    dose: numOrNull(b.dose), water: numOrNull(b.water), grind: str(b.grind, 200), temp: numOrNull(b.temp), tempUnit: b.tempUnit === "F" ? "F" : "C",
    timeSec: numOrNull(b.timeSec), rating: rating >= 1 && rating <= 5 ? Math.round(rating) : null,
    flavours: Array.isArray(b.flavours) ? b.flavours.map((f) => str(f, 60)).filter(Boolean).slice(0, 40) : [],
    notes: str(b.notes, 10000), createdAt: numOrNull(b.createdAt) || Date.now(), updatedAt: numOrNull(b.updatedAt) || Date.now(),
  };
}
async function importFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast("That file isn't a backup this journal can read."); return; }
  if (!data || data.format !== BACKUP_FORMAT || !Array.isArray(data.brews) || !Array.isArray(data.coffees)) {
    toast("That file isn't a Coffee Journal backup."); return;
  }
  const coffees = data.coffees.map(cleanCoffee).filter(Boolean);
  const brews = data.brews.map(cleanBrew).filter(Boolean);
  const skipped = data.brews.length + data.coffees.length - brews.length - coffees.length;
  const replacing = brews.filter((b) => state.brews.some((x) => x.id === b.id)).length;
  const msg = `Import ${brews.length} brew${brews.length === 1 ? "" : "s"} and ${coffees.length} coffee${coffees.length === 1 ? "" : "s"} from this backup?` +
    (replacing ? `\n\n${replacing} brew${replacing === 1 ? " is" : "s are"} already here and will be replaced by the backup's copy.` : "") +
    (skipped ? `\n\n${skipped} unreadable entr${skipped === 1 ? "y" : "ies"} will be skipped.` : "");
  if (!confirm(msg)) return;
  try { await db.putMany(coffees, brews); } catch (e) { toast(`Couldn't import: ${e.message || e}`); return; }
  await load();
  await touched();
  if (!state.meta.lastExportAt) await markExported(); // the backup file is itself a backup
  toast(`Imported ${brews.length} brew${brews.length === 1 ? "" : "s"}`);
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
  else if (action === "clear-filters") { ui.q = ui.coffee = ui.method = ""; render.focus = false; render(); $("#f-q")?.focus(); }
  else if (action === "delete-brew") {
    const b = state.brews.find((x) => x.id === btn.dataset.id);
    if (!b || !confirm(`Delete this brew of ${coffeeName(b)} from ${fmtDate(b.date)}? This can't be undone.`)) return;
    await db.del("brews", b.id);
    state.brews = state.brews.filter((x) => x.id !== b.id);
    await touched(); toast("Brew deleted"); go("#/brews");
  } else if (action === "delete-coffee") {
    const c = state.coffees.get(btn.dataset.id);
    if (!c || state.brews.some((b) => b.coffeeId === c.id) || !confirm(`Delete ${c.name}? This can't be undone.`)) return;
    await db.del("coffees", c.id);
    state.coffees.delete(c.id);
    await touched(); toast("Coffee deleted"); go("#/coffees");
  } else if (action === "clear-all") {
    const nb = state.brews.length;
    if (!confirm(`Delete all ${nb} brew${nb === 1 ? "" : "s"} and ${state.coffees.size} coffee${state.coffees.size === 1 ? "" : "s"} from this browser?\n\nThis can't be undone. If you might want them later, cancel and save a backup first.`)) return;
    await db.clearAll();
    await load();
    ui.q = ui.coffee = ui.method = "";
    toast("Journal cleared");
    render.focus = false; render();
  }
});
document.addEventListener("input", (e) => {
  const form = e.target.form;
  if (form?.dataset.form === "filters") {
    ui[e.target.name] = e.target.value;
    renderResults();
  } else if (form?.dataset.form === "brew" && (e.target.name === "dose" || e.target.name === "water")) {
    $("#b-ratio").textContent = ratio(num(form.dose.value), num(form.water.value)) || "—";
  }
});
document.addEventListener("change", (e) => {
  const form = e.target.form;
  if (form?.dataset.form === "filters") { ui[e.target.name] = e.target.value; renderResults(); }
  if (e.target.id === "b-coffee") {
    const isNew = e.target.value === "__new";
    $("#new-coffee").hidden = !isNew;
    if (isNew) $("#c-name").focus();
  }
  if (e.target.id === "b-method") {
    $("#other-wrap").hidden = e.target.value !== "other";
    if (e.target.value === "other") $("#b-other").focus();
  }
  if (e.target.id === "import-file" && e.target.files[0]) { importFile(e.target.files[0]); e.target.value = ""; }
});
document.addEventListener("submit", (e) => {
  const form = e.target;
  if (form.dataset.form === "filters") { e.preventDefault(); return; }
  if (form.dataset.form === "brew") { e.preventDefault(); saveBrew(form); }
  if (form.dataset.form === "coffee") { e.preventDefault(); saveCoffee(form); }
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
