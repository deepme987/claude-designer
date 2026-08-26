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
 *   designer status
 */

import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";

import { createClient, loadConfig } from "./config.js";
import { Store, prefixFor } from "./store.js";
import {
  describeError,
  generateAudio,
  generateImages,
  generateVideo,
  installInterruptHandler,
} from "./runner.js";

const USAGE = `
designer — Comfy Cloud integration for Claude Designer

Commands
  generate   Generate one or many design options for a room
  video      Generate a transformation or ambient video
  audio      Generate an ambient soundscape
  feedback   Record the client's reaction on a generation
  status     Show rooms, generation counts, and media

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
  --concurrency <n>      Jobs in flight. Default 8.
  --watch                Stream per-job status lines while they run.

video
  --kind <transform|ambient>  Default transform.
  --name <name>               Required. Output is generated/video/<name>.mp4.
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
`.trim();

/** @param {string|undefined} value @param {string} flag @returns {string} */
function required(value, flag) {
  if (!value) throw new Error(`${flag} is required. Run "designer --help" for usage.`);
  return value;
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
 * @param {Record<string, unknown>} values
 * @returns {Promise<{config: import("./config.js").Config, client: import("@comfyorg/sdk").Comfy, store: Store}>}
 */
async function context(values) {
  const config = loadConfig({
    project: /** @type {string|undefined} */ (values.project),
    apiKey: /** @type {string|undefined} */ (values["api-key"]),
  });
  const store = await Store.open(config.dataPath);
  return { config, client: createClient(config), store };
}

/** @param {string[]} argv */
async function cmdGenerate(argv) {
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

  const roomId = required(/** @type {string|undefined} */ (values.room), "--room");
  const { config, client, store } = await context(values);
  installInterruptHandler({ flush: () => store.save() });

  /** @type {import("./runner.js").GenerationSpec[]} */
  let specs;
  if (values.spec) {
    const parsed = JSON.parse(await readSpec(/** @type {string} */ (values.spec)));
    specs = Array.isArray(parsed) ? parsed : parsed.generations;
    if (!Array.isArray(specs) || specs.length === 0) {
      throw new Error('--spec must be a JSON array, or an object with a "generations" array.');
    }
  } else {
    specs = [
      {
        title: required(/** @type {string|undefined} */ (values.title), "--title"),
        prompt: required(/** @type {string|undefined} */ (values.prompt), "--prompt"),
        reasoning: /** @type {string|undefined} */ (values.reasoning),
        reference: /** @type {string|undefined} */ (values.reference),
        seed: values.seed ? Number(values.seed) : undefined,
      },
    ];
  }

  const started = Date.now();
  const result = await generateImages({
    config,
    client,
    store,
    roomId,
    specs,
    resolution: /** @type {"1K"|"2K"|"4K"} */ (values.resolution),
    concurrency: Number(values.concurrency),
    watch: /** @type {boolean} */ (values.watch),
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

  const { config, client, store } = await context(values);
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
    duration: values.duration ? Number(values.duration) : undefined,
    resolution: /** @type {"4k"|"1080p"|"720p"} */ (values.resolution),
    seed: values.seed ? Number(values.seed) : undefined,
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

  const { config, client, store } = await context(values);
  installInterruptHandler({ flush: () => store.save() });
  await generateAudio({
    config,
    client,
    store,
    name: required(/** @type {string|undefined} */ (values.name), "--name"),
    prompt: required(/** @type {string|undefined} */ (values.prompt), "--prompt"),
    duration: values.duration ? Number(values.duration) : undefined,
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
  const text = required(/** @type {string|undefined} */ (values.text), "--text");

  // Feedback is a pure data.json edit — no credentials needed, so this path
  // deliberately skips the client.
  const config = loadConfig({
    project: /** @type {string|undefined} */ (values.project),
    apiKey: /** @type {string|undefined} */ (values["api-key"]) ?? "unused",
  });
  const store = await Store.open(config.dataPath);
  const { room, generation } = store.generation(id);
  generation.feedback = text;
  await store.save();
  console.log(`Recorded feedback on ${id} (${room.name}): "${text}"`);
}

/** @param {string[]} argv */
async function cmdStatus(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { project: { type: "string" }, "api-key": { type: "string" } },
  });

  const config = loadConfig({
    project: /** @type {string|undefined} */ (values.project),
    apiKey: /** @type {string|undefined} */ (values["api-key"]) ?? "unused",
  });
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
    case "status":
      return cmdStatus(argv);
    default:
      throw new Error(`Unknown command "${command}". Run "designer --help".`);
  }
}

main().catch((err) => {
  console.error(`error: ${describeError(err)}`);
  process.exitCode = 1;
});
