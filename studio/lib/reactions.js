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
 *
 * Serialization is keyed by FILE PATH, not by instance. That distinction is the
 * whole ballgame: an earlier version created a store per HTTP request, so its
 * write chain was a fresh resolved promise every time and serialized nothing.
 * Ten concurrent writes kept one. Because each write is a full read-modify-write
 * of the whole document, the losers vanished silently and still answered 200.
 * The trigger was completely ordinary — typing a note and then clicking Favorite
 * blurs the field and fires both writes in the same tick.
 *
 * So: `open()` returns a per-path singleton, and the re-read happens INSIDE the
 * serialized section, which is what makes a concurrent write merge rather than
 * clobber.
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

/**
 * One store per file path, for the life of the process. Keyed by path rather
 * than by directory so two projects cannot share a chain, and so two studios
 * over the same directory at least share one within a process.
 *
 * Holds the in-flight PROMISE, not the resolved store. Caching the resolved
 * value is its own race: ten concurrent opens all miss the cache before any of
 * them finishes constructing, so all ten build their own instance and the
 * per-path chain serializes nothing again.
 *
 * @type {Map<string, Promise<ReactionStore>>}
 */
const STORES = new Map();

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
    /** Serializes read-modify-write for this file. See the module docstring. */
    this.chain = /** @type {Promise<unknown>} */ (Promise.resolve());
  }

  /**
   * Get the store for a project. Returns the same instance for the same file for
   * the life of the process — see the module docstring for why that matters.
   *
   * @param {string} projectDir
   * @param {{now?: () => string}} [opts]
   */
  static open(projectDir, opts = {}) {
    const filePath = join(projectDir, REACTIONS_FILENAME);
    let pending = STORES.get(filePath);
    if (!pending) {
      pending = (async () => {
        const store = new ReactionStore(filePath, { version: SCHEMA_VERSION, reactions: {} }, opts.now);
        await store.reload();
        return store;
      })();
      STORES.set(filePath, pending);
      // A failed open must not be cached, or one bad file poisons the process.
      void pending.catch(() => STORES.delete(filePath));
    }
    return pending;
  }

  /** Test seam: forget every cached store. */
  static _reset() {
    STORES.clear();
  }

  /**
   * Re-read the file into memory.
   *
   * A file that is unreadable OR that parses to the wrong shape is an error, not
   * an empty document. Falling through to `{}` on a shape mismatch would mean
   * the next write silently replaces a file that may hold every reaction the
   * user recorded — `null`, `[]`, `42` and `{"reactions": []}` all used to take
   * that path.
   */
  async reload() {
    /** @type {string} */
    let text;
    try {
      text = await readFile(this.filePath, "utf-8");
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") {
        this.doc = { version: SCHEMA_VERSION, reactions: {} };
        return;
      }
      throw err;
    }

    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw this.unreadable(/** @type {Error} */ (err).message);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw this.unreadable("expected a JSON object");
    }
    const reactions = /** @type {any} */ (parsed).reactions;
    if (reactions !== undefined && (!reactions || typeof reactions !== "object" || Array.isArray(reactions))) {
      throw this.unreadable("`reactions` must be an object");
    }
    this.doc = { version: SCHEMA_VERSION, reactions: reactions ? sanitizeAll(reactions) : {} };
  }

  /** @param {string} detail */
  unreadable(detail) {
    return new Error(
      `${this.filePath} exists but could not be read: ${detail}. ` +
        `Move it aside to start fresh — studio will not overwrite it.`,
    );
  }

  /** @param {string} generationId @returns {Reaction|undefined} */
  get(generationId) {
    return this.doc.reactions[generationId];
  }

  /** The in-memory view. Use `snapshot()` when freshness matters. */
  all() {
    return this.doc.reactions;
  }

  /**
   * Re-read and return the reactions, queued behind any pending write so a
   * reader never observes the gap between a write's reload and its rename.
   *
   * @returns {Promise<Record<string, Reaction>>}
   */
  snapshot() {
    return this.enqueue(async () => {
      await this.reload();
      return this.doc.reactions;
    });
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
    if (patch.note !== undefined && patch.note !== null && typeof patch.note !== "string") {
      throw new TypeError("note must be a string or null");
    }
    if (patch.verdict !== undefined && patch.verdict !== null && !isVerdict(patch.verdict)) {
      throw new TypeError(`verdict must be one of ${VERDICTS.join(", ")}, or null`);
    }
    // The read, the merge and the write are one critical section. Re-reading here
    // rather than at open() is what lets two concurrent writes to different
    // generations both survive.
    return this.enqueue(async () => {
      await this.reload();
      return this.applyAndWrite(generationId, patch);
    });
  }

  /**
   * @param {string} generationId
   * @param {{verdict?: "favorite"|"pass"|null, note?: string|null}} patch
   * @returns {Promise<Reaction|null>}
   */
  async applyAndWrite(generationId, patch) {
    const current = this.doc.reactions[generationId];
    /** @type {Reaction} */
    const next = { ...current, updatedAt: this.now() };

    if (patch.verdict !== undefined) {
      if (patch.verdict === null) delete next.verdict;
      else next.verdict = patch.verdict;
    }

    if (patch.note !== undefined) {
      const note = patch.note === null ? "" : String(patch.note).trim();
      if (note) next.note = note.slice(0, NOTE_MAX);
      else delete next.note;
    }

    if (next.verdict === undefined && next.note === undefined) {
      delete this.doc.reactions[generationId];
      await this.writeNow();
      return null;
    }

    this.doc.reactions[generationId] = next;
    await this.writeNow();
    return next;
  }

  /**
   * Run `task` after everything already queued for this file, whatever their
   * outcome. Failures reach their own caller and never disable later work — the
   * CLI's `chain.then(fn)` with no catch is exactly the bug this avoids.
   *
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  enqueue(task) {
    const result = this.chain.then(task, task);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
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
    return this.enqueue(() => this.writeNow());
  }

  /** The write itself. Callers must already hold the queue. */
  writeNow() {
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

    return run();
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
