/**
 * Job orchestration: submit, wait, download, record.
 *
 * The important behaviours, all of which used to be a human-in-the-loop
 * sequence of MCP calls:
 *
 *   - Reference photos are committed once per batch. The SDK hashes locally and
 *     skips the upload if the server already has those bytes, so twelve
 *     variations on one room photo cost one upload, not twelve.
 *   - Every generation in a batch is in flight at the same time (up to a
 *     concurrency cap), so a batch takes about as long as its slowest job.
 *   - data.json is updated as each job lands, not after the batch. A crash
 *     halfway through leaves the finished work recorded.
 *   - One failure does not take down the batch — it is recorded as `failed`
 *     with its error and the rest continue.
 */

import { randomInt } from "node:crypto";

import { JobFailed } from "@comfyorg/sdk";

import { ensureOutputDirs, relativeToProject, resolveInProject } from "./config.js";

/** @typedef {import("./config.js").Config} Config */
/** @typedef {import("./store.js").Store} Store */
/** @typedef {import("@comfyorg/sdk").Job} Job */

/** A seed inside Nano Banana's accepted range. */
export function randomSeed() {
  return randomInt(1, 2_147_483_647);
}

/**
 * Jobs currently running on the server.
 *
 * Aborting an `AbortSignal` — or killing this process — stops the *client*
 * waiting for a job; it does NOT stop the job. A cancelled `run()` keeps
 * executing server-side to completion and keeps billing. Verified: after a
 * local abort, the job was still `running` at +15s and `succeeded` at +30s.
 * `job.cancel()` is the only thing that actually stops it, so we track handles
 * and cancel them explicitly on interrupt.
 */
/** @type {Set<{ job: Job, onCancel?: () => void }>} */
const inFlight = new Set();

/**
 * Cancel in-flight jobs on Ctrl-C instead of orphaning a batch of paid work,
 * and leave data.json describing what actually happened rather than a stale
 * `generating`. A second interrupt exits immediately, so this can never trap
 * the terminal.
 *
 * @param {object} [options]
 * @param {() => Promise<void>} [options.flush] Persist state after marking.
 * @param {(message: string) => void} [options.log]
 */
export function installInterruptHandler({ flush, log = console.error } = {}) {
  let cancelling = false;
  const handler = async () => {
    if (cancelling || inFlight.size === 0) process.exit(130);
    cancelling = true;
    const entries = [...inFlight];
    log(`\nInterrupted — cancelling ${entries.length} running job(s) (Ctrl-C again to leave them)…`);
    await Promise.allSettled(entries.map((entry) => entry.job.cancel()));
    for (const entry of entries) entry.onCancel?.();
    await flush?.().catch(() => {});
    log(`cancelled ${entries.length} job(s).`);
    process.exit(130);
  };
  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
}

/**
 * Best-effort human-readable status from a `preview` event.
 *
 * The event is typed `Preview { contentType, data: Uint8Array }` and arrives
 * declaring `image/jpeg`, which invites you to render it. For partner nodes it
 * is not an image at all — it is a status line ("Status: Uploading reference
 * images\nTime elapsed: 2s") behind a small binary header. Decoding it is the
 * only progress signal these nodes give, so we pull the text out and ignore the
 * declared content type.
 *
 * @param {Uint8Array} data
 * @returns {string|null}
 */
export function previewStatusText(data) {
  const match = /[A-Za-z][\x20-\x7e\n]*/.exec(Buffer.from(data).toString("utf8"));
  return match ? match[0].trim() : null;
}

/**
 * Submit, optionally narrate, and wait — with the handle registered so an
 * interrupt can cancel it.
 *
 * @param {object} options
 * @param {import("@comfyorg/sdk").Comfy} options.client
 * @param {import("@comfyorg/sdk").Workflow} options.workflow
 * @param {string} options.apiKey
 * @param {number} options.timeoutMs
 * @param {boolean} [options.watch]
 * @param {(message: string) => void} [options.onStatus]
 * @param {(job: Job) => Promise<void>} [options.onSubmit]
 * @param {() => void} [options.onCancel] Called if an interrupt cancels this job.
 * @returns {Promise<Job>}
 */
async function runTracked({
  client,
  workflow,
  apiKey,
  timeoutMs,
  watch,
  onStatus,
  onSubmit,
  onCancel,
}) {
  const job = await client.submit(workflow, { apiKey });
  const entry = { job, onCancel };
  inFlight.add(entry);
  try {
    await onSubmit?.(job);

    if (watch && onStatus) {
      let lastPhase = "";
      for await (const event of job.events()) {
        if (event.kind === "preview") {
          const text = previewStatusText(event.data);
          if (!text) continue;
          // The status text carries a live "Time elapsed: Ns" counter, so it
          // differs every second. Dedupe on the phase alone or this prints once
          // per second for the whole job.
          const [phase] = text.split("\n");
          if (phase === lastPhase) continue;
          lastPhase = phase;
          onStatus(phase.replace(/^Status:\s*/, ""));
        } else if (event.kind === "statusChange") {
          if (event.status === "succeeded" || event.status === "failed") break;
        }
      }
    }

    // Polling stays authoritative even after streaming — the stream carries no
    // replay cursor and can drop without ever reporting the terminal state.
    await job.wait(timeoutMs);
    if (job.status !== "succeeded") {
      throw new JobFailed(`job ${job.id} ended ${job.status}`, { error: job.error });
    }
    return job;
  } finally {
    inFlight.delete(entry);
  }
}

/**
 * Refuse a concurrency that would quietly do nothing.
 *
 * `Number("abc")` is NaN, `Math.min(NaN, n)` is NaN, and `Array.from({length:
 * NaN})` is an empty array — so a garbage `--concurrency` used to spawn zero
 * workers, resolve `Promise.all([])` instantly and report `0/10 completed in
 * 0s` with no error anywhere. The rows for those ten jobs were already on disk
 * as `generating`, and nothing was ever going to resolve them. Checked before
 * anything is written, so the batch fails instead of half-existing.
 *
 * @param {number} limit
 * @returns {number}
 */
export function assertConcurrency(limit) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(
      `--concurrency must be a positive whole number, got ${JSON.stringify(limit)}.`,
    );
  }
  return limit;
}

/**
 * Names that are safe to turn into a filename under `generated/`.
 *
 * `--name` reaches `resolveInProject` as `generated/video/<name>.mp4`, so a
 * name is a path fragment whether or not it was meant to be one. The project
 * boundary in config.js catches an escape, but a slug rule catches it here with
 * a message about the flag the user actually typed.
 */
const SAFE_MEDIA_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * @param {string} name
 * @returns {string}
 */
export function assertMediaName(name) {
  if (typeof name !== "string" || !SAFE_MEDIA_NAME.test(name)) {
    throw new Error(
      `--name must start with a letter or digit and contain only letters, digits, ` +
        `dashes and underscores (got ${JSON.stringify(name)}). It becomes a filename ` +
        `under generated/.`,
    );
  }
  return name;
}

/**
 * Run `tasks` with at most `limit` in flight. Never rejects: each slot resolves
 * to `{ok: true, value}` or `{ok: false, error}` so one bad job cannot abort
 * the batch.
 *
 * @template T
 * @param {Array<() => Promise<T>>} tasks
 * @param {number} limit
 * @returns {Promise<Array<{ok: true, value: T} | {ok: false, error: Error}>>}
 */
export async function runPool(tasks, limit) {
  assertConcurrency(limit);
  /** @type {Array<{ok: true, value: T} | {ok: false, error: Error}>} */
  const results = new Array(tasks.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= tasks.length) return;
      try {
        results[index] = { ok: true, value: await tasks[index]() };
      } catch (err) {
        results[index] = { ok: false, error: /** @type {Error} */ (err) };
      }
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * Turn an SDK error into something a designer can act on. `JobFailed` carries
 * the node-level detail, which is where partner-node problems (content refusal,
 * bad combo value, provider outage) actually show up.
 * @param {unknown} err
 * @returns {string}
 */
export function describeError(err) {
  if (err instanceof JobFailed) {
    const detail = err.error ? ` — ${JSON.stringify(err.error)}` : "";
    return `${err.message}${detail}`;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Commit each distinct reference photo once and hand back a lookup of
 * path -> asset handle. Committing up front matters: if N parallel submits each
 * raced the same lazy handle they would each start their own upload.
 *
 * @param {Config} config
 * @param {import("@comfyorg/sdk").Comfy} client
 * @param {string[]} paths Project-relative or absolute.
 * @param {(message: string) => void} log
 * @returns {Promise<Map<string, import("@comfyorg/sdk").Asset>>}
 */
export async function commitReferences(config, client, paths, log) {
  /** @type {Map<string, import("@comfyorg/sdk").Asset>} */
  const assets = new Map();
  for (const path of new Set(paths)) {
    const asset = client.assets.fromFile(resolveInProject(config, path));
    await asset.commit();
    assets.set(path, asset);
    log(`  reference ${path} → ${asset.createdNew ? "uploaded" : "already on server"}`);
  }
  return assets;
}

/**
 * @typedef {object} GenerationSpec
 * @property {string} title
 * @property {string} prompt
 * @property {string} [reasoning]
 * @property {number} [seed]
 * @property {string} [reference] Overrides the room photo — use a previous
 *   generation's path to iterate on an output rather than the original room.
 * @property {"1K"|"2K"|"4K"} [resolution]
 * @property {string} [aspectRatio]
 */

/**
 * Generate a batch of images for one room.
 *
 * @param {object} options
 * @param {Config} options.config
 * @param {import("@comfyorg/sdk").Comfy} options.client
 * @param {Store} options.store
 * @param {string} options.roomId
 * @param {GenerationSpec[]} options.specs
 * @param {"1K"|"2K"|"4K"} [options.resolution]
 * @param {number} [options.concurrency]
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.watch] Stream per-job status lines.
 * @param {(message: string) => void} [options.log]
 * @returns {Promise<{ succeeded: number, failed: number, ids: string[] }>}
 */
export async function generateImages({
  config,
  client,
  store,
  roomId,
  specs,
  resolution = "2K",
  concurrency = 8,
  timeoutMs = 600_000,
  watch = false,
  log = console.log,
}) {
  const { imageGraph, NODES } = await import("./graphs.js");
  assertConcurrency(concurrency);
  await ensureOutputDirs(config);

  const room = store.room(roomId);
  const ids = store.allocateIds(room, specs.length);

  const references = specs.map((spec) => spec.reference ?? room.reference);
  const assets = await commitReferences(config, client, references, log);

  // Record every generation as `generating` before any submit, so an interrupted
  // batch still shows what was attempted.
  const generations = specs.map((spec, i) =>
    store.addGeneration(room, {
      id: ids[i],
      title: spec.title,
      prompt: spec.prompt,
      reasoning: spec.reasoning ?? "",
      seed: spec.seed ?? randomSeed(),
      image: `generated/${ids[i]}.png`,
      ...(spec.reference ? { reference: spec.reference } : {}),
    }),
  );
  await store.save();

  log(`Generating ${specs.length} option(s) for ${room.name} at ${resolution}…`);

  const tasks = specs.map((spec, i) => async () => {
    const generation = generations[i];
    const graph = imageGraph({
      prompt: spec.prompt,
      seed: /** @type {number} */ (generation.seed),
      resolution: spec.resolution ?? resolution,
      aspectRatio: spec.aspectRatio ?? "auto",
      filenamePrefix: generation.id,
    });

    const workflow = client.workflows.fromJson(graph);
    workflow.setInput(NODES.image.load, "image", assets.get(references[i]));

    try {
      const job = await runTracked({
        client,
        workflow,
        apiKey: config.apiKey,
        timeoutMs,
        watch,
        onStatus: (text) => log(`  … ${generation.id}  ${text}`),
        // Record the job id as soon as it exists, so an interrupted or crashed
        // run still leaves a trace of what was actually submitted.
        onSubmit: async (submitted) => {
          generation.jobId = submitted.id;
          await store.save();
        },
        onCancel: () => {
          generation.status = "failed";
          generation.error = "canceled by interrupt";
        },
      });

      const output = job.getOutputs(NODES.image.save)[0];
      if (!output) throw new Error("job succeeded but produced no image output");

      const destination = resolveInProject(config, `generated/${generation.id}.png`);
      await output.toFile(destination);

      generation.status = "completed";
      generation.image = relativeToProject(config, destination);
      generation.timestamp = new Date().toISOString();
      await store.save();

      log(`  ✓ ${generation.id}  ${generation.title}`);
      return generation.id;
    } catch (err) {
      generation.status = "failed";
      generation.error = describeError(err);
      await store.save();
      log(`  ✗ ${generation.id}  ${generation.title} — ${generation.error}`);
      throw err;
    }
  });

  const results = await runPool(tasks, concurrency);
  const succeeded = results.filter((r) => r.ok).length;
  return { succeeded, failed: results.length - succeeded, ids };
}

/**
 * Generate a video and record it under `media.video`.
 *
 * `kind: "transform"` needs `from` (the before photo) and `to` (the final
 * design); `kind: "ambient"` needs only `to`.
 *
 * @param {object} options
 * @param {Config} options.config
 * @param {import("@comfyorg/sdk").Comfy} options.client
 * @param {Store} options.store
 * @param {"transform"|"ambient"} options.kind
 * @param {string} options.name
 * @param {string} options.prompt
 * @param {string} options.to
 * @param {string} [options.from]
 * @param {string} [options.room]
 * @param {number} [options.duration]
 * @param {"4k"|"1080p"|"720p"} [options.resolution]
 * @param {number} [options.seed]
 * @param {number} [options.timeoutMs]
 * @param {(message: string) => void} [options.log]
 * @returns {Promise<string>} Project-relative path to the saved video.
 */
export async function generateVideo({
  config,
  client,
  store,
  kind,
  name,
  prompt,
  to,
  from,
  room,
  duration = kind === "transform" ? 10 : 5,
  resolution = "1080p",
  seed = randomSeed(),
  timeoutMs = 1_800_000,
  log = console.log,
}) {
  const { transformVideoGraph, ambientVideoGraph, NODES } = await import("./graphs.js");
  assertMediaName(name);
  await ensureOutputDirs(config);

  if (kind === "transform" && !from) {
    throw new Error("transform videos need --from (the before photo) as well as --to");
  }

  const paths = kind === "transform" ? [/** @type {string} */ (from), to] : [to];
  const assets = await commitReferences(config, client, paths, log);

  const nodes = kind === "transform" ? NODES.transform : NODES.ambient;
  const graph =
    kind === "transform"
      ? transformVideoGraph({ prompt, seed, duration, resolution, filenamePrefix: name })
      : ambientVideoGraph({ prompt, seed, duration, resolution, filenamePrefix: name });

  const workflow = client.workflows.fromJson(graph);
  if (kind === "transform") {
    workflow.setInput(NODES.transform.loadFirst, "image", assets.get(/** @type {string} */ (from)));
    workflow.setInput(NODES.transform.loadLast, "image", assets.get(to));
  } else {
    workflow.setInput(NODES.ambient.load, "image", assets.get(to));
  }

  log(`Generating ${kind} video "${name}" (${duration}s, ${resolution})…`);
  const job = await runTracked({
    client,
    workflow,
    apiKey: config.apiKey,
    timeoutMs,
    watch: true,
    onStatus: (text) => log(`  … ${text}`),
  });

  const output = job.getOutputs(nodes.save)[0];
  if (!output) throw new Error("job succeeded but produced no video output");

  // Video downloads through the same output handle as images — no signed-URL
  // curl with a hand-passed API key, which is what this replaced.
  const destination = resolveInProject(config, `generated/video/${name}.mp4`);
  await output.toFile(destination);

  const file = relativeToProject(config, destination);
  store.addMedia({
    name,
    kind,
    file,
    prompt,
    room,
    duration,
    jobId: job.id,
    timestamp: new Date().toISOString(),
  });
  await store.save();

  log(`  ✓ ${file}`);
  return file;
}

/**
 * Generate an ambient soundscape and record it under `media.audio`.
 *
 * @param {object} options
 * @param {Config} options.config
 * @param {import("@comfyorg/sdk").Comfy} options.client
 * @param {Store} options.store
 * @param {string} options.name
 * @param {string} options.prompt
 * @param {number} [options.duration]
 * @param {boolean} [options.loop]
 * @param {number} [options.timeoutMs]
 * @param {(message: string) => void} [options.log]
 * @returns {Promise<string>} Project-relative path to the saved audio.
 */
export async function generateAudio({
  config,
  client,
  store,
  name,
  prompt,
  duration = 20,
  loop = true,
  timeoutMs = 600_000,
  log = console.log,
}) {
  const { audioGraph, NODES } = await import("./graphs.js");
  assertMediaName(name);
  await ensureOutputDirs(config);

  const workflow = client.workflows.fromJson(
    audioGraph({ prompt, duration, loop, filenamePrefix: name }),
  );

  log(`Generating audio "${name}" (${duration}s)…`);
  const job = await runTracked({ client, workflow, apiKey: config.apiKey, timeoutMs });

  const output = job.getOutputs(NODES.audio.save)[0];
  if (!output) throw new Error("job succeeded but produced no audio output");

  const destination = resolveInProject(config, `generated/audio/${name}.mp3`);
  await output.toFile(destination);

  const file = relativeToProject(config, destination);
  store.addMedia({
    name,
    kind: "audio",
    file,
    prompt,
    duration,
    jobId: job.id,
    timestamp: new Date().toISOString(),
  });
  await store.save();

  log(`  ✓ ${file}`);
  return file;
}
