/**
 * The portfolio model.
 *
 * The page this replaces was ~65% hand-written prose interleaved with markup,
 * which is why it drifted: one room in the walk order had no section at all, a
 * filmstrip caption said a bedroom option was "the terracotta direction" when
 * the data recorded it as "Moody Dark Bedroom — No, skip moody dark", and the
 * deployed copy silently rendered stills because its video directory was empty.
 *
 * The split that fixes all three:
 *
 *   data.json       what happened   (rooms, generations, prompts, feedback)
 *   reactions.json  what you chose  (favourites, notes)
 *   portfolio.json  what it means   (walk order, themes, palettes, prose)
 *   the filesystem  what exists     (which videos are actually there)
 *
 * Prose is genuinely prose — about nine paragraphs and fifteen short lines for
 * a five-room apartment — so it is authored, not generated. But it is authored
 * as DATA, which is the part that was missing. Nothing here reaches into HTML.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const PORTFOLIO_FILENAME = "portfolio.json";

/** A room gets the full treatment when there is enough to say about it. */
export const FULL_TREATMENT_REQUIRES = "a final design WITH an image, and a non-empty `palette`";

/** @typedef {{name: string, hex: string}} Swatch */
/** @typedef {{key: string, label: string, color: string}} Theme */
/**
 * One room's place in the finished story.
 * @typedef {Object} PortfolioSection
 * @property {string} id
 * @property {string} name
 * @property {Theme|null} theme
 * @property {string} narrative
 * @property {"full"|"brief"} treatment
 * @property {string|null} before
 * @property {string|null} after
 * @property {string|null} finalTitle
 * @property {Swatch[]} palette
 * @property {Piece[]} pieces
 * @property {ShoppingItem[]} shopping
 * @property {MediaEntry|null} video
 * @property {number} generationCount
 */
/** @typedef {{id: string, image: string, title: string, quote: string}} FilmstripItem */
/**
 * @typedef {Object} PortfolioConfigured
 * @property {true} configured
 * @property {string} title
 * @property {string} eyebrow
 * @property {string} subtitle
 * @property {{video: string|null, poster: string|null}} hero
 * @property {Record<string, any>} copy
 * @property {PortfolioSection[]} walk
 * @property {FilmstripItem[]} filmstrip
 * @property {{rooms: number, generations: number}} totals
 * @property {Record<string, unknown>|null} designDecisions
 * @property {string[]} gaps
 */
/** @typedef {{configured: false, reason: string}} PortfolioUnconfigured */
/** @typedef {{name: string, detail?: string, icon?: string}} Piece */
/** @typedef {{text: string, ordered?: boolean}} ShoppingItem */
/** @typedef {{name: string, kind: string, file: string, room?: string}} MediaEntry */

/**
 * Compose everything the portfolio page needs. Returns `configured: false`
 * rather than throwing when portfolio.json is absent — an unconfigured project
 * should be told how to start, not shown an error.
 *
 * @param {string} projectDir
 * @param {{rooms: import("./project.js").Room[], designDecisions: Record<string, unknown>|null}} project
 * @param {{video: any[], audio: any[]}} media
 * @param {Record<string, {verdict?: string, note?: string}>} reactions
 * @returns {Promise<PortfolioConfigured|PortfolioUnconfigured>}
 */
export async function buildPortfolio(projectDir, project, media, reactions) {
  /** @type {any} */
  let config;
  try {
    config = JSON.parse(await readFile(join(projectDir, PORTFOLIO_FILENAME), "utf-8"));
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") {
      return { configured: false, reason: `No ${PORTFOLIO_FILENAME} yet.` };
    }
    return { configured: false, reason: `${PORTFOLIO_FILENAME} is not valid JSON: ${/** @type {Error} */ (err).message}` };
  }

  const byId = indexGenerations(project.rooms);
  const roomsById = new Map(project.rooms.map((r) => [r.id, r]));

  // Walk order is its own field on purpose. `priority` looks like it would work
  // and does not: it is a generation budget (living 80, sink 2), while the walk
  // is spatial. Reusing it silently reorders the whole story.
  const walk = Array.isArray(config.walk) && config.walk.length
    ? config.walk.filter((/** @type {string} */ id) => roomsById.has(id))
    : project.rooms.map((r) => r.id);

  const videoByRoom = groupBy(media.video ?? [], (/** @type {MediaEntry} */ m) => m.room);
  /** @type {PortfolioSection[]} */
  const sections = [];

  for (const roomId of walk) {
    const room = /** @type {import("./project.js").Room} */ (roomsById.get(roomId));
    const spec = config.rooms?.[roomId] ?? {};
    const final = spec.final ? byId.get(spec.final) : undefined;
    const palette = Array.isArray(spec.palette) ? spec.palette.filter(isSwatch) : [];
    const pieces = Array.isArray(spec.pieces)
      ? spec.pieces.filter((/** @type {Piece} */ p) => p && typeof p.name === "string" && p.name)
      : [];

    // Two treatments, derived from one rule rather than decided per room. The
    // original had three ad-hoc tiers, which is how a room ended up with a node
    // in the concept flow and no section anywhere on the page.
    //
    // Keyed on the IMAGE, not merely on a `final` id: a final pointing at a
    // pending or failed generation would otherwise produce a full room — palette,
    // pieces, video — with no design in it. "full" has to mean renderable.
    const treatment = final?.image && palette.length > 0 ? "full" : "brief";

    sections.push({
      id: room.id,
      name: room.name ?? room.id,
      theme: resolveTheme(config, spec.theme),
      narrative: typeof spec.narrative === "string" ? spec.narrative : "",
      treatment,
      before: room.reference ?? null,
      after: final?.image ?? null,
      finalTitle: final?.title ?? null,
      palette,
      pieces,
      shopping: Array.isArray(spec.shopping)
        ? spec.shopping.filter((/** @type {ShoppingItem} */ s) => s && typeof s.text === "string" && s.text)
        : [],
      // Only media that is actually on disk reaches here — scanMedia already
      // dropped anything declared-but-missing.
      video: pickVideo(videoByRoom.get(room.id) ?? [], spec.video),
      generationCount: room.generations.length,
    });
  }

  return {
    configured: true,
    title: config.title ?? "Portfolio",
    eyebrow: config.eyebrow ?? "",
    subtitle: config.subtitle ?? "",
    hero: buildHero(config, media, byId),
    copy: config.sections ?? {},
    walk: sections,
    filmstrip: buildFilmstrip(config, byId, reactions),
    totals: {
      rooms: project.rooms.length,
      generations: project.rooms.reduce((n, r) => n + r.generations.length, 0),
    },
    designDecisions: project.designDecisions,
    // Surfaced so the page can say what is missing instead of rendering a gap.
    gaps: findGaps(sections, config),
  };
}

/**
 * Filmstrip entries carry the client's OWN words, verbatim.
 *
 * The page this replaces hand-paraphrased them into captions and got one
 * backwards — it presented a rejected option as a liked direction. A caption is
 * either what was actually said or it is nothing.
 */
/**
 * @param {any} config
 * @param {Map<string, any>} byId
 * @param {Record<string, {verdict?: string, note?: string}>} reactions
 */
function buildFilmstrip(config, byId, reactions) {
  /** @type {string[]} */
  let ids = Array.isArray(config.filmstrip) ? config.filmstrip : [];

  // Unconfigured, fall back to what the reviewer actually favourited in studio.
  if (ids.length === 0) {
    ids = Object.entries(reactions)
      .filter(([, r]) => r?.verdict === "favorite")
      .map(([id]) => id);
  }

  /** @type {FilmstripItem[]} */
  const out = [];
  for (const id of ids) {
    const generation = byId.get(id);
    if (!generation?.image) continue;
    const reaction = reactions[id];
    out.push({
      id,
      image: generation.image,
      title: generation.title ?? id,
      // Precedence is deliberate: a note written while reviewing is more
      // considered than the transcript line, but both are the client's words.
      quote: reaction?.note || generation.feedback || "",
    });
  }
  return out;
}

/**
 * @param {any} config
 * @param {{video: MediaEntry[], audio: MediaEntry[]}} media
 * @param {Map<string, any>} byId
 */
function buildHero(config, media, byId) {
  const hero = config.hero ?? {};
  const poster = hero.poster ? byId.get(hero.poster)?.image ?? hero.poster : null;
  const declared = hero.video
    ? (media.video ?? []).find((/** @type {any} */ v) => v.file === hero.video)
    : null;
  return { video: declared?.file ?? null, poster };
}

/** @param {MediaEntry[]} candidates @param {string|undefined} preferred */
function pickVideo(candidates, preferred) {
  if (preferred) return candidates.find((c) => c.file === preferred) ?? null;
  // A transform reads better than an ambient loop as a section's centrepiece.
  return candidates.find((c) => c.kind === "transform") ?? candidates[0] ?? null;
}

/**
 * @param {any} config
 * @param {string|undefined} key
 * @returns {Theme|null}
 */
function resolveTheme(config, key) {
  if (!key) return null;
  const theme = config.themes?.[key];
  if (!theme) return null;
  return { key, label: theme.label ?? key, color: theme.color ?? "#6b6157" };
}

/**
 * What the page cannot honestly render. Reported rather than papered over, so a
 * half-finished portfolio says so instead of quietly dropping a room.
 */
/** @param {any[]} sections @param {any} config */
function findGaps(sections, config) {
  /** @type {string[]} */
  const gaps = [];
  for (const section of sections) {
    if (!section.narrative) gaps.push(`${section.name}: no narrative written`);
    if (!section.after) gaps.push(`${section.name}: no final design chosen (set rooms.${section.id}.final)`);
    else if (section.treatment === "brief" && section.palette.length === 0) {
      gaps.push(`${section.name}: brief treatment — add a palette for the full one`);
    }
  }
  if (!config.title) gaps.push("no title");
  return gaps;
}

/** @param {import("./project.js").Room[]} rooms */
function indexGenerations(rooms) {
  /** @type {Map<string, import("./project.js").Generation>} */
  const byId = new Map();
  for (const room of rooms) for (const generation of room.generations) byId.set(generation.id, generation);
  return byId;
}

/**
 * @template T
 * @param {T[]} list
 * @param {(item: T) => string|undefined} key
 * @returns {Map<string, T[]>}
 */
function groupBy(list, key) {
  /** @type {Map<string, T[]>} */
  const map = new Map();
  for (const item of list) {
    const k = key(item);
    if (!k) continue;
    const bucket = map.get(k);
    if (bucket) bucket.push(item);
    else map.set(k, [item]);
  }
  return map;
}

/** @param {any} value @returns {value is Swatch} */
function isSwatch(value) {
  return value && typeof value.name === "string" && /^#[0-9a-f]{3,8}$/i.test(value.hex ?? "");
}

/**
 * Scaffold a portfolio.json from what the project already knows.
 *
 * It fills in everything derivable — walk order, room ids, a guessed final,
 * a filmstrip seeded from what was favourited in studio — and leaves the prose
 * fields empty. Empty rather than lorem: a blank narrative is visible in `gaps`,
 * whereas placeholder text ships.
 *
 * @param {{rooms: import("./project.js").Room[]}} project
 * @param {Record<string, {verdict?: string}>} reactions
 */
export function scaffoldPortfolio(project, reactions) {
  /** @type {Record<string, any>} */
  const rooms = {};
  for (const room of project.rooms) {
    rooms[room.id] = {
      theme: "",
      final: guessFinal(room, reactions),
      narrative: "",
      palette: [],
      pieces: [],
      shopping: [],
    };
  }

  return {
    title: "",
    eyebrow: "",
    subtitle: "",
    hero: { poster: "", video: "" },
    sections: {
      concept: { title: "The Concept", body: "" },
      canvas: { title: "The Canvas", body: "" },
      exploration: { title: "The Exploration", body: "" },
      journey: { title: "The Complete Journey", tagline: "" },
    },
    themes: {},
    // Spatial order — the sequence someone walks through the home, which is not
    // the same as `priority` in data.json.
    walk: project.rooms.map((r) => r.id),
    rooms,
    filmstrip: Object.entries(reactions)
      .filter(([, r]) => r?.verdict === "favorite")
      .map(([id]) => id),
  };
}

/**
 * Best guess at a room's final design, in descending order of how much it
 * actually means: what the reviewer favourited, then an explicit `-final` id,
 * then nothing. Never guesses from feedback text — "WINNER" appears on more
 * than one generation in a real project.
 *
 * @param {import("./project.js").Room} room
 * @param {Record<string, {verdict?: string}>} reactions
 */
function guessFinal(room, reactions) {
  const favorite = room.generations.filter((g) => reactions[g.id]?.verdict === "favorite").at(-1);
  if (favorite) return favorite.id;
  const named = room.generations.filter((g) => /final/i.test(g.id) || /final/i.test(g.title ?? "")).at(-1);
  return named?.id ?? "";
}
