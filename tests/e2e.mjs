// Browser test against a local static server, with api.github.com mocked.
// Usage: python3 -m http.server 8765 (from the site folder), then: node tests/e2e.mjs [outDir]
import { createRequire } from "node:module";
import { readFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { createMockGitHub } from "./mock-github.mjs";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = require(require.resolve("playwright", { paths: [process.env.NODE_PATH || "", "/home/claude/.npm-global/lib/node_modules"] }))); }

const BASE = process.env.BASE_URL || "http://localhost:8765/";
const OUT = process.argv[2] || "./e2e-shots";
mkdirSync(OUT, { recursive: true });
const PATH = "data/inventory.json";
// Fixed test inventory (independent of the live data/inventory.json): every bottle and liqueur
// available, fresh ingredients and mixers unavailable and unconfirmed.
const catalogue = JSON.parse(readFileSync(new URL("../data/catalogue.json", import.meta.url), "utf8"));
const FIXTURE = JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-11T21:00:00Z", items: catalogue.stockItems.map((s) => ({
  id: s.id, name: s.name, available: s.section === "alcoholic", confirmed: s.section === "alcoholic", quantity: null })) }, null, 2);
const gh = createMockGitHub({ files: { [PATH]: FIXTURE } });

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(["PASS", name]); console.log("PASS", name); }
  catch (e) { results.push(["FAIL", name, e.message]); console.log("FAIL", name, "\n   ", e.message.split("\n")[0]); }
};

async function newPage(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Expected browser logs: 404 (private repo read without token), 401 (wrong-token test), 409 (conflict test).
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource.*(404|401|409)/.test(m.text())) errors.push(m.text()); });
  await ctx.route("https://api.github.com/**", async (route) => {
    const req = route.request();
    const res = await gh.fetchImpl(req.url(), { method: req.method(), headers: req.headers().authorization ? { Authorization: req.headers().authorization } : {}, body: req.postData() });
    await route.fulfill({ status: res.status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: await res.text() });
  });
  await ctx.route(/^http:\/\/localhost:\d+\/data\/inventory\.json/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: FIXTURE }));
  await page.addInitScript(() => localStorage.setItem("hcb.config", JSON.stringify({ owner: "me", repo: "home-cocktail-book", branch: "main", path: "data/inventory.json" })));
  return { ctx, page, errors };
}

const { ctx, page, errors } = await newPage({ width: 1366, height: 900 });

await step("menu loads without a token and shows every cocktail", async () => {
  await page.goto(BASE);
  await page.waitForSelector(".card");
  assert.equal(await page.locator(".card").count(), catalogue.cocktails.length);
  assert.equal(await page.locator("[data-filter]").count(), 0, "Ready/Missing selector removed");
  assert.equal(await page.locator(".view-menu .card-cat .tag-opt").count(), 0, "no stray tags on menu cards");
  assert.match(await page.locator("#syncPill").textContent(), /Read-only/);
  await page.screenshot({ path: `${OUT}/01-menu-desktop.png`, fullPage: false });
});

await step("availability shown on cards matches logic (default stock)", async () => {
  assert.match(await page.locator('a[href="#/cocktail/negroni"] .chip').textContent(), /Ready/);
  assert.match(await page.locator('a[href="#/cocktail/daiquiri"] .chip').textContent(), /Missing: Lime/);
  // Unavailable cocktails come after every available one, in a greyed section at the bottom.
  const order = await page.locator(".card").evaluateAll((els) => els.map((e) => e.classList.contains("status-available")));
  assert.equal(order.indexOf(false), order.lastIndexOf(true) + 1, "available cards first");
  assert.equal(await page.locator(".menu-section-unavailable .card").count(), order.filter((x) => !x).length);
  const filter = await page.locator(".menu-section-unavailable .card-visual").first().evaluate((e) => getComputedStyle(e).filter);
  assert.match(filter, /grayscale/);
});

await step("alias search: 'kahlua' finds coffee-liqueur drinks", async () => {
  await page.fill("#menuSearch", "kahlua");
  await page.waitForTimeout(250);
  const names = await page.locator(".card-title").allTextContents();
  assert.ok(names.includes("Espresso Martini") && names.includes("Revolver"), names.join(","));
  assert.ok(!names.includes("Negroni"));
  await page.fill("#menuSearch", "");
  await page.waitForTimeout(200);
});

await step("recipe dialog opens with ml, method, glass and bottle notes", async () => {
  await page.click('a[href="#/cocktail/negroni"]');
  await page.waitForSelector("#recipeDialog[open] .spec");
  const text = await page.locator("#recipeDialog").textContent();
  for (const s of ["30 ml", "Gin", "Campari", "Sweet Vermouth", "Method", "Rocks glass", "Beefeater", "Count Camillo Negroni"]) assert.ok(text.includes(s), s);
  // garnish is part of the ingredients table; no separate Garnish block
  assert.equal(await page.locator("#recipeDialog .spec tr.is-garnish").count(), 1);
  assert.match(await page.locator("#recipeDialog .spec tr.is-garnish").textContent(), /Orange peel.*garnish/);
  assert.ok(!(await page.locator("#recipeDialog .recipe-side").textContent()).includes("Garnish"));
  await page.screenshot({ path: `${OUT}/02-recipe-desktop.png` });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#recipeDialog").open && !location.hash.includes("cocktail"));
});

await step("connect: wrong token shows error, token never rendered", async () => {
  await page.goto(BASE + "#/settings");
  await page.fill("#tokenInput", "github_pat_WRONGWRONGWRONG123456");
  await page.click("#connectBtn");
  await page.waitForSelector(".status-dot.err");
  const html = await page.content();
  assert.ok(!html.includes("WRONGWRONGWRONG"), "token appears in DOM");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("hcb.token")), null);
});

await step("connect: valid token → connected, sessionStorage only, field cleared", async () => {
  await page.fill("#tokenInput", gh.token);
  assert.equal(await page.getAttribute("#tokenInput", "type"), "password");
  await page.click("#connectBtn");
  await page.waitForSelector(".status-dot.ok");
  assert.match(await page.locator("#connStatus").textContent(), /tester/);
  assert.equal(await page.inputValue("#tokenInput"), "");
  assert.equal(await page.evaluate(() => localStorage.getItem("hcb.token")), null);
  assert.ok(await page.evaluate(() => !!sessionStorage.getItem("hcb.token")));
  assert.ok(!(await page.content()).includes(gh.token));
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "synced");
  await page.screenshot({ path: `${OUT}/04-settings-desktop.png`, fullPage: true });
});

await step("inventory toggle saves to GitHub with SHA; availability recalculates", async () => {
  await page.goto(BASE + "#/inventory");
  await page.waitForSelector('[data-toggle="lime"]');
  const before = await page.locator("#invAside .aside-block").first().locator(".count").textContent();
  await page.locator('[data-row="lime"] .switch').click();
  await page.locator('[data-row="simple_syrup"] .switch').click();
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  const after = await page.locator("#invAside .aside-block").first().locator(".count").textContent();
  assert.ok(Number(after) > Number(before), `${before} → ${after}`);
  const remote = gh.read(PATH);
  assert.equal(remote.items.find((i) => i.id === "lime").available, true);
  const puts = gh.log.filter((l) => l.method === "PUT");
  assert.ok(puts.length >= 1);
  await page.screenshot({ path: `${OUT}/05-inventory-desktop.png` });
});

await step("quantity field saves", async () => {
  await page.fill('[data-qty="campari"]', "half bottle");
  await page.press('[data-qty="campari"]', "Enter");
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  await page.waitForTimeout(300);
  assert.equal(gh.read(PATH).items.find((i) => i.id === "campari").quantity, "half bottle");
});

await step("rating: admin sets stars in the recipe, saved to GitHub, shown on the card", async () => {
  await page.goto(BASE + "#/cocktail/mojito");
  await page.waitForSelector('#recipeDialog[open] [data-rate="3"]');
  await page.click('#recipeDialog [data-rate="3"]');
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  assert.equal(gh.read(PATH).ratings.mojito, 3);
  await page.screenshot({ path: `${OUT}/rating-recipe.png` });
  await page.click('#recipeDialog button.star[data-rate="1"]');
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  await page.waitForTimeout(300);
  assert.equal(gh.read(PATH).ratings.mojito, 1);
  await page.click('#recipeDialog [data-rate="2"]');
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  await page.waitForTimeout(300);
  assert.equal(gh.read(PATH).ratings.mojito, 2);
  await page.keyboard.press("Escape");
  // martini: rate, then clear
  await page.goto(BASE + "#/cocktail/martini");
  await page.waitForSelector('#recipeDialog[open] [data-rate="3"]');
  await page.click('#recipeDialog [data-rate="3"]');
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  await page.waitForTimeout(300);
  assert.equal(gh.read(PATH).ratings.martini, 3);
  await page.click("#recipeDialog .rating-clear");
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  await page.waitForTimeout(300);
  assert.equal(gh.read(PATH).ratings.martini, undefined);
  await page.keyboard.press("Escape");
  await page.goto(BASE + "#/menu");
  await page.waitForSelector('a[href="#/cocktail/mojito"] .made-badge');
  assert.equal(await page.textContent('a[href="#/cocktail/mojito"] .made-badge'), "★★");
});

await step("rating filter: flat list without category groups", async () => {
  await page.selectOption("#menuRating", "rated");
  await page.waitForSelector(".menu-section-flat");
  assert.equal(await page.locator(".menu-section").count(), 1);
  assert.deepEqual(await page.$$eval(".menu-section-flat .card", (as) => as.map((a) => a.getAttribute("href"))), ["#/cocktail/mojito"]);
  await page.screenshot({ path: `${OUT}/rating-filter.png` });
  await page.selectOption("#menuRating", "0");
  assert.ok(await page.locator(".menu-section-flat .card").count() > 50);
  await page.selectOption("#menuRating", "all");
  assert.ok(await page.locator(".menu-section").count() > 2, "groups are back");
  await page.goto(BASE + "#/inventory");
  await page.waitForSelector('[data-toggle="lime"]');
});

await step("persistence: reload page → still connected, data from GitHub", async () => {
  await page.reload();
  await page.waitForSelector('[data-toggle="lime"]');
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "synced", null, { timeout: 8000 });
  assert.equal(await page.isChecked('[data-toggle="lime"]'), true);
  assert.equal(await page.inputValue('[data-qty="campari"]'), "half bottle");
});

await step("second device sees changes; concurrent same-item edit opens conflict dialog", async () => {
  const other = await newPage({ width: 1200, height: 800 });
  await other.page.goto(BASE + "#/settings");
  await other.page.fill("#tokenInput", gh.token);
  await other.page.click("#connectBtn");
  await other.page.waitForSelector(".status-dot.ok");
  await other.page.goto(BASE + "#/inventory");
  await other.page.waitForSelector('[data-toggle="lime"]');
  assert.equal(await other.page.isChecked('[data-toggle="lime"]'), true, "device B sees device A's save");

  // Device B changes Campari; device A (stale) also changes Campari.
  await other.page.locator('[data-row="campari"] .switch').click();
  await other.page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  await page.locator('[data-row="campari"] input[data-qty]').fill("new bottle");
  await page.press('[data-qty="campari"]', "Enter");
  await page.waitForSelector("#conflictDialog[open]", { timeout: 8000 });
  await page.screenshot({ path: `${OUT}/06-conflict.png` });
  assert.equal(gh.read(PATH).items.find((i) => i.id === "campari").available, false, "B's change not overwritten");
  // keep theirs
  await page.click('#conflictForm button[type="submit"]');
  await page.waitForFunction(() => !document.querySelector("#conflictDialog").open);
  assert.equal(await page.isChecked('[data-toggle="campari"]'), false);
  await other.ctx.close();
});

await step("reload button refreshes from GitHub", async () => {
  gh.externalWrite(PATH, (doc) => { const it = doc.items.find((i) => i.id === "cola"); it.available = true; it.confirmed = true; });
  await page.goto(BASE + "#/settings");
  await page.click("#reloadBtn");
  await page.waitForTimeout(400);
  await page.goto(BASE + "#/inventory");
  await page.waitForSelector('[data-toggle="cola"]');
  assert.equal(await page.isChecked('[data-toggle="cola"]'), true);
});

await step("export backup downloads JSON with all items", async () => {
  await page.goto(BASE + "#/settings");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#exportBtn")]);
  const path = await dl.path();
  const json = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(json.items.length, catalogue.stockItems.length);
  assert.equal(json.kind, "inventory-backup");
});

await step("import backup applies and saves", async () => {
  await page.setInputFiles("#importFile", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ items: [{ name: "Ginger Beer", available: true }, { name: "Nope", available: true }] })) });
  await page.waitForFunction(() => /Imported/.test(document.querySelector("#importMsg").textContent));
  assert.match(await page.locator("#importMsg").textContent(), /skipped 1 unknown/);
  await page.waitForFunction(() => document.querySelector("#syncPill").dataset.status === "saved", null, { timeout: 8000 });
  assert.equal(gh.read(PATH).items.find((i) => i.id === "ginger_beer").available, true);
});

await step("disconnect removes the token", async () => {
  await page.click("#disconnectBtn");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("hcb.token")), null);
  assert.match(await page.locator("#connStatus").textContent(), /Not connected/);
});

await step("without a token ratings are read-only", async () => {
  await page.goto(BASE + "#/cocktail/mojito");
  await page.waitForSelector("#recipeDialog[open] #ratingStars.rating-readonly");
  assert.equal(await page.locator("#recipeDialog [data-rate]").count(), 0);
  await page.keyboard.press("Escape");
  await page.goto(BASE + "#/cocktail/negroni");
  await page.waitForSelector("#recipeDialog[open] .recipe-status");
  assert.equal(await page.locator("#recipeDialog [data-rate]").count(), 0);
  await page.keyboard.press("Escape");
});

await step("Recipes tab is gone; old #/recipes links fall back to the menu", async () => {
  await page.goto(BASE + "#/recipes");
  await page.waitForSelector(".card");
  assert.equal(await page.locator('[data-nav="recipes"]').count(), 0);
});

await step("simple/demerara merged; orgeat listed under syrups", async () => {
  await page.goto(BASE + "#/inventory");
  await page.waitForSelector('[data-row="simple_syrup"]');
  assert.equal(await page.locator('[data-row="demerara_syrup"]').count(), 0);
  const group = await page.locator('[data-row="orgeat"]').evaluate((r) => r.closest(".inv-group").querySelector(".inv-cat").textContent);
  assert.equal(group, "Syrups & sweeteners");
  await page.goto(BASE + "#/cocktail/old_fashioned");
  await page.waitForSelector("#recipeDialog[open] .spec");
  const t = await page.locator("#recipeDialog").textContent();
  assert.ok(t.includes("Simple syrup") && t.includes("Demerara syrup is better"), "note shown");
  await page.keyboard.press("Escape");
});

await step("ingredient link → list of cocktails with it → cocktail page → back", async () => {
  await page.goto(BASE + "#/inventory");
  await page.click('[data-row="campari"] .ing-link');
  await page.waitForSelector(".view-ingredient .card");
  assert.match(await page.locator(".view-ingredient h1").textContent(), /Campari/);
  const names = await page.locator(".view-ingredient .card-title").allTextContents();
  for (const n of ["Negroni", "Americano", "Jungle Bird", "Garibaldi"]) assert.ok(names.includes(n), n);
  assert.ok(!names.includes("Martini"));
  await page.click('.view-ingredient a[href="#/cocktail/negroni"]');
  await page.waitForSelector("#recipeDialog[open] .spec");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => location.hash === "#/ingredient/campari" && !document.querySelector("#recipeDialog").open);
  // from a recipe, an ingredient name opens its page
  await page.goto(BASE + "#/cocktail/negroni");
  await page.waitForSelector("#recipeDialog[open] .spec");
  await page.click('#recipeDialog a.ing-link[href="#/ingredient/sweet_vermouth"]');
  await page.waitForFunction(() => location.hash === "#/ingredient/sweet_vermouth" && !document.querySelector("#recipeDialog").open);
  assert.ok((await page.locator(".view-ingredient .card-title").allTextContents()).includes("Manhattan"));
  await page.screenshot({ path: `${OUT}/12-ingredient-desktop.png` });
});

await step("no 'needs confirming' UI in the inventory", async () => {
  await page.goto(BASE + "#/inventory");
  await page.waitForSelector(".inv-row");
  assert.equal(await page.locator(".tag-confirm, [data-confirm], #showUnconfirmed").count(), 0);
  assert.ok(!(await page.locator("#invShow").textContent()).includes("confirm"));
});

await step("no console errors on desktop", async () => { assert.deepEqual(errors, [], errors.join(" | ")); });
await ctx.close();

// ---- mobile
const m = await newPage({ width: 390, height: 844 });
await step("mobile: menu, recipe and inventory fit the viewport", async () => {
  await m.page.goto(BASE);
  await m.page.waitForSelector(".card");
  const overflow = async () => m.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok((await overflow()) <= 0, `menu overflows by ${await overflow()}px`);
  await m.page.screenshot({ path: `${OUT}/07-menu-mobile.png` });
  await m.page.click('a[href="#/cocktail/whiskey_sour"]');
  await m.page.waitForSelector("#recipeDialog[open] .spec");
  await m.page.screenshot({ path: `${OUT}/08-recipe-mobile.png` });
  await m.page.keyboard.press("Escape");
  await m.page.goto(BASE + "#/inventory");
  await m.page.waitForSelector(".inv-row");
  assert.ok((await overflow()) <= 0, `inventory overflows by ${await overflow()}px`);
  await m.page.screenshot({ path: `${OUT}/09-inventory-mobile.png` });
  await m.page.goto(BASE + "#/settings");
  await m.page.waitForSelector("#tokenInput");
  assert.ok((await overflow()) <= 0, `settings overflows`);
  await m.page.screenshot({ path: `${OUT}/11-settings-mobile.png`, fullPage: true });
});
await step("no console errors on mobile", async () => { assert.deepEqual(m.errors, []); });
await m.ctx.close();

await browser.close();
const failed = results.filter((r) => r[0] === "FAIL");
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
