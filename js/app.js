// UI layer: routing, rendering and event wiring. All state lives in Store.
import { Store, MAX_RATING } from "./store.js";
import { glassSVG } from "./glasses.js";
import { mainIngredients, cocktailMatchesQuery, unlockRanking, formatAmount, normalizeName } from "./matching.js";

// ------------------------------------------------------------------ helpers
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const time = (d) => (d ? new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—");
const dateTime = (d) => (d ? new Date(d).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const stars = (n) => "★".repeat(n);
const starsLabel = (n) => (n ? `${n} star${n === 1 ? "" : "s"}` : "No stars");
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

let store;
const ui = {
  view: null,
  menu: { q: "", category: "all", rating: "all" },
  inventory: { q: "", category: "all", show: "all" },
  importMessage: "",
};

const ingName = (id) => store.index.ingredientById.get(id)?.name ?? id;
const ingRecipeName = (id) => store.index.ingredientById.get(id)?.recipeName ?? id;

// ------------------------------------------------------------------ boot
async function boot() {
  try {
    const res = await fetch("data/catalogue.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`catalogue ${res.status}`);
    const catalogue = await res.json();
    store = new Store({ catalogue });
  } catch (err) {
    $("#main").innerHTML = `<div class="loading-screen error">Couldn't load the recipe catalogue. ${h(err.message)}</div>`;
    return;
  }
  store.addEventListener("change", onStoreChange);
  store.addEventListener("toast", (e) => toast(e.detail.message, e.detail.tone));
  window.addEventListener("hashchange", route);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !store.snapshot.loadedAt) return;
    if (Date.now() - store.snapshot.loadedAt.getTime() > 30_000 && !["saving", "loading"].includes(store.sync.status)) store.load({ quiet: true });
  });
  window.addEventListener("beforeunload", (e) => {
    if (store.connected && (store.dirtyCount || store.sync.status === "saving")) { e.preventDefault(); e.returnValue = ""; }
  });
  $("#recipeDialog").addEventListener("close", () => {
    if (location.hash.startsWith("#/cocktail/")) history.replaceState(null, "", baseHash());
  });
  $("#recipeDialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  route();
  renderSync();
  await store.restore();
}

// ------------------------------------------------------------------ routing
function route() {
  const [, view = "menu", arg] = (location.hash || "#/menu").match(/^#\/?([^/]*)\/?(.*)$/) || [];
  if (view === "cocktail") {
    if (!ui.view) renderView("menu");
    openRecipe(decodeURIComponent(arg));
    return;
  }
  const dlg = $("#recipeDialog");
  if (dlg.open) dlg.close();
  if (view === "ingredient" && store.index.ingredientById.has(decodeURIComponent(arg))) {
    renderView("ingredient", decodeURIComponent(arg));
    return;
  }
  renderView(["menu", "inventory", "settings"].includes(view) ? view : "menu");
}

/** Hash of the page under the recipe dialog. */
const baseHash = () => (ui.view === "ingredient" ? `#/ingredient/${encodeURIComponent(ui.viewArg)}` : `#/${ui.view || "menu"}`);

function renderView(view, arg = null) {
  const changed = ui.view !== view || ui.viewArg !== arg;
  ui.view = view;
  ui.viewArg = arg;
  const navFor = view === "ingredient" ? "inventory" : view;
  $$("[data-nav]").forEach((a) => a.toggleAttribute("aria-current", a.dataset.nav === navFor));
  const main = $("#main");
  ({ menu: renderMenu, inventory: renderInventory, settings: renderSettings, ingredient: renderIngredient })[view](main);
  if (changed) { window.scrollTo({ top: 0 }); main.focus({ preventScroll: true }); }
  const title = view === "ingredient" ? ingName(arg) : { menu: "Menu", inventory: "Inventory", settings: "Settings" }[view];
  document.title = `${title} — Home Cocktail Book`;
}

function onStoreChange(e) {
  renderSync();
  const reason = e.detail.reason;
  if (store.conflict && !$("#conflictDialog").open) openConflict();
  if (ui.view === "menu") updateMenu();
  if (ui.view === "inventory") (reason === "edit" ? updateInventoryLight() : updateInventory());
  if (ui.view === "settings") updateSettings();
  if (ui.view === "ingredient") (reason === "edit" ? updateIngredientLight() : updateIngredient());
  if ($("#recipeDialog").open) refreshRecipe();
}

// ------------------------------------------------------------------ sync pill
const SYNC_LABEL = {
  loading: () => "Loading…",
  saving: () => "Saving…",
  saved: () => `Saved ${time(store.sync.at)}`,
  synced: () => "Synced",
  pending: () => `Unsaved · ${store.dirtyCount}`,
  local: () => `Local changes · ${store.dirtyCount}`,
  readonly: () => "Read-only",
  missing: () => "No file on GitHub",
  error: () => "Sync error",
  conflict: () => "Needs attention",
};
function renderSync() {
  const pill = $("#syncPill");
  const status = store?.sync.status || "loading";
  pill.dataset.status = status;
  $(".sync-label", pill).textContent = (SYNC_LABEL[status] || (() => status))();
  pill.title = store?.sync.message || ({ readonly: "Browsing only. Connect GitHub in Settings to change the shared inventory.", local: "Changes are saved in this browser only. Connect GitHub to share them." }[status] || "Open sync settings");
}

// ------------------------------------------------------------------ shared bits
function statusChip(c, r, { long = false } = {}) {
  if (r.status === "pending") return `<span class="chip chip-pending">Recipe to confirm</span>`;
  if (r.status === "available") return `<span class="chip chip-ok"><span class="chip-dot"></span>Ready to make</span>`;
  const names = r.missingRequired.map(ingName);
  const text = long || names.length === 1 ? `Missing: ${names.join(", ")}` : `Missing: ${names[0]} +${names.length - 1}`;
  return `<span class="chip chip-missing" title="${h(names.join(", "))}">${h(text)}</span>`;
}

function visual(c, size = "card") {
  if (c.image) return `<img class="photo photo-${size}" src="${h(c.image)}" alt="${h(c.name)}" loading="lazy">`;
  return glassSVG(c.glass, c.color, { pending: c.status === "pending", cream: c.ingredients.some((l) => l.ingredient === "cream"), title: `${c.name}, served in a ${store.catalogue.glasses[c.glass] || "glass"}` });
}

function counts() {
  const n = { available: 0, missing: 0, pending: 0 };
  for (const r of store.results.values()) n[r.status]++;
  return n;
}

function readOnlyNotice() {
  if (store.connected) return "";
  return `<div class="notice">
    <p><strong>Browsing mode.</strong> Changes you make here stay in this browser until you
    <a href="#/settings">connect GitHub</a> — then they're shared across your devices.</p></div>`;
}

// ------------------------------------------------------------------ MENU
function renderMenu(main) {
  const cats = store.catalogue.categories;
  main.innerHTML = `
  <section class="view view-menu">
    <div class="hero">
      <p class="eyebrow">Tonight's menu</p>
      <h1 class="display">The Cocktail List</h1>
      <p class="hero-sub" id="menuSummary"></p>
    </div>
    <div class="toolbar" role="search">
      <label class="field field-search"><span class="sr-only">Search cocktails</span>
        <input type="search" id="menuSearch" placeholder="Search by name or ingredient — try “Kahlúa”" value="${h(ui.menu.q)}" autocomplete="off"></label>
      <label class="field field-select"><span class="sr-only">Category</span>
        <select id="menuCategory"><option value="all">All categories</option>
          ${cats.map((c) => `<option ${ui.menu.category === c ? "selected" : ""}>${h(c)}</option>`).join("")}</select></label>
      <label class="field field-select field-rating"><span class="sr-only">Rating</span>
        <select id="menuRating">
          ${RATING_FILTERS.map(([v, l]) => `<option value="${v}" ${ui.menu.rating === v ? "selected" : ""}>${h(l)}</option>`).join("")}
        </select></label>
    </div>
    <div id="menuList" class="menu-list"></div>
  </section>`;
  $("#menuSearch").addEventListener("input", debounce((e) => { ui.menu.q = e.target.value; updateMenu(); }, 120));
  $("#menuCategory").addEventListener("change", (e) => { ui.menu.category = e.target.value; updateMenu(); });
  $("#menuRating").addEventListener("change", (e) => { ui.menu.rating = e.target.value; updateMenu(); });
  updateMenu();
}

// "all" keeps the usual grouped menu; any other choice shows one flat list.
const RATING_FILTERS = [
  ["all", "Any rating"],
  ["rated", "Rated, best first"],
  ...Array.from({ length: MAX_RATING }, (_, i) => MAX_RATING - i).map((n) => [String(n), `${stars(n)} ${starsLabel(n).toLowerCase()}`]),
  ["0", "No stars"],
];
function ratingMatches(c, filter) {
  const r = store.rating(c.id);
  if (filter === "all") return true;
  if (filter === "rated") return r > 0;
  return r === Number(filter);
}

function updateMenu() {
  const list = $("#menuList");
  if (!list) return;
  const n = counts();
  $("#menuSummary").innerHTML = `<span class="big">${n.available}</span> of ${n.available + n.missing} cocktails ready to make with what's on the shelf · <span class="made-mark">★</span> ${store.ratedCount} rated${n.pending ? ` · ${n.pending} recipes to confirm` : ""}`;
  const { q, category, rating } = ui.menu;
  const catOrder = new Map(store.catalogue.categories.map((c, i) => [c, i]));
  const pos = new Map(store.catalogue.cocktails.map((c, i) => [c.id, i]));
  const matches = store.catalogue.cocktails.filter((c) =>
    (category === "all" || c.category === category) && ratingMatches(c, rating) && cocktailMatchesQuery(c, q, store.index));
  const section = (title, items, extraClass = "") => `<section class="menu-section ${extraClass}">
      <header class="section-head"><h2>${h(title)}</h2><span class="rule" aria-hidden="true"></span><span class="count">${items.length}</span></header>
      <div class="cards">${items.map((c) => card(c)).join("")}</div></section>`;

  let html = "";
  if (rating !== "all") {
    // Filtering by rating: no groups, one flat list. Best rated first, then ready to make, then menu order.
    const ready = (c) => (store.results.get(c.id).status === "available" ? 0 : 1);
    const flat = [...matches].sort((a, b) => store.rating(b.id) - store.rating(a.id) || ready(a) - ready(b)
      || catOrder.get(a.category) - catOrder.get(b.category) || pos.get(a.id) - pos.get(b.id));
    const title = RATING_FILTERS.find(([v]) => v === rating)?.[1] || "Rated";
    list.innerHTML = flat.length
      ? `<section class="menu-section menu-section-flat"><header class="section-head"><h2>${h(title)}</h2><span class="rule" aria-hidden="true"></span><span class="count">${flat.length}</span></header>
        <div class="cards">${flat.map((c) => card(c)).join("")}</div></section>`
      : emptyMenu();
    wireClearMenu();
    return;
  }
  // Ready to make: grouped by category, on top.
  for (const cat of store.catalogue.categories) {
    const items = matches.filter((c) => c.category === cat && store.results.get(c.id).status === "available");
    if (items.length) html += section(cat, items);
  }
  // Not makeable right now (missing ingredients, then recipes still to record): greyed, at the bottom.
  // Same order as the menu above: by category, then family, so similar drinks stay together.
  const unavailable = matches
    .filter((c) => store.results.get(c.id).status !== "available")
    .sort((a, b) => catOrder.get(a.category) - catOrder.get(b.category) || pos.get(a.id) - pos.get(b.id));
  if (unavailable.length) html += section("Not available right now", unavailable, "menu-section-unavailable");
  list.innerHTML = html || emptyMenu();
  wireClearMenu();
}

const emptyMenu = () => `<p class="empty">No cocktails match. <button type="button" class="link" id="clearMenu">Clear filters</button></p>`;
function wireClearMenu() {
  $("#clearMenu")?.addEventListener("click", () => { Object.assign(ui.menu, { q: "", category: "all", rating: "all" }); renderMenu($("#main")); });
}

function card(c, note = "") {
  const r = store.results.get(c.id);
  const mains = c.status === "pending" ? ["Recipe not yet recorded"] : mainIngredients(c, store.index);
  return `<a class="card status-${r.status}" href="#/cocktail/${h(c.id)}">
    ${store.rating(c.id) ? `<span class="made-badge rating-${store.rating(c.id)}" title="${starsLabel(store.rating(c.id))}" aria-label="${starsLabel(store.rating(c.id))}">${stars(store.rating(c.id))}</span>` : ""}
    <div class="card-visual">${visual(c)}</div>
    <div class="card-body">
      <p class="card-cat">${h(c.category)}${note ? ` <span class="tag-opt">${h(note)}</span>` : ""}</p>
      <h3 class="card-title">${h(c.name)}</h3>
      <p class="card-ings">${mains.map(h).join(" <span class=\"sep\">·</span> ")}</p>
      <div class="card-foot">${statusChip(c, r)}</div>
    </div></a>`;
}

// ------------------------------------------------------------------ RECIPE DIALOG
let openRecipeId = null;
function openRecipe(id) {
  const c = store.index.cocktailById.get(id);
  if (!c) { toast("That cocktail isn't in the book.", "warn"); history.replaceState(null, "", baseHash()); return; }
  openRecipeId = id;
  refreshRecipe();
  const dlg = $("#recipeDialog");
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
}

function bottleNote(ingId) {
  const stocks = store.index.stockByIngredient.get(ingId) || [];
  const have = stocks.filter((s) => store.value(s.id).available);
  if (have.length) return `<span class="have">✓ ${h(have.map((s) => s.name.split(" — ")[0]).join(", "))}</span>`;
  return `<span class="lack">Not in stock</span>`;
}

function refreshRecipe() {
  const c = store.index.cocktailById.get(openRecipeId);
  if (!c) return;
  const r = store.results.get(c.id);
  const dlg = $("#recipeDialog");
  // Garnishes are listed with the ingredients, after the liquids.
  const lines = [...c.ingredients.filter((l) => l.role !== "garnish"), ...c.ingredients.filter((l) => l.role === "garnish")];
  const meta = [store.catalogue.glasses[c.glass], c.technique, c.ice && `Ice: ${c.ice}`].filter(Boolean).map(h).join(" <span class=\"sep\">·</span> ");

  dlg.innerHTML = `
  <article class="recipe">
    <form method="dialog" class="recipe-close"><button class="icon-btn" aria-label="Close recipe">✕</button></form>
    <header class="recipe-head">
      <div class="recipe-visual">${visual(c, "large")}</div>
      <div class="recipe-title">
        <p class="eyebrow">${h(c.category)}</p>
        <h2 id="recipeTitle" class="display">${h(c.name)}</h2>
        <p class="recipe-meta">${meta}</p>
        <div class="recipe-status">${statusChip(c, r, { long: true })}
          ${ratingControl(c)}
        </div>
      </div>
    </header>
    ${c.description ? `<p class="recipe-desc">${h(c.description)}</p>` : ""}
    ${c.status === "pending" ? `<p class="banner banner-pending"><strong>Recipe to confirm.</strong> This cocktail is on the agreed list, but its recipe hasn't been recorded. Add it to <code>data/catalogue.json</code> to include it in availability.</p>` : ""}
    ${c.status !== "pending" ? `
    <div class="recipe-body">
      <section class="recipe-block">
        <h3>Ingredients</h3>
        <table class="spec"><tbody>
          ${lines.map((l) => `<tr class="${store.available.has(l.ingredient) ? "in" : "out"}${l.role === "garnish" ? " is-garnish" : ""}">
            <td class="amt">${l.role === "garnish" ? "" : h(formatAmount(l))}</td>
            <td class="ing"><a class="ing-link" href="#/ingredient/${h(l.ingredient)}">${h(l.label || ingRecipeName(l.ingredient))}</a>${l.role === "optional" ? ` <span class="tag-opt">optional</span>` : ""}${l.role === "garnish" ? ` <span class="tag-opt">garnish</span>` : ""}</td>
            <td class="stock">${bottleNote(l.ingredient)}</td></tr>`).join("")}
        </tbody></table>
      </section>
      <section class="recipe-block">
        <h3>Method</h3>
        <ol class="method">${c.method.map((s) => `<li>${h(s)}</li>`).join("")}</ol>
      </section>
      <section class="recipe-block recipe-side">
        <h3>Glassware</h3>
        <p>${h(store.catalogue.glasses[c.glass] || "—")}</p>
        ${c.notes ? `<h3>Notes</h3><p class="notes">${h(c.notes)}</p>` : ""}
      </section>
    </div>` : ""}
  </article>`;
  $$("[data-rate]", dlg).forEach((b) => b.addEventListener("click", () => {
    const n = Number(b.dataset.rate);
    // Clicking the current rating again removes it.
    const next = n === store.rating(c.id) ? 0 : n;
    if (store.setRating(c.id, next)) toast(next ? `${stars(next)} ${c.name}: ${starsLabel(next).toLowerCase()}.` : `${c.name}: rating removed.`);
  }));
}

/** Star rating in the recipe: buttons for the admin, read-only stars for everyone else. */
function ratingControl(c) {
  const r = store.rating(c.id);
  if (!store.canRate) {
    if (!r) return "";
    return `<span class="rating rating-readonly" id="ratingStars" title="${starsLabel(r)}" aria-label="Rating: ${starsLabel(r)}">${
      Array.from({ length: MAX_RATING }, (_, i) => `<span class="star${i < r ? " on" : ""}" aria-hidden="true">${i < r ? "★" : "☆"}</span>`).join("")}</span>`;
  }
  return `<span class="rating" id="ratingStars" role="group" aria-label="Rating: ${starsLabel(r)}">${
    Array.from({ length: MAX_RATING }, (_, i) => i + 1).map((n) => `<button type="button" class="star${n <= r ? " on" : ""}" data-rate="${n}"
      aria-pressed="${n === r}" title="${n === r ? "Remove rating" : starsLabel(n)}" aria-label="${n === r ? `Remove rating (${starsLabel(n).toLowerCase()})` : starsLabel(n)}">${n <= r ? "★" : "☆"}</button>`).join("")}${
    r ? `<button type="button" class="rating-clear" data-rate="${r}" title="Remove rating">Clear</button>` : ""}</span>`;
}

// ------------------------------------------------------------------ INVENTORY
function renderInventory(main) {
  const cats = [...new Set(store.catalogue.stockItems.map((s) => s.category))];
  main.innerHTML = `
  <section class="view view-inventory">
    <div class="page-head">
      <p class="eyebrow">The back bar</p>
      <h1 class="display">Inventory</h1>
      <p class="page-sub" id="invSummary"></p>
    </div>
    <div id="invNotices"></div>
    <div class="toolbar" role="search">
      <label class="field field-search"><span class="sr-only">Search ingredients</span>
        <input type="search" id="invSearch" placeholder="Search bottles and ingredients" value="${h(ui.inventory.q)}" autocomplete="off"></label>
      <label class="field field-select"><span class="sr-only">Category</span>
        <select id="invCat"><option value="all">All categories</option>${cats.map((c) => `<option ${ui.inventory.category === c ? "selected" : ""}>${h(c)}</option>`).join("")}</select></label>
      <label class="field field-select"><span class="sr-only">Show</span>
        <select id="invShow">
          ${[["all", "All items"], ["available", "Available"], ["unavailable", "Unavailable"]]
            .map(([v, l]) => `<option value="${v}" ${ui.inventory.show === v ? "selected" : ""}>${l}</option>`).join("")}
        </select></label>
    </div>
    <div class="inv-layout">
      <div class="inv-lists" id="invLists"></div>
      <aside class="inv-aside" id="invAside" aria-label="What you can make"></aside>
    </div>
  </section>`;
  $("#invSearch").addEventListener("input", debounce((e) => { ui.inventory.q = e.target.value; updateInventory(); }, 120));
  $("#invCat").addEventListener("change", (e) => { ui.inventory.category = e.target.value; updateInventory(); });
  $("#invShow").addEventListener("change", (e) => { ui.inventory.show = e.target.value; updateInventory(); });

  wireInvRows($("#invLists"));
  updateInventory();
}

/** Toggle / quantity handling for any container of inventory rows. */
function wireInvRows(container) {
  container.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-toggle]")) store.setItem(t.dataset.toggle, { available: t.checked });
    if (t.matches("[data-qty]")) store.setItem(t.dataset.qty, { quantity: t.value });
  });
  container.addEventListener("keydown", (e) => { if (e.target.matches("[data-qty]") && e.key === "Enter") e.target.blur(); });
}

function invItemVisible(s) {
  const { q, category, show } = ui.inventory;
  const v = store.value(s.id);
  if (category !== "all" && s.category !== category) return false;
  if (show === "available" && !v.available) return false;
  if (show === "unavailable" && v.available) return false;
  if (!q) return true;
  const ing = store.index.ingredientById.get(s.provides);
  const text = normalizeName([s.name, s.category, ing.name, ...(ing.aliases || []), ...(s.aliases || [])].join(" "));
  return normalizeName(q).split(" ").every((w) => text.includes(w));
}

function invRow(s) {
  const v = store.value(s.id);
  const used = store.index.usage.get(s.provides)?.size || 0;
  return `<div class="inv-row ${v.available ? "is-on" : "is-off"} ${store.isDirty(s.id) ? "is-dirty" : ""}" data-row="${h(s.id)}">
    <label class="switch"><input type="checkbox" data-toggle="${h(s.id)}" ${v.available ? "checked" : ""} aria-label="${h(s.name)} available"><span class="track" aria-hidden="true"></span></label>
    <div class="inv-name">
      <a class="name ing-link" href="#/ingredient/${h(s.provides)}">${h(s.name)}</a>
      <span class="inv-sub">${used ? `In ${plural(used, "recipe")}` : "Not used in current recipes"}</span>
    </div>
    <input class="qty" data-qty="${h(s.id)}" value="${h(v.quantity || "")}" placeholder="Qty" maxlength="40" aria-label="${h(s.name)} quantity (optional)">
    <span class="dirty-dot" title="Not yet saved" aria-hidden="true"></span>
  </div>`;
}

function updateInventory() {
  const lists = $("#invLists");
  if (!lists) return;
  const sections = [["alcoholic", "Alcoholic"], ["non_alcoholic", "Non-alcoholic"]];
  lists.innerHTML = sections.map(([key, label]) => {
    const items = store.catalogue.stockItems.filter((s) => s.section === key && invItemVisible(s));
    if (!items.length) return "";
    const byCat = new Map();
    for (const s of items) { if (!byCat.has(s.category)) byCat.set(s.category, []); byCat.get(s.category).push(s); }
    return `<section class="inv-section"><header class="section-head"><h2>${label}</h2><span class="rule" aria-hidden="true"></span><span class="count">${items.length}</span></header>
      ${[...byCat].map(([cat, ss]) => `<div class="inv-group"><h3 class="inv-cat">${h(cat)}</h3>${ss.map(invRow).join("")}</div>`).join("")}</section>`;
  }).join("") || `<p class="empty">Nothing matches.</p>`;
  updateInventoryLight();
}

/** Cheap update after a toggle: row states, summary and aside — keeps focus in place. */
function updateInventoryLight() {
  if (!$("#invLists")) return;
  syncRows();
  updateInventorySummary();
}

/** Bring every visible inventory row in line with the store without re-rendering it. */
function syncRows() {
  for (const row of $$("[data-row]")) {
    const id = row.dataset.row;
    const v = store.value(id);
    row.classList.toggle("is-on", v.available);
    row.classList.toggle("is-off", !v.available);
    row.classList.toggle("is-dirty", store.isDirty(id));
    const cb = $("[data-toggle]", row);
    if (cb.checked !== v.available) cb.checked = v.available;
    const qty = $("[data-qty]", row);
    if (document.activeElement !== qty && qty.value !== (v.quantity || "")) qty.value = v.quantity || "";
  }
}

function updateInventorySummary() {
  const all = store.catalogue.stockItems;
  const on = all.filter((s) => store.value(s.id).available).length;
  $("#invSummary").textContent = `${on} of ${all.length} items available${store.dirtyCount ? ` · ${plural(store.dirtyCount, "unsaved change")}` : ""}`;
  $("#invNotices").innerHTML = readOnlyNotice();
  renderAside();
}

function renderAside() {
  const aside = $("#invAside");
  if (!aside) return;
  const ready = [], notYet = [];
  for (const c of store.catalogue.cocktails) {
    const r = store.results.get(c.id);
    if (r.status === "available") ready.push(c);
    else if (r.status === "missing") notYet.push([c, r]);
  }
  notYet.sort((a, b) => a[1].missingRequired.length - b[1].missingRequired.length || a[0].name.localeCompare(b[0].name));
  const ranking = unlockRanking(store.index, store.results).slice(0, 5);
  aside.innerHTML = `
    <section class="aside-block">
      <h2>Ready now <span class="count">${ready.length}</span></h2>
      ${ready.length ? `<ul class="pill-list">${ready.map((c) => `<li><a href="#/cocktail/${h(c.id)}">${h(c.name)}</a></li>`).join("")}</ul>` : `<p class="muted">Nothing yet — mark a few bottles available.</p>`}
    </section>
    ${ranking.length ? `<section class="aside-block">
      <h2>Buy next</h2>
      <ol class="unlock-list">${ranking.map((u) => `<li><span class="u-name">${h(ingName(u.ingredient))}</span><span class="u-count">+${u.cocktails.length}</span>
        <span class="u-detail">${h(u.cocktails.map((id) => store.index.cocktailById.get(id).name).join(", "))}</span></li>`).join("")}</ol>
    </section>` : ""}
    <section class="aside-block">
      <h2>Missing ingredients <span class="count">${notYet.length}</span></h2>
      ${notYet.length ? `<ul class="missing-list">${notYet.map(([c, r]) => `<li><a href="#/cocktail/${h(c.id)}">${h(c.name)}</a><span>${h(r.missingRequired.map(ingName).join(", "))}</span></li>`).join("")}</ul>` : `<p class="muted">Everything on the menu can be made.</p>`}
    </section>`;
}

// ------------------------------------------------------------------ INGREDIENT PAGE
const ROLE_NOTE = { optional: "optional", garnish: "garnish" };

function renderIngredient(main) {
  const ing = store.index.ingredientById.get(ui.viewArg);
  main.innerHTML = `
  <section class="view view-ingredient">
    <p class="back-row"><a class="back-link" href="#/inventory">← Inventory</a></p>
    <div class="page-head">
      <p class="eyebrow">Ingredient</p>
      <h1 class="display">${h(ing.name)}</h1>
      <p class="page-sub" id="ingSummary"></p>
    </div>
    <div class="ing-bottles" id="ingBottles"></div>
    <div id="ingCocktails" class="menu-list"></div>
  </section>`;
  wireInvRows($("#ingBottles"));
  updateIngredient();
}

function cocktailsUsing(ingId) {
  const out = [];
  for (const c of store.catalogue.cocktails) {
    const roles = c.ingredients.filter((l) => l.ingredient === ingId).map((l) => l.role);
    if (!roles.length) continue;
    const role = roles.includes("required") ? "required" : roles.includes("optional") ? "optional" : "garnish";
    out.push({ c, role });
  }
  return out;
}

function updateIngredient() {
  const box = $("#ingCocktails");
  if (!box) return;
  const ingId = ui.viewArg;
  const stocks = store.index.stockByIngredient.get(ingId) || [];
  $("#ingBottles").innerHTML = stocks.length
    ? `<header class="section-head"><h2>${stocks.length > 1 ? "On the shelf" : "In stock"}</h2><span class="rule" aria-hidden="true"></span></header>${stocks.map(invRow).join("")}`
    : "";
  const used = cocktailsUsing(ingId);
  // cocktailsUsing() follows catalogue order, so related drinks stay together.
  const ready = used.filter(({ c }) => store.results.get(c.id).status === "available");
  const notReady = used.filter(({ c }) => store.results.get(c.id).status !== "available");
  const section = (title, items, cls = "") => items.length ? `<section class="menu-section ${cls}">
      <header class="section-head"><h2>${h(title)}</h2><span class="rule" aria-hidden="true"></span><span class="count">${items.length}</span></header>
      <div class="cards">${items.map(({ c, role }) => card(c, ROLE_NOTE[role] || "")).join("")}</div></section>` : "";
  box.innerHTML = used.length
    ? section("Ready to make", ready) + section("Not available right now", notReady, "menu-section-unavailable")
    : `<p class="empty">No cocktail in the book uses this ingredient yet.</p>`;
  updateIngredientLight();
}

function updateIngredientLight() {
  if (!$("#ingSummary")) return;
  syncRows();
  const ingId = ui.viewArg;
  const n = cocktailsUsing(ingId).length;
  const have = store.available.has(ingId);
  $("#ingSummary").innerHTML = `Used in ${plural(n, "cocktail")} · ${have ? `<span class="have">in stock</span>` : `<span class="lack">not in stock</span>`}`;
  // Availability of the cocktails changes with the toggle: refresh their cards.
  const box = $("#ingCocktails");
  const signature = cocktailsUsing(ingId).map(({ c }) => store.results.get(c.id).status).join();
  if (box.dataset.sig && box.dataset.sig !== signature) { box.dataset.sig = signature; updateIngredient(); return; }
  box.dataset.sig = signature;
}

// ------------------------------------------------------------------ SETTINGS
function renderSettings(main) {
  const cfg = store.config;
  main.innerHTML = `
  <section class="view view-settings">
    <div class="page-head">
      <p class="eyebrow">Behind the bar</p>
      <h1 class="display">Settings</h1>
      <p class="page-sub">Recipes are public to anyone with the link. Only the inventory needs GitHub, and only for saving.</p>
    </div>
    <div class="settings-grid">
      <section class="panel" id="ghPanel">
        <h2>GitHub connection</h2>
        <p class="conn-status" id="connStatus"></p>
        <form id="tokenForm" autocomplete="off" novalidate>
          <label class="label" for="tokenInput">Fine-grained personal access token</label>
          <input id="tokenInput" class="input" type="password" name="hcb-token" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…" aria-describedby="tokenHelp">
          <label class="check"><input type="checkbox" id="rememberToken"> <span>Remember on this device <span class="muted">(stores it in localStorage — only on a private device)</span></span></label>
          <div class="btn-row">
            <button type="submit" class="btn btn-primary" id="connectBtn">Connect</button>
            <button type="button" class="btn" id="disconnectBtn">Disconnect</button>
            <button type="button" class="btn btn-quiet" id="clearBtn">Clear</button>
          </div>
          <p class="help" id="tokenHelp">The token stays in this browser tab (sessionStorage) and is only sent to api.github.com. It needs <em>Contents: Read and write</em> on your cocktail repository only.
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Create a token ↗</a></p>
        </form>
      </section>

      <section class="panel">
        <h2>Repository</h2>
        <form id="repoForm" class="repo-form">
          <label class="label">Owner<input class="input" name="owner" value="${h(cfg.owner)}" placeholder="your-github-username" autocomplete="off" spellcheck="false"></label>
          <label class="label">Repository<input class="input" name="repo" value="${h(cfg.repo)}" placeholder="home-cocktail-book" autocomplete="off" spellcheck="false"></label>
          <label class="label">Branch<input class="input" name="branch" value="${h(cfg.branch)}" placeholder="main" autocomplete="off" spellcheck="false"></label>
          <label class="label">Inventory file<input class="input" name="path" value="${h(cfg.path)}" placeholder="data/inventory.json" autocomplete="off" spellcheck="false"></label>
          <div class="btn-row"><button type="submit" class="btn">Save &amp; reload</button></div>
          <p class="help">${store.detected ? `Detected from this page's address: <code>${h(store.detected.owner)}/${h(store.detected.repo)}</code>.` : "On GitHub Pages the owner and repository are filled in automatically."}</p>
        </form>
      </section>

      <section class="panel">
        <h2>Synchronisation</h2>
        <dl class="kv" id="syncInfo"></dl>
        <div class="btn-row" id="syncButtons"></div>
      </section>

      <section class="panel">
        <h2>Backup</h2>
        <p class="help">Download the current inventory as JSON, or restore one. Imported items are matched by ID or by name (“Kahlua”, “Cointreau”…).</p>
        <div class="btn-row">
          <button type="button" class="btn" id="exportBtn">Export backup</button>
          <label class="btn" for="importFile">Import backup</label>
          <input type="file" id="importFile" accept="application/json,.json" class="sr-only">
        </div>
        <p class="help" id="importMsg">${h(ui.importMessage)}</p>
      </section>

      <section class="panel panel-wide">
        <h2>The book</h2>
        <p class="help" id="bookStats"></p>
      </section>
    </div>
  </section>`;

  $("#tokenForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("#tokenInput");
    const value = input.value;
    const ok = await store.connect(value, { remember: $("#rememberToken").checked });
    if (ok) { input.value = ""; toast(`Connected as ${store.auth.login}.`); }
  });
  $("#disconnectBtn").addEventListener("click", () => {
    if (store.dirtyCount && !confirm(`You have ${plural(store.dirtyCount, "unsaved change")}. They'll stay in this browser. Disconnect anyway?`)) return;
    store.disconnect(); $("#tokenInput").value = ""; toast("Disconnected. The token was removed from this browser.");
  });
  $("#clearBtn").addEventListener("click", () => { $("#tokenInput").value = ""; $("#rememberToken").checked = false; $("#tokenInput").focus(); });
  $("#repoForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const cfg = Object.fromEntries(new FormData(e.target));
    if (!cfg.owner.trim() || !cfg.repo.trim()) { toast("Owner and repository are both required.", "warn"); return; }
    await store.applyConfig(cfg);
    toast("Repository settings saved.");
  });
  $("#exportBtn").addEventListener("click", exportBackup);
  $("#importFile").addEventListener("change", importBackup);
  updateSettings();
}

function updateSettings() {
  const conn = $("#connStatus");
  if (!conn) return;
  const a = store.auth;
  const map = {
    connected: `<span class="status-dot ok"></span>Connected as <strong>${h(a.login)}</strong>${a.repo ? ` to <code>${h(a.repo)}</code>` : ""}${a.remember ? " · remembered on this device" : ""}`,
    connecting: `<span class="status-dot busy"></span>Checking token…`,
    error: `<span class="status-dot err"></span>${h(a.message)}`,
    disconnected: `<span class="status-dot"></span>Not connected — browsing only.`,
  };
  conn.innerHTML = map[a.status] || "";
  $("#connectBtn").disabled = a.status === "connecting";
  $("#disconnectBtn").disabled = !store.hasToken && a.status !== "connected";

  const snap = store.snapshot;
  const source = { github: "GitHub (authenticated)", "github-public": "GitHub (public, read-only)", site: "Published site copy (read-only)", default: "Built-in defaults (file not on GitHub yet)", none: "—" }[snap.source];
  $("#syncInfo").innerHTML = `
    <dt>Status</dt><dd><span class="sync-inline" data-status="${h(store.sync.status)}">${h((SYNC_LABEL[store.sync.status] || (() => store.sync.status))())}</span>${store.sync.message ? `<br><span class="muted">${h(store.sync.message)}</span>` : ""}</dd>
    <dt>Source</dt><dd>${h(source)}</dd>
    <dt>Inventory updated</dt><dd>${h(dateTime(snap.updatedAt))}</dd>
    <dt>Last loaded</dt><dd>${h(dateTime(snap.loadedAt))}</dd>
    <dt>File version</dt><dd>${snap.sha ? `<code>${h(snap.sha.slice(0, 7))}</code>` : "—"}</dd>
    <dt>Unsaved changes</dt><dd>${store.dirtyCount}</dd>`;
  const btns = [`<button type="button" class="btn" id="reloadBtn">Reload from GitHub</button>`];
  if (store.connected && store.dirtyCount) btns.push(`<button type="button" class="btn btn-primary" id="saveBtn">Save now</button>`);
  if (store.remoteMissing && store.connected) btns.push(`<button type="button" class="btn btn-primary" id="createBtn">Create inventory file</button>`);
  if (store.dirtyCount) btns.push(`<button type="button" class="btn btn-quiet" id="discardBtn">Discard local changes</button>`);
  if (store.conflict) btns.push(`<button type="button" class="btn btn-primary" id="conflictBtn">Resolve conflict</button>`);
  $("#syncButtons").innerHTML = btns.join("");
  $("#reloadBtn").addEventListener("click", async () => { if (await store.load()) toast(store.dirtyCount ? "Reloaded. Your unsaved changes were kept on top." : "Inventory reloaded."); });
  $("#saveBtn")?.addEventListener("click", () => store.save());
  $("#createBtn")?.addEventListener("click", async () => { if (await store.createRemoteFile()) toast(`Created ${store.config.path} in the repository.`); });
  $("#discardBtn")?.addEventListener("click", () => { if (confirm(`Discard ${plural(store.dirtyCount, "unsaved change")}?`)) store.discardChanges(); });
  $("#conflictBtn")?.addEventListener("click", openConflict);

  const cs = store.catalogue.cocktails;
  const n = (s) => cs.filter((c) => c.status === s).length;
  $("#bookStats").innerHTML = `${cs.length} cocktails across ${store.catalogue.categories.length} categories${n("pending") ? `, ${n("pending")} still to be recorded` : ""}.
    ${store.catalogue.stockItems.length} inventory items. Excluded by agreement: ${store.catalogue.excluded.map(h).join(", ")}.`;
}

function exportBackup() {
  const data = store.exportBackup();
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `cocktail-inventory-backup-${data.exportedAt.slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  toast("Backup downloaded.");
}

async function importBackup(e) {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    if (file.size > 1_000_000) throw new Error("That file is too large to be an inventory backup.");
    const json = JSON.parse(await file.text());
    const r = store.importBackup(json);
    ui.importMessage = `Imported ${plural(r.recognised, "item")} — ${plural(r.changed, "change")}${r.unknown.length ? `; skipped ${r.unknown.length} unknown: ${r.unknown.slice(0, 5).join(", ")}${r.unknown.length > 5 ? "…" : ""}` : ""}.${store.connected ? "" : " Connect GitHub to share them."}`;
    toast(ui.importMessage);
  } catch (err) {
    ui.importMessage = err instanceof SyntaxError ? "That file isn't valid JSON." : err.message;
    toast(ui.importMessage, "error");
  }
  const msg = $("#importMsg");
  if (msg) msg.textContent = ui.importMessage;
}

// ------------------------------------------------------------------ CONFLICT DIALOG
const describe = (v) => `${v.available ? "Available" : "Unavailable"}${v.quantity ? ` · ${v.quantity}` : ""}`;
function openConflict() {
  if (!store.conflict) return;
  const dlg = $("#conflictDialog");
  dlg.innerHTML = `
    <form method="dialog" class="conflict" id="conflictForm">
      <h2 id="conflictTitle" class="display">Changed on another device</h2>
      <p class="help">While you were editing, these items were also changed elsewhere. Choose which version to keep — nothing is overwritten until you decide.</p>
      <table class="conflict-table"><thead><tr><th>Item</th><th>Theirs (on GitHub)</th><th>Yours</th></tr></thead><tbody>
      ${store.conflict.items.map(({ id, mine, theirs }) => `<tr>
        <td>${h(store.index.stockById.get(id).name)}</td>
        <td><label class="check"><input type="radio" name="c_${h(id)}" value="theirs" checked> <span>${h(describe(theirs))}</span></label></td>
        <td><label class="check"><input type="radio" name="c_${h(id)}" value="mine"> <span>${h(describe(mine))}</span></label></td></tr>`).join("")}
      </tbody></table>
      <div class="btn-row">
        <button type="submit" class="btn btn-primary" value="apply">Apply choices</button>
        <button type="button" class="btn" id="allMine">Keep all mine</button>
      </div>
    </form>`;
  const apply = (forceMine = false) => {
    const choices = new Map(store.conflict.items.map(({ id }) => [id, forceMine ? "mine" : (new FormData($("#conflictForm")).get(`c_${id}`) || "theirs")]));
    dlg.close();
    store.resolveConflict(choices);
  };
  $("#conflictForm").addEventListener("submit", (e) => { e.preventDefault(); apply(false); });
  $("#allMine").addEventListener("click", () => apply(true));
  dlg.addEventListener("cancel", (e) => e.preventDefault(), { once: true });
  if (!dlg.open) dlg.showModal();
}

// ------------------------------------------------------------------ toasts
function toast(message, tone = "info") {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = `toast toast-${tone}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.classList.add("out"), tone === "error" ? 6000 : 3500);
  setTimeout(() => el.remove(), tone === "error" ? 6400 : 3900);
}

boot();
