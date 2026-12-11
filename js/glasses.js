// Line-art glassware, drawn in brass with the drink's colour inside.
// Used whenever a cocktail has no photograph (see "image" in catalogue.json).

const GLASS = {
  coupe: {
    liquid: "M23 33 Q50 66 77 33 Z",
    outline: "M17 29 Q50 74 83 29 M17 29 L83 29 M50 52 L50 101",
    base: 104,
  },
  nick_nora: {
    liquid: "M30.5 31 C31 50 40 57 50 57 C60 57 69 50 69.5 31 Z",
    outline: "M28 24 C28 52 39 60 50 60 C61 60 72 52 72 24 M28 24 L72 24 M50 60 L50 101",
    base: 104,
  },
  rocks: {
    liquid: "M26.3 60 L28.3 101.5 L71.7 101.5 L73.7 60 Z",
    outline: "M23 44 L27 104 L73 104 L77 44 Z",
    extra: '<rect x="38" y="52" width="20" height="20" rx="2" transform="rotate(-9 48 62)" class="ice"/>',
  },
  highball: {
    liquid: "M33.6 34 L35.8 103.5 L64.2 103.5 L66.4 34 Z",
    outline: "M32 18 L35 106 L65 106 L68 18 Z",
    extra: '<rect x="40" y="44" width="15" height="15" rx="2" transform="rotate(8 47 51)" class="ice"/><rect x="45" y="64" width="14" height="14" rx="2" transform="rotate(-6 52 71)" class="ice"/>',
  },
  collins: {
    liquid: "M35.4 30 L36.8 103.5 L63.2 103.5 L64.6 30 Z",
    outline: "M34 12 L36 106 L64 106 L66 12 Z",
    extra: '<rect x="41" y="40" width="14" height="14" rx="2" transform="rotate(8 48 47)" class="ice"/><rect x="45" y="62" width="13" height="13" rx="2" transform="rotate(-6 51 68)" class="ice"/>',
  },
  flute: {
    liquid: "M41.5 28 C40.5 52 43.5 64 50 67 C56.5 64 59.5 52 58.5 28 Z",
    outline: "M40 16 C38 50 42 66 50 70 C58 66 62 50 60 16 Z M50 70 L50 101",
    base: 104,
    extra: '<circle cx="48" cy="54" r="1.1" class="bubble"/><circle cx="52" cy="44" r="0.9" class="bubble"/><circle cx="49" cy="36" r="0.8" class="bubble"/>',
  },
  wine: {
    liquid: "M30.3 40 C31 56 39 63.5 50 63.5 C61 63.5 69 56 69.7 40 Z",
    outline: "M30 22 C28 54 38 66 50 66 C62 66 72 54 70 22 Z M50 66 L50 101",
    base: 104,
  },
  mug: {
    liquid: "M30.5 50 L31.6 100 Q31.8 102 34 102 L66 102 Q68.2 102 68.4 100 L69.5 50 Z",
    outline: "M28 38 L30 100 Q30.2 104 34 104 L66 104 Q69.8 104 70 100 L72 38 Z M71 52 C88 52 88 84 70 84",
  },
  shot: {
    liquid: "M37.3 74 L39.6 102 L60.4 102 L62.7 74 Z",
    outline: "M36 62 L39 104 L61 104 L64 62 Z",
  },
  irish_coffee: {
    liquid: "M33.4 46 L35.6 80 Q36 82 39 82 L61 82 Q64 82 64.4 80 L66.6 46 Z",
    outline: "M32 28 L35 80 Q35.6 84 40 84 L60 84 Q64.4 84 65 80 L68 28 Z M50 84 L50 99 M67 40 C80 40 80 64 66 64",
    base: 102,
    extra: '<path d="M33.1 38 L66.9 38 L66.6 46 L33.4 46 Z" class="cream"/>',
  },
};

const safeColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || "") ? c : "#c9a45c");

export function glassSVG(glass, color, { pending = false, title = "" } = {}) {
  const g = GLASS[glass] || GLASS.coupe;
  const base = g.base ? `<path d="M${50 - 15} ${g.base} Q50 ${g.base - 5} ${50 + 15} ${g.base}" class="line"/>` : "";
  const liquid = pending ? "" : `<path d="${g.liquid}" fill="${safeColor(color)}" class="liquid"/>`;
  return `<svg viewBox="0 0 100 120" class="glass${pending ? " is-pending" : ""}" role="img" aria-label="${title ? title.replace(/"/g, "&quot;") : "Glass illustration"}">
    ${liquid}${pending ? "" : g.extra || ""}
    <path d="${g.outline}" class="line"/>${base}
  </svg>`;
}
