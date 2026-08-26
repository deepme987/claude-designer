/**
 * A small, complete project built on disk for the e2e run.
 *
 * Real-shaped on purpose: generations carry exactly the eight keys a live
 * `data.json` has (no `seed`, no `jobId` — those postdate the CLI), one room has
 * no reference photo, one generation is mid-flight, and the document carries
 * `designDecisions` plus per-room prose that no schema documents. Those are the
 * shapes that actually break things.
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixture");

/** A 1x1 PNG — enough for <img> to decode and fire load. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** @param {number} n */
function generation(n, extra = {}) {
  return {
    id: `lr-${String(n).padStart(3, "0")}`,
    title: `Option ${n}`,
    status: "completed",
    image: `generated/lr-${String(n).padStart(3, "0")}.png`,
    prompt: `Redesign this living room, variation ${n}. A distinctive prompt string for ${n}.`,
    reasoning: `Explores direction ${n}.`,
    timestamp: `2026-04-09T1${n}:00:00Z`,
    feedback: n === 2 ? "Love the rug. Couch too bulky." : "",
    ...extra,
  };
}

export async function buildFixture() {
  await rm(FIXTURE_DIR, { recursive: true, force: true });
  await mkdir(join(FIXTURE_DIR, "generated"), { recursive: true });
  await mkdir(join(FIXTURE_DIR, "original"), { recursive: true });

  for (let n = 1; n <= 4; n++) {
    await writeFile(join(FIXTURE_DIR, "generated", `lr-${String(n).padStart(3, "0")}.png`), PNG);
  }
  await writeFile(join(FIXTURE_DIR, "generated", "bd-001.png"), PNG);
  await writeFile(join(FIXTURE_DIR, "original", "living.png"), PNG);

  const data = {
    lastUpdated: "2026-04-09T18:45:00",
    rooms: [
      {
        id: "living-room",
        name: "Living Room",
        priority: 80,
        reference: "original/living.png",
        notes: "South-facing, gets strong afternoon light.",
        currentState: {
          summary: "Sparse, mostly empty.",
          fixed: ["Fireplace", "Bay window"],
          furniture: ["Grey couch"],
          temporary: ["Moving boxes"],
          lighting: "Bright afternoon",
          view: "Street trees",
        },
        openQuestions: ["Can the desk move to the bedroom?"],
        generations: [
          generation(1),
          generation(2),
          generation(3),
          generation(4, { id: "lr-005", title: "In progress", status: "generating", image: undefined }),
        ],
      },
      {
        // No reference photo: compare must not be offered here.
        id: "bedroom",
        name: "Bedroom",
        priority: 10,
        notes: "",
        generations: [
          {
            id: "bd-001",
            title: "Terracotta",
            status: "completed",
            image: "generated/bd-001.png",
            prompt: "Bedroom in warm terracotta.",
            reasoning: "Warm earth direction.",
            timestamp: "2026-04-09T12:00:00Z",
            feedback: "",
          },
        ],
      },
      { id: "empty-room", name: "Empty Room", generations: [] },
    ],
    designDecisions: { theme: "forest", couch: "cream 3-seater" },
  };

  await writeFile(join(FIXTURE_DIR, "data.json"), JSON.stringify(data, null, 2));
  return FIXTURE_DIR;
}

export async function destroyFixture() {
  await rm(FIXTURE_DIR, { recursive: true, force: true });
}

/** @param {(data: any) => void} mutate */
export async function editData(mutate) {
  const { readFile } = await import("node:fs/promises");
  const data = JSON.parse(await readFile(join(FIXTURE_DIR, "data.json"), "utf-8"));
  mutate(data);
  await writeFile(join(FIXTURE_DIR, "data.json"), JSON.stringify(data, null, 2));
}
