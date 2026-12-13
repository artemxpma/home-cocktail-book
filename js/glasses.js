// Line-art glassware, drawn in brass with the drink's colour inside.
// Used whenever a cocktail has no photograph (see "image" in catalogue.json).
// Glass ids match catalogue.json → glasses.

const foot = (y, w = 15) => `<path d="M${50 - w} ${y} Q50 ${y - 5} ${50 + w} ${y}" class="line"/>`;

const GLASS = {
  // Shallow, wide bowl on a stem.
  coupe: {
    liquid: "M18.6 38 C20.5 50 35 55.6 50 55.6 C65 55.6 79.5 50 81.4 38 Z",
    outline: "M16 31 C17 50 34 58 50 58 C66 58 83 50 84 31 Z M50 58 L50 101",
    after: foot(104),
  },
  // Short, heavy tumbler with a thick base.
  rocks: {
    liquid: "M26.4 58 L28.5 96 L71.5 96 L73.6 58 Z",
    outline: "M23 42 L27 104 L73 104 L77 42 Z M28.5 96 L71.5 96",
    extra: '<rect x="38" y="51" width="20" height="20" rx="2" transform="rotate(-9 48 61)" class="ice"/>',
  },
  // Tall, straight glass.
  highball: {
    liquid: "M33.6 30 L35.6 99 L64.4 99 L66.4 30 Z",
    outline: "M32 12 L35 106 L65 106 L68 12 Z M35.6 99 L64.4 99",
    extra: '<rect x="40" y="40" width="15" height="15" rx="2" transform="rotate(8 47 47)" class="ice"/><rect x="45" y="62" width="14" height="14" rx="2" transform="rotate(-6 52 69)" class="ice"/>',
  },
  // Ceramic tiki mug with a carved mask face, mint and a lime wheel.
  mai_tai: {
    solid: "M29 28 L31.5 100 Q31.8 104 36 104 L64 104 Q68.2 104 68.5 100 L71 28 Z",
    solidClass: "ceramic",
    outline: "M29 28 L31.5 100 Q31.8 104 36 104 L64 104 Q68.2 104 68.5 100 L71 28 Z M29 28 L71 28 M29.5 40 L70.5 40",
    extra: '<path d="M34 48 Q41 43 47 48 M53 48 Q59 43 66 48" class="carve"/>'
      + '<ellipse cx="41" cy="54.5" rx="4.6" ry="3.4" class="socket"/><ellipse cx="59" cy="54.5" rx="4.6" ry="3.4" class="socket"/>'
      + '<path d="M50 50 L50 69 Q50 73 45.5 72 M50 69 Q50 73 54.5 72" class="carve"/>'
      + '<path d="M37 79 Q50 85 63 79 L62 90 Q50 96 38 90 Z" class="mouth"/>'
      + '<path d="M42 81 L42 92.2 M46 82.4 L46 93.8 M50 82.9 L50 94.2 M54 82.4 L54 93.8 M58 81 L58 92.2" class="teeth"/>'
      + '<path d="M60 28 L69 4" class="straw"/>'
      + '<path d="M44 28 C45 18 51 14 57 13 C55 19 51 24 44 28 Z M44 28 C40 19 34 17 29 17 C31 23 37 27 44 28 Z" class="mint"/>'
      + '<path d="M31 29 A9 9 0 0 1 46 22 Z" class="lime"/>',
  },
  // Small tulip bowl on a stem.
  shot: {
    liquid: "M37.2 52 L40.6 71 Q50 76 59.4 71 L62.8 52 Z",
    outline: "M36 44 L40 72 Q50 78 60 72 L64 44 Z M50 76 L50 100",
    after: foot(103, 12),
  },
  // Hammered copper barrel mug with a lime wedge.
  mug: {
    solidClass: "copper",
    solid: "M31 38 C27 58 27 86 32 104 L68 104 C73 86 73 58 69 38 Z",
    outline: "M31 38 C27 58 27 86 32 104 L68 104 C73 86 73 58 69 38 Z M31 38 L69 38 M70.5 50 C87 50 89 84 70.5 88 M70.8 56 C81 57 82 79 70.6 81",
    extra: '<circle cx="40" cy="56" r="1.4" class="dent"/><circle cx="56" cy="62" r="1.6" class="dent"/><circle cx="46" cy="74" r="1.3" class="dent"/><circle cx="60" cy="84" r="1.5" class="dent"/><circle cx="38" cy="90" r="1.3" class="dent"/><circle cx="52" cy="94" r="1.2" class="dent"/>'
      + '<path d="M36 38 A11 11 0 0 1 54 31 Z" class="lime"/>',
  },
  // Plain cup and saucer with steam; a cream top only for drinks made with cream.
  cup: {
    liquid: "M29 62 L31.4 88 Q32.4 95 40 95 L60 95 Q67.6 95 68.6 88 L71 62 Z",
    outline: "M28 56 L31 88 Q32 97 40 97 L60 97 Q68 97 69 88 L72 56 Z M70.7 64 C84 64 85 84 69.4 85 M16 102 Q50 108 84 102",
    cream: '<path d="M28.6 58 L71.4 58 L70.8 66 L29.2 66 Z" class="cream"/>',
    extra: '<path d="M42 48 C38 43 46 39 42 33 M52 48 C48 43 56 39 52 33" class="steam"/>',
  },
  // Rounded wine glass on a tall stem.
  wine: {
    liquid: "M28.9 42 C29.5 57 37 65.5 50 66 C63 65.5 70.5 57 71.1 42 Z",
    outline: "M32 20 C24 40 28 66 50 68 C72 66 76 40 68 20 Z M50 68 L50 101",
    after: foot(104),
    extra: '<rect x="42" y="47" width="12" height="12" rx="2" transform="rotate(10 48 53)" class="ice"/>',
  },
  // Nonic beer glass: short and wide, bulge near the top, salted rim, foam head and a lime wedge.
  pint: {
    liquid: "M27.2 43 L27.6 47 Q25 51 27 57 L31.9 103 L68.1 103 L73 57 Q75 51 72.4 47 L72.8 43 Z",
    outline: "M26 30 L26.5 46 Q23.5 51 25.8 57 L31 106 L69 106 L74.2 57 Q76.5 51 73.5 46 L74 30 Z M31.8 101 L68.2 101",
    extra: '<path d="M27.1 36 L72.9 36 L72.8 43 L27.2 43 Z" class="foam"/>'
      + '<rect x="36" y="60" width="14" height="14" rx="2" transform="rotate(8 43 67)" class="ice"/><rect x="51" y="76" width="13" height="13" rx="2" transform="rotate(-7 57 82)" class="ice"/>'
      + '<path d="M26 30.6 L74 30.6" class="salt"/>'
      + '<path d="M63 31 A10 10 0 0 1 79 25 Z" class="lime"/>',
  },
  // Margarita glass: wide flared brim over a small lower bowl ("upside-down sombrero"),
  // half-salted rim and a lime wheel.
  margarita: {
    liquid: "M15.6 34 C19 40 28 43.5 38.2 45.4 C36.6 53.6 41.6 58.6 50 59 C58.4 58.6 63.4 53.6 61.8 45.4 C72 43.5 81 40 84.4 34 Z",
    outline: "M12 27 C14 38 26 43 36 45 C34 55 40 61.5 50 62 C60 61.5 66 55 64 45 C74 43 86 38 88 27 Z M50 62 L50 101",
    after: foot(104),
    extra: '<path d="M12.5 27.6 L50 27.6" class="salt"/>'
      + '<circle cx="80" cy="21" r="7.5" class="lime"/>'
      + '<path d="M80 14.5 L80 27.5 M73.5 21 L86.5 21 M75.4 16.4 L84.6 25.6 M84.6 16.4 L75.4 25.6" class="lime-spokes"/>',
  },
};

const safeColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || "") ? c : "#c9a45c");

export const GLASS_IDS = Object.keys(GLASS);

export function glassSVG(glass, color, { pending = false, title = "", cream = false } = {}) {
  const g = GLASS[glass] || GLASS.coupe;
  let fill = "";
  if (!pending) {
    if (g.solid) fill = `<path d="${g.solid}" class="${g.solidClass || "copper"}"/>`;
    else fill = `<path d="${g.liquid}" fill="${safeColor(color)}" class="liquid"/>`;
  }
  return `<svg viewBox="0 0 100 120" class="glass glass-${glass}${pending ? " is-pending" : ""}" role="img" aria-label="${title ? title.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]) : "Glass illustration"}">
    ${fill}${pending ? "" : (cream && g.cream) || ""}${pending ? "" : g.extra || ""}
    <path d="${g.outline}" class="line"/>${g.after || ""}
  </svg>`;
}
