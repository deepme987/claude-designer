/**
 * data.json as a typed store instead of a file Claude hand-edits.
 *
 * The rules that used to be prose in CLAUDE.md ("never delete a generation",
 * "always increment IDs", "update lastUpdated on every change") are invariants
 * here: there is no delete, IDs come from a counter that only moves forward, and
 * every write stamps the timestamp.
 *
 * Writes are serialized through a promise chain and land via write-temp-then-
 * rename, so a batch of generations finishing at once cannot interleave into a
 * half-written file — the failure mode that loses an afternoon of design work.
 */

import { readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";

/**
 * @typedef {object} Generation
 * @property {string} id
 * @property {string} title
 * @property {"generating"|"completed"|"failed"} status
 * @property {string} image
 * @property {string} prompt
 * @property {string} reasoning
 * @property {string} timestamp
 * @property {string} feedback
 * @property {string} [reference] Source image, when it is not the room's default.
 * @property {number} [seed]
 * @property {string} [jobId]
 * @property {string} [error]
 */

/**
 * @typedef {object} Room
 * @property {string} id
 * @property {string} name
 * @property {number} priority
 * @property {string} reference
 * @property {string} [prefix] Explicit generation-ID prefix; inferred when absent.
 * @property {Generation[]} generations
 */

/**
 * @typedef {object} MediaEntry
 * @property {string} name
 * @property {string} kind
 * @property {string} file
 * @property {string} prompt
 * @property {string} timestamp
 * @property {string} [room]
 * @property {number} [duration]
 * @property {string} [jobId]
 */

/**
 * @typedef {object} DesignData
 * @property {string} lastUpdated
 * @property {Room[]} rooms
 * @property {{ video: MediaEntry[], audio: MediaEntry[] }} [media]
 */

/**
 * Derive a two-letter ID prefix from a room id: `living-room` -> `lr`,
 * `bedroom` -> `be`. Only a fallback — an existing room keeps whatever prefix
 * its generations already use, so hand-picked ones like `sink` -> `sk` survive.
 * @param {string} roomId
 * @returns {string}
 */
function derivePrefix(roomId) {
  const parts = roomId.split(/[-_\s]+/).filter(Boolean);
  if (parts.length > 1) return (parts[0][0] + parts[1][0]).toLowerCase();
  return (parts[0] ?? "gen").slice(0, 2).toLowerCase();
}

/**
 * The prefix a room's generation IDs use. Existing history wins over derivation
 * so we never start a second numbering series inside one room.
 * @param {Room} room
 * @returns {string}
 */
export function prefixFor(room) {
  if (room.prefix) return room.prefix;
  for (let i = room.generations.length - 1; i >= 0; i--) {
    const match = /^([a-z]+)-\d+$/i.exec(room.generations[i].id);
    if (match) return match[1];
  }
  return derivePrefix(room.id);
}

export class Store {
  /**
   * @param {string} path
   * @param {DesignData} data
   */
  constructor(path, data) {
    this.path = path;
    this.data = data;
    /** @type {Promise<unknown>} Serializes concurrent writes. */
    this.writeChain = Promise.resolve();
  }

  /**
   * @param {string} path
   * @returns {Promise<Store>}
   */
  static async open(path) {
    let raw;
    try {
      raw = await readFile(path, "utf-8");
    } catch (err) {
      const cause = /** @type {NodeJS.ErrnoException} */ (err);
      if (cause.code === "ENOENT") {
        throw new Error(
          `No data.json at ${path}. Run from a project directory, or pass --project.`,
        );
      }
      throw err;
    }
    /** @type {DesignData} */
    const data = JSON.parse(raw);
    if (!Array.isArray(data.rooms)) {
      throw new Error(`${path} has no "rooms" array — is it a Claude Designer project?`);
    }
    for (const room of data.rooms) room.generations ??= [];
    return new Store(path, data);
  }

  /**
   * @param {string} roomId
   * @returns {Room}
   */
  room(roomId) {
    const room = this.data.rooms.find((r) => r.id === roomId);
    if (!room) {
      const known = this.data.rooms.map((r) => r.id).join(", ");
      throw new Error(`No room "${roomId}" in data.json. Known rooms: ${known}`);
    }
    return room;
  }

  /**
   * Find a generation anywhere in the project.
   * @param {string} generationId
   * @returns {{ room: Room, generation: Generation }}
   */
  generation(generationId) {
    for (const room of this.data.rooms) {
      const generation = room.generations.find((g) => g.id === generationId);
      if (generation) return { room, generation };
    }
    throw new Error(`No generation "${generationId}" in data.json.`);
  }

  /**
   * Reserve the next `count` IDs for a room. Numbering continues past the
   * highest number ever used, so IDs are never reused even if history is sparse.
   * @param {Room} room
   * @param {number} count
   * @returns {string[]}
   */
  allocateIds(room, count) {
    const prefix = prefixFor(room);
    let highest = 0;
    for (const generation of room.generations) {
      const match = new RegExp(`^${prefix}-(\\d+)$`).exec(generation.id);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
    return Array.from(
      { length: count },
      (_, i) => `${prefix}-${String(highest + i + 1).padStart(3, "0")}`,
    );
  }

  /**
   * Append a generation in `generating` state. Returns the stored object so the
   * runner can mutate it in place as the job progresses.
   * @param {Room} room
   * @param {Partial<Generation> & { id: string, title: string, prompt: string }} fields
   * @returns {Generation}
   */
  addGeneration(room, fields) {
    if (room.generations.some((g) => g.id === fields.id)) {
      throw new Error(`Generation "${fields.id}" already exists — IDs are never reused.`);
    }
    // Key order is deliberate: data.json is read by humans, and the interface
    // renders it, so identity comes before the long prompt text. Overrides in
    // `rest` land on existing keys without moving them.
    const { id, title, prompt, ...rest } = fields;
    /** @type {Generation} */
    const generation = {
      id,
      title,
      status: "generating",
      image: "",
      prompt,
      reasoning: "",
      timestamp: new Date().toISOString(),
      feedback: "",
      ...rest,
    };
    room.generations.push(generation);
    return generation;
  }

  /**
   * @param {MediaEntry} entry
   * @returns {MediaEntry}
   */
  addMedia(entry) {
    this.data.media ??= { video: [], audio: [] };
    const bucket = entry.kind === "audio" ? "audio" : "video";
    this.data.media[bucket] ??= [];
    // Media files are overwritten in place on regeneration, so replace by name
    // rather than accumulating stale duplicates the portfolio would pick up.
    const existing = this.data.media[bucket].findIndex((m) => m.name === entry.name);
    if (existing >= 0) this.data.media[bucket][existing] = entry;
    else this.data.media[bucket].push(entry);
    return entry;
  }

  /**
   * Persist. Concurrent callers queue behind each other, and the file is only
   * ever replaced atomically.
   * @returns {Promise<void>}
   */
  save() {
    this.writeChain = this.writeChain.then(async () => {
      this.data.lastUpdated = new Date().toISOString();
      const temp = `${this.path}.${randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify(this.data, null, 2) + "\n", "utf-8");
      await rename(temp, this.path);
    });
    return /** @type {Promise<void>} */ (this.writeChain);
  }
}
