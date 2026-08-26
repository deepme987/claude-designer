/**
 * DX probe: live progress and cancellation — the two things a batch UI needs
 * and the two things polling alone cannot give you.
 */
import { Comfy } from "@comfyorg/sdk";

const KEY = process.env.COMFY_API_KEY;
const REF = "/Users/deepmehta/Desktop/fillmore/design/original/bedroom.JPG";
const client = new Comfy({ apiKey: KEY });

function graph(seed) {
  return {
    "1": { class_type: "LoadImage", inputs: { image: null } },
    "2": {
      class_type: "GeminiNanoBanana2V2",
      inputs: {
        prompt:
          "Redesign this bedroom in warm Scandinavian minimal style, cream linen bedding, light oak frame, sage accents.",
        model: "Nano Banana 2 (Gemini 3.1 Flash Image)",
        "model.aspect_ratio": "auto",
        "model.resolution": "2K",
        "model.thinking_level": "HIGH",
        "model.images.image_1": ["1", 0],
        seed,
        response_modalities: "IMAGE",
      },
    },
    "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "probe" } },
  };
}

function build(seed) {
  const wf = client.workflows.fromJson(graph(seed));
  wf.setInput("1", "image", client.assets.fromFile(REF));
  return wf;
}

// ---- 1. What does a partner-node job actually stream? -----------------------
console.log("=== events() on a Nano Banana job ===");
const t0 = Date.now();
const el = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

const job = await client.submit(build(777), { apiKey: KEY });
console.log(`${el()}  submitted ${job.id}`);

let eventCount = 0;
for await (const event of job.events()) {
  eventCount++;
  const extra =
    event.kind === "progress"
      ? `value=${event.value} node=${event.currentNode} ${event.nodesDone}/${event.nodesTotal} step=${event.step}/${event.steps}`
      : event.kind === "statusChange"
        ? `status=${event.status} queuePos=${event.queuePosition}`
        : event.kind === "outputReady"
          ? `output=${event.output.name} node=${event.output.nodeId}`
          : event.kind === "log"
            ? `[${event.level}] ${event.message}`
            : `${event.contentType} ${event.data?.length ?? 0}B`;
  console.log(`${el()}  ${event.kind.padEnd(13)} ${extra}`);
  if (event.kind === "statusChange" && ["succeeded", "failed"].includes(event.status)) break;
}
console.log(`${el()}  ${eventCount} events total\n`);

// getDownloadUrl: can the review interface point straight at the asset instead
// of us pulling 8 MB through the process?
await job.refresh();
const out = job.getOutputs("3")[0];
if (out) {
  const { url, expiresAt } = await out.getDownloadUrl();
  console.log(`download url host: ${new URL(url).host}`);
  console.log(`  self-authorizing: ${!url.includes("Authorization")} expires: ${expiresAt}`);
  const head = await fetch(url, { method: "GET", headers: { Range: "bytes=0-99" } });
  console.log(`  anonymous fetch (no key): HTTP ${head.status}\n`);
}

// ---- 2. Cancellation: does Ctrl-C actually stop the work? -------------------
console.log("=== cancellation ===");
const t1 = Date.now();
const el1 = () => `${((Date.now() - t1) / 1000).toFixed(1)}s`;

const doomed = await client.submit(build(888), { apiKey: KEY });
console.log(`${el1()}  submitted ${doomed.id}, cancelling in 3s`);
await new Promise((r) => setTimeout(r, 3000));

await doomed.cancel();
console.log(`${el1()}  cancel() returned, status=${doomed.status}`);
await new Promise((r) => setTimeout(r, 4000));
await doomed.refresh();
console.log(`${el1()}  after refresh, status=${doomed.status}`);

// And the abort path a Ctrl-C handler would actually use.
console.log("\n=== AbortSignal during run() ===");
const controller = new AbortController();
setTimeout(() => controller.abort(), 2500);
const t2 = Date.now();
try {
  await client.run(build(999), { apiKey: KEY, signal: controller.signal });
  console.log("  NO ERROR (unexpected)");
} catch (err) {
  console.log(`  ${((Date.now() - t2) / 1000).toFixed(1)}s  ${err.constructor.name}: ${err.message}`);
  console.log(`  NOTE: does aborting the wait also cancel the server-side job?`);
}
