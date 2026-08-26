/**
 * Reading a design project off disk.
 *
 * The one rule that shapes this whole file: **studio never writes data.json.**
 * That file is owned by Claude and the `designer` CLI, whose store loads the
 * whole document at process start and writes it back wholesale with no lock and
 * no version check — last-writer-wins across processes. A 10-image batch issues
 * ~30 full-document writes, so anything else holding a copy and saving it would
 * lose data essentially every time, silently, leaving valid JSON on disk.
 *
 * So studio reads, and keeps its own state in a sidecar (see reactions.js).
 *
 * The second rule: the parsed document is passed through untouched. `data.json`
 * carries keys that appear in neither the CLI's typedefs nor its docs —
 * `designDecisions` at the top level, and `notes` / `currentState` /
 * `openQuestions` on every room, which together are most of the descriptive
 * content. They survive today only because the CLI round-trips the whole object.
 * Projecting through a typed model would delete them. We normalize for reading
 * and never re-serialize.
 */

import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

/** @typedef {{id: string, title?: string, status?: string, image?: string, prompt?: string, reasoning?: string, timestamp?: string, feedback?: string, seed?: number, jobId?: string, error?: string}} Generation */
/** @typedef {{id: string, name?: string, priority?: number, reference?: string, notes?: string, currentState?: Record<string, unknown>, openQuestions?: string[], generations: Generation[]}} Room */
/** @typedef {{name: string, kind: string, file: string, room?: string, prompt?: string, duration?: number, timestamp?: string}} MediaEntry */

export class ProjectError extends Error {
  /** @param {string} message @param {string} [hint] */
  constructor(message, hint) {
    super(message);
    this.name = "ProjectError";
    this.hint = hint;
  }
}

/**
 * Load and normalize data.json for reading.
 *
 * Normalizing is deliberately shallow — it fills in what the UI iterates over
 * and touches nothing else, so unknown keys ride along untouched.
 *
 * @param {string} dataPath
 * @returns {Promise<{raw: unknown, rooms: Room[], designDecisions: Record<string, unknown>|null, lastUpdated: string|null}>}
 */
export async function loadProjectData(dataPath) {
  let text;
  try {
    text = await readFile(dataPath, "utf-8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") {
      throw new ProjectError(
        `No data.json at ${dataPath}`,
        "Run studio from a project directory, or pass --project <dir>.",
      );
    }
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    // The CLI writes atomically, so a torn read should be impossible — but a
    // hand-edit mid-session is not, and the caller keeps last-good data on screen
    // rather than blanking the page.
    throw new ProjectError(
      `data.json is not valid JSON: ${/** @type {Error} */ (err).message}`,
      "It may be mid-edit. Studio keeps showing the last good version.",
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ProjectError("data.json must contain a JSON object.");
  }

  const doc = /** @type {Record<string, unknown>} */ (parsed);
  const rooms = Array.isArray(doc.rooms) ? doc.rooms : [];

  return {
    raw: parsed,
    rooms: rooms.filter(isRoomish).map(normalizeRoom),
    designDecisions:
      doc.designDecisions && typeof doc.designDecisions === "object"
        ? /** @type {Record<string, unknown>} */ (doc.designDecisions)
        : null,
    lastUpdated: typeof doc.lastUpdated === "string" ? doc.lastUpdated : null,
  };
}

/** @param {unknown} value @returns {boolean} */
function isRoomish(value) {
  return !!value && typeof value === "object" && typeof (/** @type {Room} */ (value)).id === "string";
}

/** @param {any} room @returns {Room} */
function normalizeRoom(room) {
  const generations = Array.isArray(room.generations) ? room.generations : [];
  return {
    ...room,
    name: typeof room.name === "string" && room.name ? room.name : room.id,
    generations: generations.filter(
      (/** @type {any} */ g) => g && typeof g === "object" && typeof g.id === "string",
    ),
  };
}

// ---- media -----------------------------------------------------------------

const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov"];
const AUDIO_EXTENSIONS = [".mp3", ".wav", ".flac", ".m4a"];

/**
 * Build the media manifest: **the filesystem decides what exists, data.json
 * decides what it means.**
 *
 * The hand-built portfolio had this backwards — it hardcoded paths and wrapped
 * every `<video>` in poster images, error listeners and readyState timeouts to
 * survive files that weren't there. The deployed copy shipped with an empty
 * video directory and silently rendered stills, with nothing to say so.
 *
 * Here a file that is not on disk simply does not appear, so consumers never
 * need a fallback: if it is in this list, it is playable.
 *
 * @param {string} projectDir
 * @param {unknown} rawData the parsed data.json, for its optional `media` block
 * @returns {Promise<{video: MediaEntry[], audio: MediaEntry[], unregistered: string[]}>}
 */
export async function scanMedia(projectDir, rawData) {
  const declared = readDeclaredMedia(rawData);
  /** @type {string[]} */
  const unregistered = [];

  const video = await collect(projectDir, "generated/video", VIDEO_EXTENSIONS, declared.video, unregistered);
  const audio = await collect(projectDir, "generated/audio", AUDIO_EXTENSIONS, declared.audio, unregistered);
  return { video, audio, unregistered };
}

/** @param {unknown} rawData */
function readDeclaredMedia(rawData) {
  const media = /** @type {any} */ (rawData)?.media;
  const pick = (/** @type {string} */ key) => {
    const list = media?.[key];
    return Array.isArray(list) ? list.filter((e) => e && typeof e.file === "string") : [];
  };
  return { video: pick("video"), audio: pick("audio") };
}

/**
 * @param {string} projectDir
 * @param {string} relDir
 * @param {string[]} extensions
 * @param {any[]} declared
 * @param {string[]} unregistered
 * @returns {Promise<MediaEntry[]>}
 */
async function collect(projectDir, relDir, extensions, declared, unregistered) {
  /** @type {string[]} */
  let names;
  try {
    names = await readdir(join(projectDir, relDir));
  } catch {
    return []; // no directory means no media of this kind — not an error
  }

  const byFile = new Map(declared.map((e) => [e.file, e]));
  /** @type {MediaEntry[]} */
  const out = [];

  for (const name of names.sort()) {
    if (name.startsWith(".")) continue;
    if (!extensions.some((ext) => name.toLowerCase().endsWith(ext))) continue;
    const file = `${relDir}/${name}`;
    const entry = byFile.get(file);
    if (entry) {
      out.push({ ...entry, file });
    } else {
      // On disk but not in the manifest: usable, but we know nothing about what
      // it is. Surfaced so `designer backfill-media` can give it meaning.
      unregistered.push(file);
      out.push({ name: baseName(name), kind: "unknown", file });
    }
  }
  return out;
}

/** @param {string} name */
function baseName(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

// ---- paths -----------------------------------------------------------------

/**
 * Resolve a project-relative path, refusing anything that lexically escapes the
 * project: `..`, absolute paths, and NUL bytes.
 *
 * This is a LEXICAL check only. `resolve()` does not follow symlinks, so a link
 * inside the project pointing outside it resolves to a contained path and passes
 * here. Any caller that serves the result must ALSO compare `realpath(target)`
 * against `realpath(projectDir)` — `sendProjectFile` in server.js does, and that
 * is what actually contains `/files/*`.
 *
 * Returns null rather than throwing so callers answer 404, which tells a prober
 * nothing about what does exist.
 *
 * @param {string} projectDir
 * @param {string} relPath
 * @returns {string|null}
 */
export function resolveInProject(projectDir, relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) return null;
  if (relPath.includes("\0")) return null;
  const root = resolve(projectDir);
  const target = resolve(root, relPath);
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

/**
 * Whether a `designer` run looks active, from the presence of a generation the
 * CLI has claimed but not finished. Studio does not write data.json, so this is
 * only advisory — the UI uses it to explain why new cards are appearing.
 *
 * @param {Room[]} rooms
 * @returns {{active: boolean, count: number}}
 */
export function generationInFlight(rooms) {
  let count = 0;
  for (const room of rooms) {
    for (const gen of room.generations) if (gen.status === "generating") count++;
  }
  return { active: count > 0, count };
}

/** @param {string} projectDir @returns {Promise<boolean>} */
export async function isDirectory(projectDir) {
  try {
    return (await stat(projectDir)).isDirectory();
  } catch {
    return false;
  }
}
