/**
 * Project storage for the web app.
 *
 * The CLI's `data.json` is a shared file: Claude writes it, the CLI writes it,
 * and a viewer reads it. That is why studio had to keep out of it. Here the
 * server is the only writer of its own projects, so state can live in one place
 * with reactions inline, and there is no sidecar and no cross-process race.
 *
 * Everything lives under a workspace root the user never sees. Nobody drags a
 * file anywhere: uploading a photo is an HTTP request, and the paths below are
 * an implementation detail of the server.
 *
 * Writes are serialized per project and go through temp-then-fsync-then-rename,
 * so a reader never sees a torn file and a crash cannot leave a half-written one.
 */

import { open, mkdir, readFile, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

/** @typedef {{id: string, name: string, roomType: string, photo: string, keep: string, avoid: string, createdAt: string}} Room */
/** @typedef {{id: string, roomId: string, directionId: string, directionName: string, title: string, prompt: string, seed: number, status: "generating"|"completed"|"failed", image: string|null, error?: string, parentId?: string, round: number, createdAt: string}} Option */
/** @typedef {{verdict?: "favorite"|"pass", note?: string, updatedAt: string}} Reaction */
/** @typedef {{kind: "cloud"} | {kind: "deployment", id: string}} Target */
/** @typedef {{id: string, name: string, createdAt: string, updatedAt: string, target?: Target, rooms: Room[], options: Option[], reactions: Record<string, Reaction>}} Project */

export const DEFAULT_ROOT = join(homedir(), ".claude-designer", "projects");

/** Filenames are derived from ids, and ids are ours, but be certain anyway. */
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class ProjectStore {
  /** @param {string} root */
  constructor(root) {
    this.root = root;
    /** @type {Map<string, Promise<unknown>>} Per-project write queues. */
    this.chains = new Map();
  }

  /** @param {string} [root] */
  static async open(root = DEFAULT_ROOT) {
    await mkdir(root, { recursive: true });
    return new ProjectStore(root);
  }

  /** @param {string} id */
  dir(id) {
    if (!SAFE_ID.test(id)) throw new BadRequest(`Invalid project id.`);
    return join(this.root, id);
  }

  /** @param {string} id */
  file(id) {
    return join(this.dir(id), "project.json");
  }

  /** Newest first — a list of projects is a list of recent work. */
  async list() {
    /** @type {string[]} */
    let entries;
    try {
      entries = await readdir(this.root);
    } catch {
      return [];
    }
    /** @type {Project[]} */
    const projects = [];
    for (const id of entries) {
      if (!SAFE_ID.test(id)) continue;
      try {
        projects.push(await this.read(id));
      } catch {
        // A project directory that will not parse is skipped rather than
        // failing the whole list — one bad project must not hide the others.
      }
    }
    return projects.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  /** @param {string} id @returns {Promise<Project>} */
  async read(id) {
    let text;
    try {
      text = await readFile(this.file(id), "utf-8");
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") {
        throw new NotFound(`No project ${id}.`);
      }
      throw err;
    }
    const parsed = JSON.parse(text);
    // Normalize the collections the UI iterates, so an older or hand-edited
    // file cannot crash a render.
    return {
      ...parsed,
      // Absent means Comfy Cloud — projects created before targets existed, and
      // every project that never changed it.
      target: parsed.target?.kind === "deployment" && parsed.target.id ? parsed.target : { kind: "cloud" },
      rooms: Array.isArray(parsed.rooms) ? parsed.rooms : [],
      options: Array.isArray(parsed.options) ? parsed.options : [],
      reactions: parsed.reactions && typeof parsed.reactions === "object" ? parsed.reactions : {},
    };
  }

  /**
   * Read, mutate, write — all inside one queued section per project, so two
   * requests touching the same project cannot lose each other's change.
   *
   * @template T
   * @param {string} id
   * @param {(project: Project) => T | Promise<T>} mutate
   * @returns {Promise<{project: Project, result: T}>}
   */
  update(id, mutate) {
    return this.enqueue(id, async () => {
      const project = await this.read(id);
      const result = await mutate(project);
      project.updatedAt = new Date().toISOString();
      await this.write(id, project);
      return { project, result };
    });
  }

  /** @param {string} name */
  create(name) {
    const id = slugId(name);
    return this.enqueue(id, async () => {
      await mkdir(join(this.dir(id), "original"), { recursive: true });
      await mkdir(join(this.dir(id), "generated"), { recursive: true });
      const now = new Date().toISOString();
      /** @type {Project} */
      const project = {
        id,
        name: name.trim() || "Untitled",
        createdAt: now,
        updatedAt: now,
        rooms: [],
        options: [],
        reactions: {},
      };
      await this.write(id, project);
      return project;
    });
  }

  /** @param {string} id */
  async remove(id) {
    await rm(this.dir(id), { recursive: true, force: true });
    this.chains.delete(id);
  }

  /**
   * Absolute path for a stored file, contained to the project directory.
   * @param {string} id @param {string} relPath
   */
  pathIn(id, relPath) {
    const base = this.dir(id);
    const target = join(base, relPath);
    if (target !== base && !target.startsWith(base + "/")) throw new BadRequest("Invalid path.");
    return target;
  }

  /** @param {string} id @param {Project} project */
  async write(id, project) {
    const target = this.file(id);
    const tmp = `${target}.${randomUUID()}.tmp`;
    let handle;
    try {
      handle = await open(tmp, "w");
      await handle.writeFile(JSON.stringify(project, null, 2) + "\n", "utf-8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tmp, target);
    } catch (err) {
      if (handle) await handle.close().catch(() => {});
      await unlink(tmp).catch(() => {});
      throw err;
    }
  }

  /**
   * @template T
   * @param {string} id
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  enqueue(id, task) {
    const previous = this.chains.get(id) ?? Promise.resolve();
    // `.then(task, task)` so a failed write never disables the next one.
    const result = previous.then(task, task);
    this.chains.set(
      id,
      result.then(
        () => undefined,
        () => undefined,
      ),
    );
    return result;
  }
}

// ---- ids -------------------------------------------------------------------

/**
 * A readable, unique, filesystem-safe project id. Readable because it is the
 * directory name and someone will eventually look; unique because two projects
 * called "Apartment" must not collide.
 *
 * @param {string} name
 */
export function slugId(name) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "project"}-${randomUUID().slice(0, 8)}`;
}

/**
 * Sequential per-room option ids: `lr-001`. Continues the room's existing
 * series and never reuses a number, so an id in a URL keeps meaning the same
 * design.
 *
 * @param {Project} project
 * @param {Room} room
 * @param {number} count
 */
export function allocateOptionIds(project, room, count) {
  const prefix = room.id.slice(0, 2);
  let highest = 0;
  const pattern = new RegExp(`^${escapeRegExp(prefix)}-(\\d+)$`);
  for (const option of project.options) {
    const match = pattern.exec(option.id);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return Array.from({ length: count }, (_, i) => `${prefix}-${String(highest + 1 + i).padStart(3, "0")}`);
}

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Next round number for a room. Rounds are how the UI groups a set of options.
 * @param {Project} project @param {string} roomId
 */
export function nextRound(project, roomId) {
  let highest = 0;
  for (const option of project.options) {
    if (option.roomId === roomId) highest = Math.max(highest, option.round ?? 0);
  }
  return highest + 1;
}

// ---- errors ----------------------------------------------------------------

export class NotFound extends Error {
  constructor(/** @type {string} */ message) {
    super(message);
    this.name = "NotFound";
    this.status = 404;
  }
}

export class BadRequest extends Error {
  constructor(/** @type {string} */ message) {
    super(message);
    this.name = "BadRequest";
    this.status = 400;
  }
}

/** @param {string} path */
export async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
