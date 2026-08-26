/**
 * The design directions the app can explore, and how a prompt is built from one.
 *
 * This is the part that used to live in CLAUDE.md as instructions for a person's
 * Claude session — "generate 8-12 diverse options, cast a wide net, vary colour
 * and furniture and plant level". In a product there is no Claude in the request
 * path, so the judgement has to be encoded. Encoding it also makes it testable,
 * which prose never was.
 *
 * A direction is deliberately opinionated and concrete: naming actual materials
 * and colours produces a recognisably different room, where an abstract label
 * ("modern", "cozy") produces the model's average of everything.
 *
 * Every prompt is composed against the user's own photo, so each one carries the
 * fixed-element rules — keep the floor, the windows, the built-ins. Those are the
 * constraints a redesign is useless without, and they are the same for every
 * direction, so they live here once rather than in eight prompt strings.
 */

/**
 * @typedef {Object} Direction
 * @property {string} id
 * @property {string} name
 * @property {string} blurb        one line, shown in the picker
 * @property {string} palette      colours and materials, in the model's language
 * @property {string} furniture    the pieces that define the look
 * @property {string} detail       the finishing layer — plants, textiles, light
 * @property {string} mood         lighting and atmosphere
 * @property {string} accent       a hex, for the UI chip only — never sent
 */

/** @type {Direction[]} */
export const DIRECTIONS = [
  {
    id: "japandi",
    name: "Japandi",
    blurb: "Low, calm, wabi-sabi. Warm minimalism with nothing spare.",
    palette: "warm oatmeal, pale oak, charcoal accents, unbleached linen",
    furniture: "a low-profile cream sofa, an organic-edged oak coffee table, floor cushions",
    detail: "ceramic vases, dried reeds, a single branch, sheer linen curtains",
    mood: "soft even daylight, matte finishes, uncluttered surfaces",
    accent: "#b9a68c",
  },
  {
    id: "urban-greenhouse",
    name: "Urban Greenhouse",
    blurb: "Plants as architecture. The room reads as a living thing.",
    palette: "deep greens, terracotta, cream, raw wood",
    furniture: "a cream sofa, a rattan chair, a round jute rug, plant stands at three heights",
    detail: "dense foliage — monstera, fiddle leaf fig, trailing pothos — in terracotta and cream pots",
    mood: "bright filtered daylight, lush and humid, leaves breaking the window light",
    accent: "#4a6b4f",
  },
  {
    id: "desert-modern",
    name: "Desert Modern",
    blurb: "Sun-bleached earth tones and long afternoon shadows.",
    palette: "sand, rust, terracotta, travertine, warm off-white",
    furniture: "a sand-coloured sofa, a travertine or pale wood coffee table, a low woven pouf",
    detail: "pampas grass, rust and cream cushions, a flat-weave patterned rug, ceramic vessels",
    mood: "golden-hour warmth, long soft shadows, dry clear light",
    accent: "#c07d56",
  },
  {
    id: "coastal-calm",
    name: "Coastal Calm",
    blurb: "Bright, airy, salt-washed. Everything a shade lighter.",
    palette: "white, pale blue, driftwood grey, natural jute",
    furniture: "a white linen sofa, a driftwood coffee table, a pale jute rug",
    detail: "blue and cream cushions, a fiddle leaf fig, simple ceramics, sheer white curtains",
    mood: "bright airy daylight, cool clean light, breezy and open",
    accent: "#7fa3b8",
  },
  {
    id: "moody-warm",
    name: "Moody Warm",
    blurb: "Deep colour and low light. A room for the evening.",
    palette: "rust, forest green, walnut, aged brass, deep cream",
    furniture: "a rust or emerald velvet sofa, a walnut coffee table, a leather accent chair",
    detail: "pillar candles, dried flowers, a deep-pile rug, an amber table lamp",
    mood: "dramatic warm lamplight, pools of light, rich saturated shadow",
    accent: "#8c4a3a",
  },
  {
    id: "mid-century",
    name: "Mid-Century Modern",
    blurb: "Tapered legs, bold colour, confident geometry.",
    palette: "mustard, teal, walnut, cream, brass",
    furniture: "a mustard or teal sofa with tapered walnut legs, a hairpin-leg coffee table",
    detail: "a geometric rug, a brass arc lamp, abstract wall art, a rubber plant",
    mood: "clean bright light, crisp edges, retro-modern optimism",
    accent: "#c9922f",
  },
  {
    id: "scandi-minimal",
    name: "Scandinavian Minimal",
    blurb: "Pale wood and white. Quiet, functional, light-filled.",
    palette: "white, pale birch, soft grey, natural wool",
    furniture: "a light grey or cream sofa, birch side tables, a wool rug",
    detail: "a few well-chosen ceramics, one large plant, simple white curtains, clean surfaces",
    mood: "abundant natural light, matte white walls, calm and spare",
    accent: "#d5d2cb",
  },
  {
    id: "bohemian",
    name: "Bohemian",
    blurb: "Layered pattern and texture. Collected, not decorated.",
    palette: "cream, ochre, rust, indigo, mixed warm neutrals",
    furniture: "a cream sectional, floor poufs, a low carved wood table",
    detail: "layered rugs, mixed-pattern cushions, macrame, trailing plants, a woven wall hanging",
    mood: "warm ambient light, rich texture everywhere, relaxed and full",
    accent: "#b5763f",
  },
];

/** "a" or "an", so a composed prompt never reads "a Urban Greenhouse". */
/** @param {string} word */
function article(word) {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

/** @param {string} id */
export function directionById(id) {
  return DIRECTIONS.find((d) => d.id === id);
}

/**
 * Pick `count` directions that are as different from each other as possible.
 *
 * The catalog is ordered so that neighbours are similar (japandi next to
 * greenhouse, coastal next to scandi), so striding across it rather than taking
 * a prefix is what makes a round of four actually look like four options instead
 * of four variations. `seed` keeps a re-roll from returning the same set.
 *
 * @param {number} count
 * @param {number} [seed]
 * @returns {Direction[]}
 */
export function spread(count, seed = 0) {
  const n = Math.min(Math.max(1, count), DIRECTIONS.length);
  const stride = Math.max(1, Math.round(DIRECTIONS.length / n));
  /** @type {Direction[]} */
  const picked = [];
  const used = new Set();
  for (let i = 0; i < n; i++) {
    let index = (seed + i * stride) % DIRECTIONS.length;
    // Collisions happen when stride divides the length; walk forward to the next
    // unused entry rather than returning a short round.
    while (used.has(index)) index = (index + 1) % DIRECTIONS.length;
    used.add(index);
    picked.push(DIRECTIONS[index]);
  }
  return picked;
}

/**
 * What the model must not change. The whole value of redesigning from a photo is
 * that the result is *this* room — get this wrong and you have generated a
 * stock image of a nice room instead.
 */
const KEEP_FIXED =
  "Keep the room's existing architecture exactly: the same walls, windows, " +
  "window frames, doors, flooring, ceiling, and any built-in features such as " +
  "fireplaces, radiators, vents or shelving. Keep the camera position, framing " +
  "and perspective identical to the photo. Do not add or remove windows or doors.";

const REMOVE_CLUTTER =
  "Remove temporary clutter — boxes, bags, cables, laundry, packaging — and any " +
  "furniture being replaced.";

/**
 * Compose the prompt for one option.
 *
 * @param {Object} args
 * @param {Direction} args.direction
 * @param {string} args.roomType   e.g. "living room"
 * @param {string} [args.keep]     anything the user said stays
 * @param {string} [args.avoid]    anything the user said they dislike
 * @param {string} [args.note]     free-form steer, used when refining
 * @returns {string}
 */
export function composePrompt({ direction, roomType, keep, avoid, note }) {
  const parts = [
    `Redesign this ${roomType} in ${article(direction.name)} ${direction.name} style.`,
    `Palette and materials: ${direction.palette}.`,
    `Furniture: ${direction.furniture}.`,
    `Details: ${direction.detail}.`,
    `Lighting and mood: ${direction.mood}.`,
    KEEP_FIXED,
    REMOVE_CLUTTER,
  ];
  if (keep?.trim()) parts.push(`Keep these existing items, they are staying: ${keep.trim()}.`);
  if (avoid?.trim()) parts.push(`Avoid entirely: ${avoid.trim()}.`);
  if (note?.trim()) parts.push(`Additional direction: ${note.trim()}.`);
  parts.push("Photorealistic interior photography, natural proportions, believable scale.");
  return parts.join(" ");
}

/**
 * Compose a refinement of an option the user liked.
 *
 * Refining is a different job from exploring: the direction is settled and the
 * point is a controlled change, so the prompt leads with what to preserve rather
 * than with the style. Starting from the chosen IMAGE rather than the original
 * photo is what keeps everything the user already approved.
 *
 * @param {Object} args
 * @param {string} args.roomType
 * @param {string} args.change   what the user asked to change
 * @returns {string}
 */
export function composeRefinement({ roomType, change }) {
  return [
    `Refine this ${roomType} image. Keep the overall design, palette, furniture layout,`,
    `camera angle and lighting exactly as they are.`,
    `Make only this change: ${change.trim()}.`,
    KEEP_FIXED,
    "Photorealistic interior photography, natural proportions, believable scale.",
  ].join(" ");
}
