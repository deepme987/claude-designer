/**
 * `reactions.json` — the one file studio owns.
 *
 * Why a sidecar instead of writing feedback into data.json: the CLI's store
 * loads that document at process start and writes the whole thing back with no
 * lock and no version check. Two writers means last-writer-wins on the entire
 * file, and a generate batch saves ~30 times, so a second writer loses
 * essentially every time — silently, leaving valid JSON behind. Owning a
 * separate file removes the race instead of trying to win it.
 *
 * It is also a capability gain over what it replaces. The old review page kept
 * favorites in `localStorage` under `fb_<id>`, so reactions died with the
 * browser profile and Claude could never read them. A file in the project
 * directory is durable, greppable, and something Claude can act on.
 *
 * Written with the same temp-then-rename dance the CLI uses, so a reader never
 * sees a torn file, plus the two things the CLI's writer gets wrong: every write
 * is fsynced before the rename, and a failed write does not poison the chain.
 */

import { open, readFile, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

export const REACTIONS_FILENAME = "reactions.json";
const SCHEMA_VERSION = 1;

/** The three states a generation can be in. Absent means untriaged. */
export const VERDICTS = /** @type {const} */ (["favorite", "pass"]);

/** @typedef {{verdict?: "favorite"|"pass", note?: string, updatedAt: string}} Reaction */
/** @typedef {{version: number, reactions: Record<string, Reaction>}} ReactionsDoc */

/** @param {unknown} value @returns {value is "favorite"|"pass"} */
export function isVerdict(value) {
  return typeof value === "string" && /** @type {readonly string[]} */ (VERDICTS).includes(value);
}

export class ReactionStore {
  /**
   * @param {string} filePath
   * @param {ReactionsDoc} doc
   * @param {() => string} now
   */
  constructor(filePath, doc, now = () => new Date().toISOString()) {
    this.filePath = filePath;
    this.doc = doc;
    this.now = now;
    /** Serializes this process's writes so two requests can't interleave. */
    this.writeChain = /** @type {Promise<void>} */ (Promise.resolve());
  }

  /**
   * Open the sidecar, creating an empty one in memory when it is absent. A
   * malformed file is NOT silently reset — that would throw away a user's
   * reactions on a stray character. It surfaces, and the caller decides.
   *
   * @param {string} projectDir
   * @param {{now?: () => string}} [opts]
   */
  static async open(projectDir, opts = {}) {
    const filePath = join(projectDir, REACTIONS_FILENAME);
    /** @type {ReactionsDoc} */
    let doc = { version: SCHEMA_VERSION, reactions: {} };

    try {
      const parsed = JSON.parse(await readFile(filePath, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const reactions = /** @type {any} */ (parsed).reactions;
        doc = {
          version: SCHEMA_VERSION,
          reactions:
            reactions && typeof reactions === "object" && !Array.isArray(reactions)
              ? sanitizeAll(reactions)
              : {},
        };
      }
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code;
      if (code !== "ENOENT") {
        throw new Error(
          `${filePath} exists but could not be read: ${/** @type {Error} */ (err).message}. ` +
            `Move it aside to start fresh — studio will not overwrite it.`,
        );
      }
    }

    return new ReactionStore(filePath, doc, opts.now);
  }

  /** @param {string} generationId @returns {Reaction|undefined} */
  get(generationId) {
    return this.doc.reactions[generationId];
  }

  /** @returns {Record<string, Reaction>} */
  all() {
    return this.doc.reactions;
  }

  /**
   * Set or clear a generation's reaction.
   *
   * `verdict: null` clears the verdict but keeps a note; when neither remains,
   * the entry is deleted rather than left as an empty husk, so the file stays a
   * readable record of actual decisions.
   *
   * @param {string} generationId
   * @param {{verdict?: "favorite"|"pass"|null, note?: string|null}} patch
   * @returns {Promise<Reaction|null>}
   */
  async set(generationId, patch) {
    if (typeof generationId !== "string" || !generationId) {
      throw new TypeError("generationId must be a non-empty string");
    }
    const current = this.doc.reactions[generationId];
    /** @type {Reaction} */
    const next = { ...current, updatedAt: this.now() };

    if (patch.verdict !== undefined) {
      if (patch.verdict === null) delete next.verdict;
      else if (isVerdict(patch.verdict)) next.verdict = patch.verdict;
      else throw new TypeError(`verdict must be one of ${VERDICTS.join(", ")}, or null`);
    }

    if (patch.note !== undefined) {
      const note = patch.note === null ? "" : String(patch.note).trim();
      if (note) next.note = note.slice(0, NOTE_MAX);
      else delete next.note;
    }

    if (next.verdict === undefined && next.note === undefined) {
      delete this.doc.reactions[generationId];
      await this.save();
      return null;
    }

    this.doc.reactions[generationId] = next;
    await this.save();
    return next;
  }

  /**
   * Atomic write: temp file in the same directory, fsync, then rename.
   *
   * The fsync is the part the CLI's writer omits — without it, rename is atomic
   * with respect to concurrent readers but not durable, and a power loss can
   * leave a zero-length file. The temp name carries a UUID so two writers never
   * collide on it, and the temp file is cleaned up on failure rather than left
   * as litter in the project directory.
   *
   * Failures do not poison the chain: the CLI's `writeChain.then(fn)` with no
   * `.catch` means one transient EACCES makes the process silently read-only
   * forever, which is a real hazard for a long-lived server.
   */
  save() {
    const run = async () => {
      const tmp = `${this.filePath}.${randomUUID()}.tmp`;
      const body = JSON.stringify({ version: SCHEMA_VERSION, reactions: this.doc.reactions }, null, 2) + "\n";
      let handle;
      try {
        handle = await open(tmp, "w");
        await handle.writeFile(body, "utf-8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(tmp, this.filePath);
      } catch (err) {
        if (handle) await handle.close().catch(() => {});
        await unlink(tmp).catch(() => {});
        throw err;
      }
    };

    // Chain for ordering, but recover so a failed write never disables the next.
    const result = this.writeChain.then(run, run);
    this.writeChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

const NOTE_MAX = 2000;

/** @param {Record<string, unknown>} raw @returns {Record<string, Reaction>} */
function sanitizeAll(raw) {
  /** @type {Record<string, Reaction>} */
  const out = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object") continue;
    const v = /** @type {any} */ (value);
    /** @type {Reaction} */
    const reaction = { updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date(0).toISOString() };
    if (isVerdict(v.verdict)) reaction.verdict = v.verdict;
    if (typeof v.note === "string" && v.note.trim()) reaction.note = v.note.trim().slice(0, NOTE_MAX);
    if (reaction.verdict === undefined && reaction.note === undefined) continue;
    out[id] = reaction;
  }
  return out;
}

/** @param {string} filePath @returns {string} */
export function reactionsDirOf(filePath) {
  return dirname(filePath);
}
