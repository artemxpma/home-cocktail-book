// Pure recipe/inventory matching logic. No DOM, no network — unit-testable in Node.

/** Lower-case, strip accents and punctuation: "Kahlúa — Coffee Liqueur" → "kahlua coffee liqueur". */
export function normalizeName(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Build lookup tables once per catalogue. */
export function buildIndex(catalogue) {
  const ingredientById = new Map(catalogue.ingredients.map((i) => [i.id, i]));
  const stockById = new Map(catalogue.stockItems.map((s) => [s.id, s]));
  const cocktailById = new Map(catalogue.cocktails.map((c) => [c.id, c]));

  // ingredient id -> stock items that can supply it
  const stockByIngredient = new Map();
  for (const s of catalogue.stockItems) {
    if (!ingredientById.has(s.provides)) throw new Error(`Stock item ${s.id} provides unknown ingredient ${s.provides}`);
    if (!stockByIngredient.has(s.provides)) stockByIngredient.set(s.provides, []);
    stockByIngredient.get(s.provides).push(s);
  }

  // alias -> ingredient id. Ingredient names, recipe names, aliases and the
  // brand names of stock items all resolve to the generic ingredient.
  const aliasToIngredient = new Map();
  const add = (alias, id) => {
    const key = normalizeName(alias);
    if (key && !aliasToIngredient.has(key)) aliasToIngredient.set(key, id);
  };
  for (const i of catalogue.ingredients) {
    add(i.id.replace(/_/g, " "), i.id);
    add(i.name, i.id);
    add(i.recipeName, i.id);
    for (const a of i.aliases || []) add(a, i.id);
  }
  for (const s of catalogue.stockItems) {
    add(s.name, s.provides);
    // "Kahlúa — Coffee Liqueur" → also "Kahlúa" and "Coffee Liqueur"
    for (const part of s.name.split(/\s+[—–-]\s+/)) add(part, s.provides);
    for (const a of s.aliases || []) add(a, s.provides);
  }

  // stock-item resolution by name (used for backup import)
  const nameToStock = new Map();
  for (const s of catalogue.stockItems) {
    nameToStock.set(normalizeName(s.name), s.id);
    nameToStock.set(normalizeName(s.id.replace(/_/g, " ")), s.id);
    for (const a of s.aliases || []) nameToStock.set(normalizeName(a), s.id);
  }

  // which cocktails use an ingredient as a required line
  const usage = new Map();
  for (const c of catalogue.cocktails) {
    for (const line of c.ingredients) {
      if (line.role !== "required") continue;
      if (!usage.has(line.ingredient)) usage.set(line.ingredient, new Set());
      usage.get(line.ingredient).add(c.id);
    }
  }

  // Integrity: every recipe line must reference a known ingredient.
  for (const c of catalogue.cocktails) {
    for (const line of c.ingredients) {
      if (!ingredientById.has(line.ingredient)) throw new Error(`${c.id} uses unknown ingredient ${line.ingredient}`);
    }
  }

  return { catalogue, ingredientById, stockById, cocktailById, stockByIngredient, aliasToIngredient, nameToStock, usage };
}

/** Resolve any free-text ingredient or brand name to a generic ingredient id. */
export function resolveIngredient(name, index) {
  const key = normalizeName(name);
  if (index.aliasToIngredient.has(key)) return index.aliasToIngredient.get(key);
  // tolerate "Gin (London dry)" style suffixes
  const stripped = normalizeName(String(name).replace(/\(.*?\)/g, ""));
  return index.aliasToIngredient.get(stripped) ?? null;
}

/** Resolve an inventory entry (from an imported backup) to a stock-item id. */
export function resolveStockItem(entry, index) {
  if (entry?.id && index.stockById.has(entry.id)) return entry.id;
  const mergedInto = index.catalogue.mergedStock?.[entry?.id];
  if (mergedInto && index.stockById.has(mergedInto)) return mergedInto;
  const byName = index.nameToStock.get(normalizeName(entry?.name ?? entry?.id));
  if (byName) return byName;
  const ing = resolveIngredient(entry?.name ?? entry?.id ?? "", index);
  const candidates = ing ? index.stockByIngredient.get(ing) : null;
  return candidates && candidates.length === 1 ? candidates[0].id : null;
}

/** Set of generic ingredient ids currently available, given stock availability. */
export function availableIngredientSet(index, isStockAvailable) {
  const set = new Set();
  for (const [ingId, stocks] of index.stockByIngredient) {
    if (stocks.some((s) => isStockAvailable(s.id))) set.add(ingId);
  }
  return set;
}

/**
 * Evaluate one cocktail.
 * status: "available" | "missing" | "pending"
 * Optional ingredients and garnishes never block availability.
 */
export function evaluateCocktail(cocktail, available) {
  if (cocktail.status === "pending" || !cocktail.ingredients.length) {
    return { status: "pending", missingRequired: [], missingOptional: [], missingGarnish: [] };
  }
  const uniq = (arr) => [...new Set(arr)];
  const missing = (role) =>
    uniq(cocktail.ingredients.filter((l) => l.role === role && !available.has(l.ingredient)).map((l) => l.ingredient));
  const missingRequired = missing("required");
  return {
    status: missingRequired.length ? "missing" : "available",
    missingRequired,
    missingOptional: missing("optional"),
    missingGarnish: missing("garnish"),
  };
}

export function evaluateAll(index, available) {
  const out = new Map();
  for (const c of index.catalogue.cocktails) out.set(c.id, evaluateCocktail(c, available));
  return out;
}

/**
 * Which single missing ingredient would unlock the most cocktails?
 * Only counts cocktails where that ingredient is the *only* missing required one.
 */
export function unlockRanking(index, results) {
  const tally = new Map();
  for (const [id, r] of results) {
    if (r.status === "missing" && r.missingRequired.length === 1) {
      const ing = r.missingRequired[0];
      if (!tally.has(ing)) tally.set(ing, []);
      tally.get(ing).push(id);
    }
  }
  return [...tally.entries()]
    .map(([ingredient, cocktails]) => ({ ingredient, cocktails }))
    .sort((a, b) => b.cocktails.length - a.cocktails.length || a.ingredient.localeCompare(b.ingredient));
}

/** Main ingredients for a card: required, non-modifier lines, by volume. */
export function mainIngredients(cocktail, index, max = 3) {
  const minor = new Set(["angostura", "orange_bitters", "absinthe", "salt", "saline"]);
  return cocktail.ingredients
    .filter((l) => l.role === "required" && !minor.has(l.ingredient))
    .map((l, i) => ({ l, i, v: typeof l.ml === "number" ? l.ml : 0 }))
    .sort((a, b) => b.v - a.v || a.i - b.i)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map(({ l }) => index.ingredientById.get(l.ingredient).name);
}

/** Text search over cocktail name, category and (alias-aware) ingredients. */
export function cocktailMatchesQuery(cocktail, query, index) {
  const q = normalizeName(query);
  if (!q) return true;
  const hay = [cocktail.name, cocktail.category, cocktail.technique, index.catalogue.glasses[cocktail.glass] || ""];
  for (const l of cocktail.ingredients) {
    const ing = index.ingredientById.get(l.ingredient);
    hay.push(ing.name, ing.recipeName, ...(ing.aliases || []), l.label || "");
    for (const s of index.stockByIngredient.get(l.ingredient) || []) hay.push(s.name);
  }
  const text = normalizeName(hay.join(" | "));
  return q.split(" ").every((word) => text.includes(word));
}

/** Format an amount for display. */
export function formatAmount(line) {
  if (typeof line.ml === "number") {
    const n = Number.isInteger(line.ml) ? String(line.ml) : String(line.ml).replace(/\.0+$/, "");
    return `${n} ml`;
  }
  return line.amount || "";
}
