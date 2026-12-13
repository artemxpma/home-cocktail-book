import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildIndex, normalizeName, resolveIngredient, resolveStockItem, availableIngredientSet,
  evaluateCocktail, evaluateAll, unlockRanking, mainIngredients, cocktailMatchesQuery,
} from "../js/matching.js";

const catalogue = JSON.parse(readFileSync(new URL("../data/catalogue.json", import.meta.url), "utf8"));
const inventory = JSON.parse(readFileSync(new URL("../data/inventory.json", import.meta.url), "utf8"));
const index = buildIndex(catalogue);
const availFrom = (ids) => availableIngredientSet(index, (id) => ids.has(id));

test("catalogue matches the agreed list", () => {
  assert.equal(catalogue.cocktails.length, 89);
  const expected = ["Bee's Knees", "Margarita", "Daiquiri", "Sidecar", "Whiskey Sour", "Gin Sour", "Casino", "Old Fashioned", "Fancy Free",
    "Between the Sheets", "Amaretto Sour", "Sazerac", "French Gimlet", "Mai Tai", "Negroni", "Martini",
    "Manhattan", "Martinez", "Toronto", "Americano", "French 75", "Gin & Tonic", "Tom Collins", "Moscow Mule", "Dark 'n' Stormy", "Tequila Sunrise",
    "Garibaldi", "Campari Soda", "Screwdriver", "Cuba Libre", "Bloody Mary", "Michelada", "Elderflower Collins", "Gin Gin Highball", "St-Germain Spritz", "Strawberry Vodka Cooler",
    "Godfather", "French Connection", "Jungle Bird", "Penicillin", "Improved Whiskey Cocktail", "Irish Whiskey Highball",
    "Elder Fashioned", "Revolver", "West Indian", "Japanese Cocktail", "Hanky Panky", "Tuxedo",
    "Espresso Martini", "Black Russian", "White Russian", "Mudslide", "B-52", "Irish Coffee", "Baby Guinness", "Brandy Plush", "Coffee Negroni", "Japanese Coffee Cocktail"];
  const added = ["Boulevardier", "Old Pal", "Rob Roy", "Gold Rush", "Ward Eight", "White Lady", "Gimlet", "Southside", "Bronx", "Dirty Martini", "El Presidente", "Strawberry Daiquiri", "Kingston Negroni", "Godmother", "Mojito", "Negroni Sbagliato", "Planter's Punch", "Ranch Water", "Horse's Neck", "Mimosa", "Fernet con Coca", "Kentucky Mule", "Irish Mule", "Mexican Mule", "Death in the Afternoon", "Bloody Maria", "Red Snapper", "Spanish Coffee", "Toasted Almond", "Hot Toddy", "Grog"];
  assert.deepEqual(catalogue.cocktails.map((c) => c.name).sort(), [...expected, ...added].sort());
  for (const name of catalogue.cocktails.map((c) => c.name)) assert.ok(!/adapt|version\)/i.test(name), `adaptation belongs in notes: ${name}`);
  for (const banned of ["Mary Pickford"]) {
    assert.ok(!catalogue.cocktails.some((c) => c.name === banned), banned);
  }
});

test("the cup shows a cream top only when the drink has cream", async () => {
  const { glassSVG } = await import("../js/glasses.js");
  assert.match(glassSVG("cup", "#4a2c1c", { cream: true }), /class="cream"/);
  assert.doesNotMatch(glassSVG("cup", "#b5651d"), /class="cream"/);
});

test("only the agreed glassware is used, and each one has a drawing", async () => {
  const { GLASS_IDS } = await import("../js/glasses.js");
  const agreed = ["coupe", "rocks", "highball", "mai_tai", "shot", "mug", "cup", "wine", "pint", "margarita"];
  assert.deepEqual(Object.keys(catalogue.glasses), agreed);
  assert.deepEqual(GLASS_IDS, agreed);
  for (const c of catalogue.cocktails) assert.ok(agreed.includes(c.glass), `${c.id}: ${c.glass}`);
});

test("four menu categories", () => {
  assert.deepEqual(catalogue.categories, ["Spirit-Forward", "Highballs", "Desserts", "Hot Cocktails"]);
  for (const c of catalogue.cocktails) assert.ok(catalogue.categories.includes(c.category), c.id);
  const hot = catalogue.cocktails.filter((c) => c.category === "Hot Cocktails").map((c) => c.id);
  assert.deepEqual(hot, ["irish_coffee", "spanish_coffee", "hot_toddy", "grog"]);
});

test("every inventory item is used by a recipe (mint, saline and egg kept on purpose)", () => {
  const used = new Set(catalogue.cocktails.flatMap((c) => c.ingredients.map((l) => l.ingredient)));
  const keep = new Set(["saline"]);
  for (const s of catalogue.stockItems) assert.ok(used.has(s.provides) || keep.has(s.provides), `${s.id} is not used`);
  for (const id of ["mint", "saline", "egg"]) assert.ok(catalogue.stockItems.some((s) => s.provides === id), id);
});

test("every cocktail has a short description", () => {
  for (const c of catalogue.cocktails) assert.ok(typeof c.description === "string" && c.description.length > 40, c.id);
});

test("similar cocktails sit next to each other", () => {
  const ids = catalogue.cocktails.map((c) => c.id);
  const runs = [["martini", "dirty_martini", "martinez"], ["negroni", "kingston_negroni", "boulevardier", "old_pal"],
    ["moscow_mule", "kentucky_mule", "irish_mule", "mexican_mule"], ["bloody_mary", "bloody_maria", "red_snapper"],
    ["daiquiri", "strawberry_daiquiri"], ["black_russian", "white_russian"], ["godfather", "godmother", "french_connection"]];
  for (const run of runs) {
    const at = ids.indexOf(run[0]);
    assert.deepEqual(ids.slice(at, at + run.length), run, run.join(" → "));
  }
});

test("every recipe uses ml or a named small measure, and generic ingredients only", () => {
  const brands = /beefeater|monkey|absolut|russian standard|planteray|havana|olmeca|jameson|bulleit|laphroaig|hennessy|disaronno|kahl|baileys|xuxu/i;
  for (const c of catalogue.cocktails) {
    for (const l of c.ingredients) {
      assert.ok(typeof l.ml === "number" || typeof l.amount === "string" || l.role === "garnish", `${c.id}/${l.ingredient}`);
      assert.ok(!brands.test(index.ingredientById.get(l.ingredient).recipeName), `${c.id} uses a brand`);
    }
  }
});

test("inventory file covers every stock item with unique ids", () => {
  const ids = inventory.items.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of catalogue.stockItems.map((s) => s.id)) assert.ok(ids.includes(id), `${id} missing from inventory.json`);
  for (const i of inventory.items) assert.equal(typeof i.available, "boolean", i.id);
});

test("aliases normalise to the generic ingredient", () => {
  assert.equal(normalizeName("Kahlúa — Coffee Liqueur"), "kahlua coffee liqueur");
  assert.equal(resolveIngredient("Coffee Liqueur", index), "coffee_liqueur");
  assert.equal(resolveIngredient("Kahlua", index), "coffee_liqueur");
  assert.equal(resolveIngredient("Orange Liqueur", index), "orange_liqueur");
  assert.equal(resolveIngredient("Cointreau", index), "orange_liqueur");
  assert.equal(resolveIngredient("Triple Sec", index), "orange_liqueur");
  assert.equal(resolveIngredient("Beefeater", index), "gin");
  assert.equal(resolveIngredient("Champagne", index), "sparkling_wine");
  assert.equal(resolveIngredient("Gin (London dry)", index), "gin");
  assert.equal(resolveIngredient("Unobtainium", index), null);
  assert.equal(resolveStockItem({ name: "Kahlua - Coffee Liqueur" }, index), "kahlua");
  assert.equal(resolveStockItem({ name: "Cointreau" }, index), "cointreau");
  assert.equal(resolveStockItem({ name: "Gin" }, index), null, "ambiguous: two gins");
});

test("any one brand bottle satisfies the generic ingredient", () => {
  const avail = availFrom(new Set(["monkey_47"]));
  assert.ok(avail.has("gin"));
  assert.ok(availFrom(new Set(["tanqueray_00"])).has("gin"), "Tanqueray 0.0 stands in for any gin");
  assert.equal(resolveIngredient("Tanqueray 0.0", index), "gin");
});

test("required, optional and garnish lines are treated differently", () => {
  const daiquiri = index.cocktailById.get("daiquiri");
  assert.equal(evaluateCocktail(daiquiri, availFrom(new Set(["planteray_3_stars", "lime", "simple_syrup"]))).status, "available");
  const r = evaluateCocktail(daiquiri, availFrom(new Set(["planteray_3_stars", "simple_syrup"])));
  assert.equal(r.status, "missing");
  assert.deepEqual(r.missingRequired, ["lime"]);

  // Gin Sour: egg white optional, lemon twist garnish → neither blocks
  const gs = index.cocktailById.get("gin_sour");
  const r2 = evaluateCocktail(gs, availFrom(new Set(["beefeater", "simple_syrup"])));
  assert.equal(r2.status, "missing");
  const r3 = evaluateCocktail(gs, availFrom(new Set(["beefeater", "simple_syrup", "lemon"])));
  assert.equal(r3.status, "available");
  assert.deepEqual(r3.missingOptional, ["egg"]);

  // Whiskey Sour: egg white is required; garnishes still never block
  const ws = index.cocktailById.get("whiskey_sour");
  const r4 = evaluateCocktail(ws, availFrom(new Set(["bulleit_rye", "lemon", "simple_syrup"])));
  assert.deepEqual(r4.missingRequired, ["egg"]);
  const r5 = evaluateCocktail(ws, availFrom(new Set(["bulleit_rye", "lemon", "simple_syrup", "egg"])));
  assert.equal(r5.status, "available");
  assert.deepEqual(r5.missingGarnish.sort(), ["angostura", "cherry"]);

  // Missing ingredients are listed once even if used twice (lemon juice + lemon twist)
  const bk = evaluateCocktail(index.cocktailById.get("bees_knees"), availFrom(new Set(["beefeater"])));
  assert.deepEqual(bk.missingRequired.sort(), ["honey_syrup", "lemon"]);
});

test("pending recipes are never reported as available or missing", () => {
  const r = evaluateCocktail({ id: "x", status: "pending", ingredients: [] }, availFrom(new Set(catalogue.stockItems.map((s) => s.id))));
  assert.equal(r.status, "pending");
});

test("with everything in stock, every non-pending cocktail is available", () => {
  const results = evaluateAll(index, availFrom(new Set(catalogue.stockItems.map((s) => s.id))));
  const counts = { available: 0, missing: 0, pending: 0 };
  for (const r of results.values()) counts[r.status]++;
  assert.deepEqual(counts, { available: 89, missing: 0, pending: 0 });
});

test("spirits-only bar → stirred drinks available, citrus drinks missing", () => {
  const stock = new Set(catalogue.stockItems.filter((s) => s.section === "alcoholic").map((s) => s.id));
  const results = evaluateAll(index, availFrom(stock));
  assert.equal(results.get("negroni").status, "available");
  assert.equal(results.get("manhattan").status, "available");
  assert.equal(results.get("daiquiri").status, "missing");
  const ranking = unlockRanking(index, results);
  assert.ok(ranking.length > 0);
  assert.ok(ranking[0].cocktails.length >= ranking.at(-1).cocktails.length);
});

test("search is alias-aware and card ingredients skip bitters", () => {
  const espresso = index.cocktailById.get("espresso_martini");
  assert.ok(cocktailMatchesQuery(espresso, "kahlua", index));
  assert.ok(cocktailMatchesQuery(espresso, "coffee vodka", index));
  assert.ok(!cocktailMatchesQuery(espresso, "campari", index));
  assert.deepEqual(mainIngredients(index.cocktailById.get("old_fashioned"), index), ["Bourbon or Rye Whiskey", "Simple Syrup"]);
});
