import { Comfy } from "@comfyorg/sdk";

const KEY = process.env.COMFY_API_KEY;
const REF = "/Users/deepmehta/Desktop/fillmore/design/original/bedroom.JPG";
const client = new Comfy({ apiKey: KEY });

function build(seed) {
  const wf = client.workflows.fromJson({
    "1": { class_type: "LoadImage", inputs: { image: null } },
    "2": {
      class_type: "GeminiNanoBanana2V2",
      inputs: {
        prompt: "Redesign this bedroom, warm scandinavian, cream linen, oak.",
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
  });
  wf.setInput("1", "image", client.assets.fromFile(REF));
  return wf;
}

// Q1: is a 52-byte "image/jpeg" preview a real image?
console.log("=== preview payload ===");
const streamed = await client.submit(build(1234), { apiKey: KEY });
for await (const event of streamed.events()) {
  if (event.kind === "preview") {
    const b = event.data;
    console.log(`  ${b.length} bytes; first: ${[...b.slice(0, 12)].map((x) => x.toString(16).padStart(2, "0")).join(" ")}`);
    console.log(`  JPEG SOI (ffd8)? ${b[0] === 0xff && b[1] === 0xd8}`);
    console.log(`  as utf8: ${JSON.stringify(Buffer.from(b).toString("utf8").slice(0, 80))}`);
    break;
  }
}
await streamed.cancel().catch(() => {});

// Q2: does aborting the client-side wait cancel the server-side job, or does it
//     keep running (and keep costing) after Ctrl-C?
console.log("\n=== abort vs server-side job ===");
const submitted = await client.submit(build(4321), { apiKey: KEY });
console.log(`  submitted ${submitted.id}`);

const controller = new AbortController();
setTimeout(() => controller.abort(), 2000);
try {
  await submitted.wait(undefined, controller.signal);
} catch (err) {
  console.log(`  wait aborted: ${err.constructor.name}`);
}

// Fresh client, so we are reading real server state, not a stale local object.
const observer = new Comfy({ apiKey: KEY });
for (const delay of [1000, 15000, 30000]) {
  await new Promise((r) => setTimeout(r, delay));
  const seen = await observer.jobs.get(submitted.id);
  console.log(`  +${delay / 1000}s server status: ${seen.status}`);
}
console.log("  → if this reaches 'succeeded', the abort did NOT stop the work.");
await observer.jobs.get(submitted.id).then((j) => j.cancel().catch(() => {}));
