/**
 * `backfill-media` — give meaning to media that is already on disk.
 *
 * `media` in data.json is only ever written by `designer video` / `designer
 * audio`. Any file that predates the CLI, or that was produced by a run that
 * died before it recorded anything, exists on disk and is invisible to the
 * document — studio lists it as `kind: "unknown"` and the portfolio has no idea
 * what room it belongs to. Until now there was no way to fix that short of
 * hand-editing the file the CLI owns.
 *
 * Everything here is inference from the filename, so it is deliberately
 * conservative: it says what it guessed and why, it will not overwrite an entry
 * that already exists, and `--dry-run` shows the whole plan before anything is
 * written.
 */

import { readdir, stat } from "node:fs/promises";

import { resolveInProject } from "./config.js";
import { prefixFor } from "./store.js";

/** @typedef {import("./config.js").Config} Config */
/** @typedef {import("./store.js").Store} Store */
/** @typedef {import("./store.js").Room} Room */
/** @typedef {import("./store.js").MediaEntry} MediaEntry */

/**
 * The same extension lists studio scans with. If the two disagree, studio shows
 * a file this command refuses to register — which is the exact hole that left
 * eleven files unregistered to begin with.
 */
const BUCKETS = [
  {
    bucket: /** @type {"video"} */ ("video"),
    dir: "generated/video",
    extensions: [".mp4", ".webm", ".mov"],
  },
  {
    bucket: /** @type {"audio"} */ ("audio"),
    dir: "generated/audio",
    extensions: [".mp3", ".wav", ".flac", ".m4a"],
  },
];

/**
 * @typedef {object} BackfillPlan
 * @property {Array<{file: string, entry: MediaEntry, detail: string}>} additions
 * @property {Array<{file: string, detail: string}>} conflicts Left alone; would clobber something.
 * @property {string[]} registered Files data.json already knows about.
 */

/**
 * Work out what would be registered. Reads the filesystem, mutates nothing —
 * `--dry-run` is just this without the follow-up.
 *
 * @param {Config} config
 * @param {Store} store
 * @returns {Promise<BackfillPlan>}
 */
export async function planBackfill(config, store) {
  const known = registeredFiles(store);
  /** @type {BackfillPlan} */
  const plan = { additions: [], conflicts: [], registered: [] };

  for (const { bucket, dir, extensions } of BUCKETS) {
    // Names claimed so far in this bucket, seeded from data.json and extended
    // as the plan grows, so two files in one run cannot claim the same name
    // either.
    const claimed = claimedNames(store, bucket);

    for (const filename of await listMedia(config, dir, extensions)) {
      const file = `${dir}/${filename}`;
      if (known.has(file)) {
        plan.registered.push(file);
        continue;
      }

      const name = baseName(filename);
      const owner = claimed.get(name);
      if (owner !== undefined) {
        // `addMedia` replaces by name within a bucket, so registering this
        // would silently delete another file's entry. Video and audio are
        // separate buckets, so `forest.mp4` and `forest.mp3` are not a clash.
        plan.conflicts.push({
          file,
          detail: `the name "${name}" already belongs to ${owner} — rename the file to register it`,
        });
        continue;
      }

      const kind = inferKind(bucket, name);
      const room = inferRoom(name, store.data.rooms);
      claimed.set(name, file);

      plan.additions.push({
        file,
        detail: `kind ${kind.value} (${kind.why}); room ${room.value ?? "unset"} (${room.why})`,
        entry: {
          name,
          kind: kind.value,
          file,
          // The prompt that produced this is gone. An empty string keeps the
          // key set identical to every entry the CLI writes, rather than a hole
          // every consumer has to special-case.
          prompt: "",
          ...(room.value ? { room: room.value } : {}),
          timestamp: await fileTimestamp(config, file),
        },
      });
    }
  }

  return plan;
}

/**
 * Register everything on disk that data.json has never seen.
 *
 * Idempotent by construction: matching is on the stored `file` path, so a
 * second run finds nothing to do. Existing entries are never touched — an entry
 * someone wrote a real prompt into is worth more than anything inferable here.
 *
 * @param {object} options
 * @param {Config} options.config
 * @param {Store} options.store
 * @param {boolean} [options.dryRun]
 * @param {(message: string) => void} [options.log]
 * @returns {Promise<BackfillPlan>}
 */
export async function backfillMedia({ config, store, dryRun = false, log = console.log }) {
  const plan = await planBackfill(config, store);

  const verb = (dryRun ? "would add" : "added").padEnd(9);
  for (const addition of plan.additions) log(`  ${verb} ${addition.file}  ${addition.detail}`);
  for (const conflict of plan.conflicts) {
    log(`  ${"skipped".padEnd(9)} ${conflict.file}  ${conflict.detail}`);
  }

  if (!dryRun && plan.additions.length > 0) {
    for (const addition of plan.additions) store.addMedia(addition.entry);
    await store.save();
  }

  log(
    `\n${dryRun ? "would add" : "added"} ${plan.additions.length}, ` +
      `${plan.registered.length} already registered` +
      (plan.conflicts.length ? `, ${plan.conflicts.length} skipped on a name clash` : "") +
      (dryRun ? "  (--dry-run: nothing written)" : ` → ${config.dataPath}`),
  );

  return plan;
}

/** @param {Store} store @returns {Set<string>} */
function registeredFiles(store) {
  /** @type {Set<string>} */
  const files = new Set();
  for (const bucket of /** @type {const} */ (["video", "audio"])) {
    for (const entry of store.data.media?.[bucket] ?? []) {
      if (typeof entry?.file === "string") files.add(entry.file);
    }
  }
  return files;
}

/** @param {Store} store @param {"video"|"audio"} bucket @returns {Map<string, string>} */
function claimedNames(store, bucket) {
  /** @type {Map<string, string>} */
  const names = new Map();
  for (const entry of store.data.media?.[bucket] ?? []) {
    if (typeof entry?.name === "string") names.set(entry.name, entry.file);
  }
  return names;
}

/**
 * @param {Config} config
 * @param {string} dir
 * @param {string[]} extensions
 * @returns {Promise<string[]>}
 */
async function listMedia(config, dir, extensions) {
  /** @type {string[]} */
  let names;
  try {
    names = await readdir(resolveInProject(config, dir));
  } catch {
    return []; // no directory means no media of this kind — not an error
  }
  return names
    .filter((name) => !name.startsWith("."))
    .filter((name) => extensions.some((ext) => name.toLowerCase().endsWith(ext)))
    .sort();
}

/**
 * The file's mtime, not now. The media was produced at some point in the past,
 * and stamping the backfill run's clock on it would sort a two-month-old video
 * as the newest thing in the project.
 *
 * @param {Config} config
 * @param {string} file
 * @returns {Promise<string>}
 */
async function fileTimestamp(config, file) {
  try {
    return (await stat(resolveInProject(config, file))).mtime.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

/**
 * @param {"video"|"audio"} bucket
 * @param {string} name
 * @returns {{value: string, why: string}}
 */
function inferKind(bucket, name) {
  if (bucket === "audio") return { value: "audio", why: "audio file" };
  return /-transform$/i.test(name)
    ? { value: "transform", why: "name ends -transform" }
    : { value: "ambient", why: "video, no -transform suffix" };
}

/**
 * Match the filename's leading token against room ID prefixes — `lr-day.mp4`
 * against the `lr-###` generations in living-room.
 *
 * Anything short of exactly one match leaves `room` unset. A wrong room is
 * worse than no room: it files the video under a space it does not show, and
 * nothing downstream flags it, whereas an absent room is visibly absent.
 *
 * @param {string} name
 * @param {Room[]} rooms
 * @returns {{value: string|undefined, why: string}}
 */
function inferRoom(name, rooms) {
  const token = /^([A-Za-z]+)(?:[-_]|$)/.exec(name)?.[1]?.toLowerCase();
  if (!token) return { value: undefined, why: "no prefix to match on" };

  const matches = rooms.filter((room) => prefixFor(room).toLowerCase() === token);
  if (matches.length === 1) return { value: matches[0].id, why: `prefix ${token}` };
  if (matches.length > 1) return { value: undefined, why: `prefix ${token} is ambiguous` };
  return { value: undefined, why: `prefix ${token} matches no room` };
}

/** @param {string} filename @returns {string} */
function baseName(filename) {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(0, dot) : filename;
}
