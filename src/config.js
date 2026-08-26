/**
 * Project layout + credential resolution.
 *
 * A "project" is any directory holding a `data.json`, an `original/` folder of
 * reference photos, and a `generated/` folder for output. The CLI is run from
 * inside one (or pointed at one with `--project`), so the same install serves
 * every space you design.
 *
 * Nothing here imports the SDK — see client.js.
 */

import { readFileSync, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve, join, sep } from "node:path";

/**
 * Parse a `.env` file well enough for `KEY=value` lines. Deliberately not
 * `dotenv` — one regex beats a dependency, and the file only ever holds a key
 * or two.
 * @param {string} path
 * @returns {Record<string, string>}
 */
function readEnvFile(path) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

/**
 * @typedef {object} Config
 * @property {string} root         Project directory.
 * @property {string} dataPath     Absolute path to data.json.
 * @property {string} generatedDir Absolute path to generated/.
 * @property {string} videoDir     Absolute path to generated/video/.
 * @property {string} audioDir     Absolute path to generated/audio/.
 * @property {string} apiKey       Comfy API key (server auth + partner nodes).
 * @property {string|undefined} baseUrl Override for self-hosted/serverless.
 */

/**
 * Resolve the project directory and credentials.
 *
 * The key is looked up in `--api-key`, then `COMFY_API_KEY` in the environment,
 * then a `.env` beside `data.json`. Nothing is written back out, and the key is
 * never echoed.
 *
 * @param {{ project?: string, apiKey?: string }} [options]
 * @returns {Config}
 */
export function loadConfig(options = {}) {
  const root = resolve(options.project ?? process.cwd());
  const fileEnv = readEnvFile(join(root, ".env"));

  const apiKey = options.apiKey ?? process.env.COMFY_API_KEY ?? fileEnv.COMFY_API_KEY;
  if (!apiKey) {
    throw new Error(
      "No Comfy API key. Set COMFY_API_KEY in the environment or in a .env file " +
        `beside data.json (${join(root, ".env")}), or pass --api-key. ` +
        "See .env.example.",
    );
  }

  return {
    root,
    dataPath: join(root, "data.json"),
    generatedDir: join(root, "generated"),
    videoDir: join(root, "generated", "video"),
    audioDir: join(root, "generated", "audio"),
    apiKey,
    baseUrl: process.env.COMFY_BASE_URL ?? fileEnv.COMFY_BASE_URL,
  };
}

/**
 * Resolve a path that may be project-relative (as stored in data.json) or
 * absolute — refusing anything that lands outside the project.
 *
 * Every path this sees originates with an LLM: reference paths out of
 * data.json, `--name` and `--reference` off the command line. Without the
 * containment check `--name ../../evil` resolved happily, wrote a file outside
 * the project, and then got recorded in data.json as an absolute path. This is
 * the same boundary studio enforces on the paths it serves, but it throws
 * instead of returning null — there is a person reading the CLI's output who
 * wants to be told which path was refused.
 *
 * @param {Config} config
 * @param {string} path
 * @returns {string}
 */
export function resolveInProject(config, path) {
  if (typeof path !== "string" || path.length === 0) {
    throw new Error("Path must be a non-empty string.");
  }
  // A NUL byte truncates the name at the syscall boundary, so the string that
  // gets checked here and the string that gets opened would not be the same.
  if (path.includes("\0")) {
    throw new Error(`Path ${JSON.stringify(path)} contains a NUL byte.`);
  }
  const root = resolve(config.root);
  const target = resolve(root, path);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`Path ${JSON.stringify(path)} resolves outside the project (${root}).`);
  }
  return target;
}

/**
 * Express a path relative to the project root, the form data.json stores.
 * @param {Config} config
 * @param {string} path
 * @returns {string}
 */
export function relativeToProject(config, path) {
  const root = resolve(config.root);
  const abs = resolveInProject(config, path);
  return abs.startsWith(root + sep) ? abs.slice(root.length + 1) : abs;
}

/**
 * @param {Config} config
 * @returns {Promise<void>}
 */
export async function ensureOutputDirs(config) {
  for (const dir of [config.generatedDir, config.videoDir, config.audioDir]) {
    await mkdir(dir, { recursive: true });
  }
}
