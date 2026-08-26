#!/usr/bin/env node
/**
 * `designer` — the command surface Claude drives during a design session.
 *
 * Every command is one shell call that does the whole loop (upload, submit,
 * wait, download, record) and prints a short result. Nothing here needs a build
 * step: plain ESM, run straight from source.
 *
 *   designer generate --room living-room --spec batch.json
 *   designer generate --room bedroom --title "Japandi" --prompt "…"
 *   designer video --kind transform --name living-transform --from original/living.JPG --to generated/lr-final.png --prompt "…"
 *   designer audio --name forest --prompt "Peaceful forest ambiance" --duration 20
 *   designer feedback --id lr-003 --text "Too dark, love the rug"
 *   designer backfill-media --dry-run
 *   designer status
 */

import { parseArgs } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "./config.js";
import { createClient } from "./client.js";
import { Store, prefixFor } from "./store.js";
import { backfillMedia } from "./backfill.js";
import { FULL_TREATMENT_REQUIRES, PORTFOLIO_FILENAME, scaffoldPortfolio } from "../studio/lib/portfolio.js";
import { loadProjectData } from "../studio/lib/project.js";
import { ReactionStore } from "../studio/lib/reactions.js";
import {
  assertConcurrency,
  describeError,
  generateAudio,
  generateImages,
  generateVideo,
  installInterruptHandler,
} from "./runner.js";

/** @typedef {import("./runner.js").GenerationSpec} GenerationSpec */

const USAGE = `
designer — Comfy Cloud integration for Claude Designer

Commands
  generate        Generate one or many design options for a room
  video           Generate a transformation or ambient video
  audio           Generate an ambient soundscape
  app             Open Claude Designer in a browser (the product)
  studio          Review a CLI-created project directory
  feedback        Record the client's reaction on a generation
  backfill-media  Register media already on disk that data.json never recorded
  portfolio init  Scaffold portfolio.json for the client-facing page
  status          Show rooms, generation counts, and media

Common options
  --project <dir>    Project directory (default: cwd)
  --api-key <key>    Overrides COMFY_API_KEY

generate
  --room <id>            Required. Room id from data.json.
  --spec <file|->        JSON batch: {"generations":[{title,prompt,reasoning,seed,reference}]}
                         Use - to read the batch from stdin.
  --title/--prompt/--reasoning/--seed/--reference
                         Single generation instead of --spec.
  --resolution <1K|2K|4K>  Default 2K.
  --concurrency <n>      Jobs in flight, a positive whole number. Default 8.
  --watch                Stream per-job status lines while they run.

video
  --kind <transform|ambient>  Default transform.
  --name <name>               Required. Letters, digits, dash, underscore.
                              Output is generated/video/<name>.mp4.
  --to <path>                 Required. The final design image.
  --from <path>               Required for transform. The before photo.
  --prompt <text>             Required.
  --room <id>                 Optional. Tags the entry in data.json.
  --duration <seconds>        3-15. Default 10 (transform) / 5 (ambient).
  --resolution <4k|1080p|720p>  Default 1080p.

audio
  --name <name>       Required. Output is generated/audio/<name>.mp3.
  --prompt <text>     Required.
  --duration <secs>   0.5-30. Default 20.
  --no-loop           Do not make it seamlessly loopable.

feedback
  --id <generation>   Required.
  --text <feedback>   Required. Recorded verbatim.

backfill-media
  Scans generated/video and generated/audio and adds a media entry for every
  file data.json has never recorded, inferring kind and room from the filename.
  Existing entries are never touched, and a second run adds nothing.

  designer backfill-media --dry-run    # print the plan, change nothing

  --dry-run           Show what would be registered and stop.

app
  --port <n>          Default 4400; falls forward if the port is taken.
  --root <dir>        Where projects are stored. Default ~/.claude-designer/projects.
  --no-open           Do not launch a browser.

  The product: upload room photos, generate designs, keep the ones that work.
  Everything happens in the browser; the Comfy key stays on the server. Serves
  on 127.0.0.1 and refuses any request whose Host says otherwise.

studio
  --port <n>          Default 4321; falls forward if the port is taken.
  --no-open           Do not launch a browser.

  The review surface: every room, every option, compared against the real photo,
  with favourites and notes. Reads data.json and writes only reactions.json, so
  it is safe to leave running while generate is working. Serves on 127.0.0.1
  and refuses any request whose Host says otherwise.

portfolio init
  Writes portfolio.json from what the project already knows: the walk order,
  every room id, a guessed final per room, and a filmstrip seeded from what you
  favourited in studio. Prose fields are left empty rather than filled with
  placeholder text, so what is missing shows up in the page's gaps panel instead
  of shipping to a client.

  Refuses to overwrite an existing portfolio.json.

  --force             Overwrite it anyway, discarding the prose in it.
`.trim();

/** @param {string|undefined} value @param {string} flag @returns {string} */
function required(value, flag) {
  if (!value) throw new Error(`${flag} is required. Run "designer --help" for usage.`);
  return value;
}

/**
 * Coerce a numeric flag, refusing what `Number()` quietly turns into NaN.
 *
 * Unchecked, `--seed abc` became NaN, and `JSON.stringify` writes NaN as
 * `null` — so data.json ended up with `"seed": null` on a row whose schema says
 * `number | undefined`, and nothing complained until something downstream tried
 * to reuse the seed.
 *
 * @param {unknown} value
 * @param {string} flag
 * @returns {number|undefined}
 */
export function numberFlag(value, flag) {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  const parsed = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${flag} must be a number, got ${JSON.stringify(value)}.`);
  }
  return parsed;
}

/**
 * Validate one `--spec` entry.
 *
 * An entry with no `title` used to produce `title: undefined`, which
 * `JSON.stringify` drops entirely — leaving a generation row with a different
 * key set from every other row in the file. The index is in every message
 * because a batch is typically a dozen entries deep and "title is required"
 * alone does not say which one.
 *
 * @param {unknown} entry
 * @param {number} index
 * @returns {GenerationSpec}
 */
function coerceSpec(entry, index) {
  const where = `--spec entry ${index}`;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`${where} must be an object.`);
  }
  const raw = /** @type {Record<string, unknown>} */ (entry);

  /** @type {GenerationSpec} */
  const spec = {
    title: text(raw.title, `${where}: "title"`),
    prompt: text(raw.prompt, `${where}: "prompt"`),
  };

  if (raw.reasoning !== undefined) spec.reasoning = text(raw.reasoning, `${where}: "reasoning"`);
  if (raw.reference !== undefined) spec.reference = text(raw.reference, `${where}: "reference"`);
  if (raw.aspectRatio !== undefined) {
    spec.aspectRatio = text(raw.aspectRatio, `${where}: "aspectRatio"`);
  }
  if (raw.seed !== undefined) {
    if (typeof raw.seed !== "number" || !Number.isFinite(raw.seed)) {
      throw new Error(`${where}: "seed" must be a finite number, got ${JSON.stringify(raw.seed)}.`);
    }
    spec.seed = raw.seed;
  }
  if (raw.resolution !== undefined) {
    if (raw.resolution !== "1K" && raw.resolution !== "2K" && raw.resolution !== "4K") {
      throw new Error(
        `${where}: "resolution" must be 1K, 2K or 4K, got ${JSON.stringify(raw.resolution)}.`,
      );
    }
    spec.resolution = raw.resolution;
  }
  return spec;
}

/** @param {unknown} value @param {string} where @returns {string} */
function text(value, where) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${where} must be a non-empty string, got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * Validate a whole `--spec` document.
 * @param {unknown} parsed
 * @returns {GenerationSpec[]}
 */
export function coerceSpecs(parsed) {
  const entries =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? /** @type {Record<string, unknown>} */ (parsed).generations
      : parsed;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('--spec must be a JSON array, or an object with a "generations" array.');
  }
  return entries.map(coerceSpec);
}

/**
 * @typedef {object} GenerateArgs
 * @property {string|undefined} project
 * @property {string|undefined} apiKey
 * @property {string} roomId
 * @property {string|undefined} spec  Path to the batch, or "-" for stdin.
 * @property {GenerationSpec|undefined} single Built from the flags when there is no --spec.
 * @property {"1K"|"2K"|"4K"} resolution
 * @property {number} concurrency
 * @property {boolean} watch
 */

/**
 * Parse and validate `generate`'s flags. Pure — no filesystem, no credentials —
 * so the coercion rules can be tested without a project or an API key, which is
 * how the NaN and zero-concurrency bugs got to ship in the first place.
 *
 * @param {string[]} argv
 * @returns {GenerateArgs}
 */
export function parseGenerateArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      "api-key": { type: "string" },
      room: { type: "string" },
      spec: { type: "string" },
      title: { type: "string" },
      prompt: { type: "string" },
      reasoning: { type: "string" },
      reference: { type: "string" },
      seed: { type: "string" },
      resolution: { type: "string", default: "2K" },
      concurrency: { type: "string", default: "8" },
      watch: { type: "boolean", default: false },
    },
  });

  const spec = /** @type {string|undefined} */ (values.spec);
  /** @type {GenerationSpec|undefined} */
  let single;
  if (!spec) {
    single = {
      title: required(/** @type {string|undefined} */ (values.title), "--title"),
      prompt: required(/** @type {string|undefined} */ (values.prompt), "--prompt"),
      reasoning: /** @type {string|undefined} */ (values.reasoning),
      reference: /** @type {string|undefined} */ (values.reference),
      seed: numberFlag(values.seed, "--seed"),
    };
  }

  return {
    project: /** @type {string|undefined} */ (values.project),
    apiKey: /** @type {string|undefined} */ (values["api-key"]),
    roomId: required(/** @type {string|undefined} */ (values.room), "--room"),
    spec,
    single,
    resolution: /** @type {"1K"|"2K"|"4K"} */ (values.resolution),
    concurrency: assertConcurrency(numberFlag(values.concurrency, "--concurrency") ?? 8),
    watch: /** @type {boolean} */ (values.watch),
  };
}

/** @param {string} path @returns {Promise<string>} */
async function readSpec(path) {
  if (path !== "-") return readFile(path, "utf-8");
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf-8");
}

/**
 * @param {{project?: string, apiKey?: string}} values
 * @returns {Promise<{config: import("./config.js").Config, client: import("@comfyorg/sdk").Comfy, store: Store}>}
 */
async function context(values) {
  const config = loadConfig({ project: values.project, apiKey: values.apiKey });
  const store = await Store.open(config.dataPath);
  return { config, client: createClient(config), store };
}

/**
 * A config for the commands that only edit data.json. They need no credentials,
 * so a placeholder key keeps `loadConfig`'s "no API key" error out of the way.
 * @param {{project?: unknown, "api-key"?: unknown}} values
 */
function localConfig(values) {
  return loadConfig({
    project: /** @type {string|undefined} */ (values.project),
    apiKey: /** @type {string|undefined} */ (values["api-key"]) ?? "unused",
  });
}

/** @param {string[]} argv */
async function cmdGenerate(argv) {
  const args = parseGenerateArgs(argv);
  const { config, client, store } = await context(args);
  installInterruptHandler({ flush: () => store.save() });

  const specs = args.spec
    ? coerceSpecs(JSON.parse(await readSpec(args.spec)))
    : [/** @type {GenerationSpec} */ (args.single)];

  const started = Date.now();
  const result = await generateImages({
    config,
    client,
    store,
    roomId: args.roomId,
    specs,
    resolution: args.resolution,
    concurrency: args.concurrency,
    watch: args.watch,
  });

  const elapsed = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`\n${result.succeeded}/${specs.length} completed in ${elapsed}s → ${config.dataPath}`);
  if (result.failed > 0) process.exitCode = 1;
}

/** @param {string[]} argv */
async function cmdVideo(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      "api-key": { type: "string" },
      kind: { type: "string", default: "transform" },
      name: { type: "string" },
      prompt: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      room: { type: "string" },
      duration: { type: "string" },
      resolution: { type: "string", default: "1080p" },
      seed: { type: "string" },
    },
  });

  const kind = /** @type {"transform"|"ambient"} */ (values.kind);
  if (kind !== "transform" && kind !== "ambient") {
    throw new Error('--kind must be "transform" or "ambient".');
  }

  const duration = numberFlag(values.duration, "--duration");
  const seed = numberFlag(values.seed, "--seed");

  const { config, client, store } = await context({
    project: /** @type {string|undefined} */ (values.project),
    apiKey: /** @type {string|undefined} */ (values["api-key"]),
  });
  installInterruptHandler({ flush: () => store.save() });
  await generateVideo({
    config,
    client,
    store,
    kind,
    name: required(/** @type {string|undefined} */ (values.name), "--name"),
    prompt: required(/** @type {string|undefined} */ (values.prompt), "--prompt"),
    to: required(/** @type {string|undefined} */ (values.to), "--to"),
    from: /** @type {string|undefined} */ (values.from),
    room: /** @type {string|undefined} */ (values.room),
    duration,
    resolution: /** @type {"4k"|"1080p"|"720p"} */ (values.resolution),
    seed,
  });
}

/** @param {string[]} argv */
async function cmdAudio(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      "api-key": { type: "string" },
      name: { type: "string" },
      prompt: { type: "string" },
      duration: { type: "string" },
      loop: { type: "boolean", default: true },
    },
    allowNegative: true,
  });

  const duration = numberFlag(values.duration, "--duration");

  const { config, client, store } = await context({
    project: /** @type {string|undefined} */ (values.project),
    apiKey: /** @type {string|undefined} */ (values["api-key"]),
  });
  installInterruptHandler({ flush: () => store.save() });
  await generateAudio({
    config,
    client,
    store,
    name: required(/** @type {string|undefined} */ (values.name), "--name"),
    prompt: required(/** @type {string|undefined} */ (values.prompt), "--prompt"),
    duration,
    loop: /** @type {boolean} */ (values.loop),
  });
}

/** @param {string[]} argv */
async function cmdFeedback(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      "api-key": { type: "string" },
      id: { type: "string" },
      text: { type: "string" },
    },
  });

  const id = required(/** @type {string|undefined} */ (values.id), "--id");
  const note = required(/** @type {string|undefined} */ (values.text), "--text");

  // Feedback is a pure data.json edit — no credentials needed, so this path
  // deliberately skips the client.
  const config = localConfig(values);
  const store = await Store.open(config.dataPath);
  const { room, generation } = store.generation(id);
  generation.feedback = note;
  await store.save();
  console.log(`Recorded feedback on ${id} (${room.name}): "${note}"`);
}

/** @param {string[]} argv */
async function cmdBackfillMedia(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      "api-key": { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });

  // Filesystem plus data.json only — nothing is generated, so no credentials.
  const config = localConfig(values);
  const store = await Store.open(config.dataPath);
  await backfillMedia({
    config,
    store,
    dryRun: /** @type {boolean} */ (values["dry-run"]),
  });
}

/**
 * `designer portfolio init` — write a portfolio.json from what the project
 * already knows.
 *
 * Reads only: data.json through studio's loader (which never writes it) and the
 * reactions sidecar. Nothing is generated, so this needs no credentials.
 *
 * @param {string[]} argv
 */
async function cmdPortfolio(argv) {
  const [subcommand, ...rest] = argv;
  if (subcommand !== "init") {
    throw new Error(
      subcommand
        ? `Unknown portfolio subcommand "${subcommand}". The only one is "init".`
        : 'portfolio needs a subcommand: "designer portfolio init".',
    );
  }

  const { values } = parseArgs({
    args: rest,
    options: {
      project: { type: "string" },
      "api-key": { type: "string" },
      force: { type: "boolean", default: false },
    },
  });

  const config = localConfig(values);
  const project = await loadProjectData(config.dataPath);
  const reactions = await ReactionStore.open(config.root);
  const scaffold = scaffoldPortfolio({ rooms: project.rooms }, reactions.all());

  const target = join(config.root, PORTFOLIO_FILENAME);
  const body = `${JSON.stringify(scaffold, null, 2)}\n`;
  try {
    // "wx" instead of stat-then-write: the refusal is the filesystem's, so there
    // is no window between the check and the write in which prose could appear
    // and get flattened.
    await writeFile(target, body, { flag: values.force ? "w" : "wx" });
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EEXIST") throw err;
    throw new Error(`${target} already exists. Pass --force to overwrite it (this discards the prose in it).`);
  }

  const finals = Object.entries(scaffold.rooms).filter(([, room]) => room.final);
  const withoutFinal = Object.keys(scaffold.rooms).filter((id) => !scaffold.rooms[id].final);

  console.log(`Wrote ${target}\n`);
  console.log("Filled in");
  console.log(`  walk       ${scaffold.walk.length} rooms, in data.json order — reorder to the route someone walks`);
  console.log(`  rooms      ${Object.keys(scaffold.rooms).length} entries`);
  console.log(`  final      ${finals.length} guessed from favourites and -final ids`);
  for (const [id, room] of finals) console.log(`               ${id} → ${room.final}`);
  console.log(`  filmstrip  ${scaffold.filmstrip.length} favourited from studio`);

  console.log("\nStill needs prose");
  console.log("  title, eyebrow, subtitle, hero.poster");
  console.log("  sections.{concept,canvas,exploration}.body and sections.journey.tagline");
  console.log(`  rooms.*.narrative (${Object.keys(scaffold.rooms).length} to write)`);
  // Say this plainly: an empty palette is what makes a room "brief", so a
  // freshly scaffolded portfolio renders every room in the short form.
  console.log(`  rooms.*.palette and .theme — a room needs ${FULL_TREATMENT_REQUIRES} to get the full treatment,`);
  console.log("    so until you add palettes every room renders in the brief form");
  if (withoutFinal.length > 0) {
    console.log(`  rooms.*.final for ${withoutFinal.join(", ")} — nothing favourited, so nothing to guess from`);
  }
  console.log("\nThen: designer studio, and open /portfolio.");
}

/** @param {string[]} argv */
async function cmdStatus(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { project: { type: "string" }, "api-key": { type: "string" } },
  });

  const config = localConfig(values);
  const store = await Store.open(config.dataPath);

  console.log(`${config.dataPath}  (updated ${store.data.lastUpdated || "never"})\n`);
  for (const room of store.data.rooms) {
    const done = room.generations.filter((g) => g.status === "completed").length;
    const failed = room.generations.filter((g) => g.status === "failed").length;
    const withFeedback = room.generations.filter((g) => g.feedback).length;
    const next = store.allocateIds(room, 1)[0];
    console.log(
      `  ${room.name.padEnd(16)} ${String(done).padStart(3)} done` +
        `${failed ? `, ${failed} failed` : ""}` +
        `  ${withFeedback} with feedback   prefix ${prefixFor(room)}, next ${next}`,
    );
  }

  const media = store.data.media;
  if (media) {
    for (const bucket of /** @type {const} */ (["video", "audio"])) {
      for (const entry of media[bucket] ?? []) console.log(`  ${bucket.padEnd(6)} ${entry.file}`);
    }
  }
}

/** @param {string[]} argv */
async function cmdApp(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string" },
      port: { type: "string" },
      open: { type: "boolean", default: true },
      "api-key": { type: "string" },
    },
    allowNegative: true,
  });

  const { startApp } = await import("../studio/app-index.js");
  const { url, root } = await startApp({
    root: /** @type {string|undefined} */ (values.root),
    port: values.port === undefined ? undefined : numberFlag(values.port, "--port"),
    // A key in the environment saves pasting it every restart. The app never
    // writes one to disk itself.
    apiKey: /** @type {string|undefined} */ (values["api-key"]) ?? process.env.COMFY_API_KEY,
  });

  console.log(`Claude Designer  ${url}`);
  console.log(`  projects stored in ${root}`);
  console.log(``);
  console.log(`Ctrl-C to stop.`);
  if (values.open) await openBrowser(url);
  await new Promise(() => {});
}

/** @param {string[]} argv */
async function cmdStudio(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      port: { type: "string" },
      open: { type: "boolean", default: true },
    },
    allowNegative: true,
  });

  // Imported lazily: studio pulls in the server and its client, and none of the
  // other commands need any of it.
  const { startStudio } = await import("../studio/index.js");

  const { url } = await startStudio({
    project: /** @type {string|undefined} */ (values.project),
    port: values.port === undefined ? undefined : numberFlag(values.port, "--port"),
  });

  console.log(`Design Studio  ${url}`);
  console.log(`  review     ${url}`);
  console.log(`  portfolio  ${url}/portfolio`);
  console.log(``);
  console.log(`  reads  data.json       (owned by Claude and this CLI)`);
  console.log(`  writes reactions.json  (owned by studio)`);
  console.log(``);
  console.log(`Ctrl-C to stop.`);

  if (values.open) await openBrowser(url);
  // Hold the process open; the server is the whole point of the command.
  await new Promise(() => {});
}

/** Best-effort browser launch. A failure here is not worth failing the command. */
async function openBrowser(/** @type {string} */ url) {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try {
    const { spawn } = await import("node:child_process");
    spawn(command, [url], { stdio: "ignore", detached: true }).unref();
  } catch {
    /* the URL is printed above */
  }
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);

  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case "generate":
      return cmdGenerate(argv);
    case "video":
      return cmdVideo(argv);
    case "audio":
      return cmdAudio(argv);
    case "feedback":
      return cmdFeedback(argv);
    case "backfill-media":
      return cmdBackfillMedia(argv);
    case "portfolio":
      return cmdPortfolio(argv);
    case "app":
      return cmdApp(argv);
    case "studio":
      return cmdStudio(argv);
    case "status":
      return cmdStatus(argv);
    default:
      throw new Error(`Unknown command "${command}". Run "designer --help".`);
  }
}

/**
 * Whether this file was run rather than imported.
 *
 * `main()` used to be called unconditionally at module scope, so importing this
 * file for any reason ran the CLI against whatever `process.argv` happened to
 * be — which is why none of the validation above could be unit-tested. The
 * realpath comparison is for the `bin` symlink: ESM resolves `import.meta.url`
 * through symlinks and `process.argv[1]` is the link itself, so the two only
 * agree once both are resolved.
 *
 * @returns {boolean}
 */
function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  if (resolve(entry) === self) return true;
  try {
    return realpathSync(entry) === self;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((err) => {
    console.error(`error: ${describeError(err)}`);
    process.exitCode = 1;
  });
}
