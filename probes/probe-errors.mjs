/**
 * DX probe: what does the SDK do when you get it wrong?
 * Every case here is a mistake a real integrator makes on day one.
 */
import { Comfy } from "@comfyorg/sdk";

const KEY = process.env.COMFY_API_KEY;
const REF = "/Users/deepmehta/Desktop/fillmore/design/original/living.JPG";

const good = (over = {}) => ({
  "1": { class_type: "LoadImage", inputs: { image: null } },
  "2": {
    class_type: "GeminiNanoBanana2V2",
    inputs: {
      prompt: "a cozy room",
      model: "Nano Banana 2 (Gemini 3.1 Flash Image)",
      "model.aspect_ratio": "auto",
      "model.resolution": "2K",
      "model.thinking_level": "HIGH",
      "model.images.image_1": ["1", 0],
      seed: 1,
      response_modalities: "IMAGE",
      ...over,
    },
  },
  "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "probe" } },
});

async function probe(name, fn) {
  try {
    await fn();
    console.log(`\n### ${name}\n  NO ERROR (unexpected)`);
  } catch (err) {
    console.log(`\n### ${name}`);
    console.log(`  class:   ${err.constructor.name}`);
    console.log(`  message: ${err.message}`);
    for (const k of ["code", "status", "details", "error", "retryAfter"]) {
      if (err[k] !== undefined) console.log(`  .${k}: ${JSON.stringify(err[k])?.slice(0, 400)}`);
    }
  }
}

// 1. Wrong credential.
await probe("bad api key", async () => {
  const c = new Comfy({ apiKey: "comfyui-totally-invalid-key" });
  const wf = c.workflows.fromJson(good());
  wf.setInput("1", "image", c.assets.fromFile(REF));
  await c.submit(wf);
});

// 2. Typo in a local path — the single most common day-one mistake.
await probe("missing local reference file", async () => {
  const c = new Comfy({ apiKey: KEY });
  const wf = c.workflows.fromJson(good());
  wf.setInput("1", "image", c.assets.fromFile("/nope/does-not-exist.png"));
  await c.submit(wf);
});

// 3. Node that does not exist (or a deprecated one you misremembered).
await probe("unknown class_type", async () => {
  const c = new Comfy({ apiKey: KEY });
  const wf = c.workflows.fromJson({
    "1": { class_type: "TotallyMadeUpNode", inputs: { foo: 1 } },
    "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "x" } },
  });
  await c.submit(wf);
});

// 4. Pasting the UI-format JSON (the file the "Save" button gives you) instead
//    of "Save (API Format)". Everyone does this once.
await probe("UI-format workflow", async () => {
  const c = new Comfy({ apiKey: KEY });
  const wf = c.workflows.fromJson({
    last_node_id: 3,
    nodes: [{ id: 1, type: "LoadImage" }],
    links: [],
  });
  await c.submit(wf);
});

// 5. Dynamic-combo settings sent flat instead of dotted — the trap this node
//    family sets for you.
await probe("dynamic combo sent flat", async () => {
  const c = new Comfy({ apiKey: KEY });
  const graph = good();
  delete graph["2"].inputs["model.resolution"];
  graph["2"].inputs.resolution = "2K";
  const wf = c.workflows.fromJson(graph);
  wf.setInput("1", "image", c.assets.fromFile(REF));
  const job = await c.submit(wf);
  await job.result();
});

// 6. Valid graph, invalid enum value.
await probe("invalid combo value", async () => {
  const c = new Comfy({ apiKey: KEY });
  const wf = c.workflows.fromJson(good({ "model.resolution": "8K" }));
  wf.setInput("1", "image", c.assets.fromFile(REF));
  const job = await c.submit(wf);
  await job.result();
});

// 7. Forgetting to wire the image at all.
await probe("unset asset placeholder (null image)", async () => {
  const c = new Comfy({ apiKey: KEY });
  const wf = c.workflows.fromJson(good());
  const job = await c.submit(wf);
  await job.result();
});
