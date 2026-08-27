/**
 * Generation, as the web app needs it.
 *
 * Deliberately separate from `src/runner.js`, which is CLI-shaped: it owns a
 * module-global registry of in-flight jobs, installs process signal handlers
 * that call `process.exit`, and logs to stdout. Importing it into a long-lived
 * server would mean one Ctrl-C killed every user's request, and one request's
 * cancellation reaching into another's.
 *
 * Here a run is an object. Nothing is global, nothing touches the process, and
 * cancelling one round cannot affect another.
 *
 * The SDK is used server-side, which is what it is built for — the browser never
 * sees a Comfy key or talks to Comfy at all.
 */

import { Comfy, JobFailed } from "@comfyorg/sdk";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { imageGraph, NODES } from "../../src/graphs.js";

/** Comfy's own seed range for these models. */
const SEED_MAX = 2_147_483_647;

/** How long a single image is allowed to take before we give up on it. */
const IMAGE_TIMEOUT_MS = 5 * 60_000;

/** Where a project's work runs. Comfy Cloud unless told otherwise. */
export const DEPLOYMENT_HOST = "run.comfy.app";

/**
 * Resolve a project's target to a base URL.
 *
 * A dev-platform deployment is the same API v2 contract on a different host, so
 * it is a base URL and nothing else — no second code path, no second client.
 *
 * @param {{kind: "cloud"} | {kind: "deployment", id: string} | undefined | null} target
 * @returns {string|undefined} undefined means the SDK's own Comfy Cloud default
 */
export function baseUrlFor(target) {
  if (!target || target.kind === "cloud") return undefined;
  return `https://${target.id}.${DEPLOYMENT_HOST}`;
}

/**
 * @param {string} apiKey
 * @param {string} [baseUrl] omit for Comfy Cloud
 */
export function createComfy(apiKey, baseUrl) {
  const options = { apiKey, clientInfo: "claude-designer-studio" };
  // The positional form targets a specific deployment. Deliberately not the
  // COMFY_BASE_URL env var the SDK also honours: that is process-global, and a
  // server handling two projects on two targets would race itself.
  return baseUrl ? new Comfy(baseUrl, options) : new Comfy(options);
}

/**
 * Confirm a deployment exists and accepts this key, before a project is pointed
 * at it. Reading a job id that cannot exist is the cheapest authenticated call
 * the v2 contract has: 404 means we got through, 401/403 means we did not, and a
 * DNS failure means the id is wrong.
 *
 * @param {string} apiKey
 * @param {string} deploymentId
 * @returns {Promise<{ok: true} | {ok: false, error: string}>}
 */
export async function verifyDeployment(apiKey, deploymentId) {
  const id = String(deploymentId ?? "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{2,63}$/.test(id)) {
    return { ok: false, error: "That does not look like a deployment id." };
  }
  // `*.run.comfy.app` is a wildcard, so a wrong id resolves and answers 404 like
  // any other. What separates them is the message: platform-gateway resolves the
  // deployment before the job, so "deployment not found" means the id is bad and
  // "job not found" means it is good.
  const url = `https://${id}.${DEPLOYMENT_HOST}/api/v2/jobs/00000000-0000-0000-0000-000000000000`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "That deployment did not accept your key." };
    }
    if (res.status === 404) {
      const message = await errorMessage(res);
      // The gateway returns the same 404 for "no such deployment" and "not in
      // your workspace" on purpose, so nobody can probe for other people's
      // deployments. The wording has to cover both.
      if (/deployment not found/i.test(message)) {
        return {
          ok: false,
          error: `No deployment “${id}” on your account. Check the id, and that it belongs to the same workspace as your key.`,
        };
      }
      return { ok: true }; // reached the deployment; the probe job simply is not there
    }
    if (res.ok) return { ok: true };
    return { ok: false, error: `The deployment answered ${res.status}.` };
  } catch (err) {
    const message = /** @type {Error} */ (err).message;
    return {
      ok: false,
      error: /fetch failed|ENOTFOUND|getaddrinfo/i.test(message)
        ? `Could not reach “${id}” — check the id on platform.comfy.org.`
        : `Could not reach that deployment: ${message}`,
    };
  }
}

/** The gateway's error envelope is {error:{code,message}}; fall back to raw text. */
async function errorMessage(/** @type {Response} */ res) {
  try {
    const body = await res.json();
    return String(body?.error?.message ?? body?.message ?? "");
  } catch {
    return "";
  }
}

/**
 * Confirm a key works before the app pretends to be connected.
 *
 * Reads the caller's workspace off the v1 API rather than probing v2, because it
 * returns a name worth showing ("Personal Workspace") instead of only a yes/no.
 * A key that fails here fails everywhere, so this is the whole check.
 *
 * @param {string} apiKey
 * @returns {Promise<{ok: true, workspace: string, role?: string} | {ok: false, error: string}>}
 */
export async function verifyKey(apiKey) {
  if (!apiKey || typeof apiKey !== "string") return { ok: false, error: "No key supplied." };
  if (!apiKey.startsWith("comfyui-")) {
    return { ok: false, error: "That does not look like a Comfy key — they start with `comfyui-`." };
  }
  try {
    const res = await fetch("https://cloud.comfy.org/api/workspaces/current", {
      headers: { "X-API-Key": apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "Comfy rejected that key." };
    }
    if (!res.ok) return { ok: false, error: `Comfy returned ${res.status}.` };
    const body = /** @type {any} */ (await res.json());
    return { ok: true, workspace: body.name ?? "your workspace", role: body.role };
  } catch (err) {
    const message = /** @type {Error} */ (err).message;
    return { ok: false, error: `Could not reach Comfy: ${message}` };
  }
}

/** @returns {number} */
export function randomSeed() {
  return Math.floor(Math.random() * SEED_MAX);
}

/**
 * One generation round.
 *
 * Each option is an independent job: they are submitted together, land
 * independently, and one failure does not touch the others. `onSettled` fires as
 * each finishes so the browser can show a design the moment it exists rather
 * than when the slowest one does — which is the difference between a minute of
 * blank screen and a minute of watching.
 *
 * @param {Object} args
 * @param {Comfy} args.client
 * @param {string} args.apiKey            also authenticates the partner nodes inside the graph
 * @param {string} args.referencePath     the room photo, or a previous design when refining
 * @param {{id: string, prompt: string, seed: number, outputPath: string}[]} args.options
 * @param {(id: string, update: {status: string, error?: string}) => void} [args.onSettled]
 * @param {AbortSignal} [args.signal]
 * @returns {Promise<{id: string, ok: boolean, error?: string}[]>}
 */
export async function runRound({ client, apiKey, referencePath, options, onSettled, signal }) {
  // Uploaded once for the whole round. The SDK content-hashes it, so even across
  // rounds the same photo is not re-uploaded.
  const reference = client.assets.fromFile(referencePath);

  const settled = await Promise.all(
    options.map(async (option) => {
      try {
        throwIfAborted(signal);
        const workflow = client.workflows.fromJson(
          imageGraph({ prompt: option.prompt, seed: option.seed, filenamePrefix: option.id }),
        );
        workflow.setInput(NODES.image.load, "image", reference);

        const job = await client.submit(workflow, { apiKey, signal });
        await job.wait(IMAGE_TIMEOUT_MS, signal);
        if (job.status !== "succeeded") {
          throw new JobFailed(`ended ${job.status}`, { error: job.error });
        }

        const outputs = job.getOutputs(NODES.image.save);
        const image = outputs[0];
        if (!image) throw new Error("the job succeeded but returned no image");

        await mkdir(dirname(option.outputPath), { recursive: true });
        await image.toFile(option.outputPath);

        onSettled?.(option.id, { status: "completed" });
        return { id: option.id, ok: true };
      } catch (err) {
        const error = describeFailure(err);
        onSettled?.(option.id, { status: "failed", error });
        return { id: option.id, ok: false, error };
      }
    }),
  );

  return settled;
}

/**
 * Turn an SDK error into something a person can act on.
 *
 * The raw messages are written for a developer reading a stack trace; someone
 * who just clicked "Generate" needs to know whether to top up, wait, or change
 * what they asked for.
 *
 * @param {unknown} err
 * @returns {string}
 */
export function describeFailure(err) {
  if (err && typeof err === "object") {
    const e = /** @type {any} */ (err);
    if (e.name === "AbortError") return "Cancelled.";
    // 402 here is "no active subscription on this workspace", not "ran out
    // mid-round" — verified against a real key whose account has none. Saying
    // "out of credits" sends someone to top up a balance that is not the problem.
    if (e.code === "insufficient_credits") {
      return "This Comfy account has no active subscription, so it cannot run workflows. Add one at cloud.comfy.org.";
    }
    if (e.code === "queue_full") return "Comfy is busy right now — try again in a moment.";
    if (e.code === "unauthorized" || e.httpStatus === 401) return "Comfy rejected the API key.";
    if (e.code === "forbidden" || e.httpStatus === 403) return "This account cannot run that.";
    // A node blew up inside the workflow: its own message is the useful part.
    if (e.error?.message) return String(e.error.message);
    if (e.message) return String(e.message);
  }
  return "Generation failed.";
}

/** @param {AbortSignal|undefined} signal */
function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error("Cancelled.");
    err.name = "AbortError";
    throw err;
  }
}
