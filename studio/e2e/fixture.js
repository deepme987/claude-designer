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
      {
        // A room id with a percent sign. Legal in a URL fragment, survives
        // assignment, and used to throw URIError out of decodeURIComponent —
        // which in the state initializer took the whole page down to blank.
        id: "odd%room",
        name: "Odd Room",
        // An EMPTY openQuestions array rendered a literal "0", because preact
        // prints numbers and `[].length && x` yields 0 rather than false.
        openQuestions: [],
        generations: [
          {
            // Completed, with no image. `status` is optional in real data and a
            // failed or interrupted row keeps a path to a file never written, so
            // this must not render <img src=""> — which resolves to the page.
            id: "od-001",
            title: "Never downloaded",
            status: "completed",
            prompt: "p",
            reasoning: "r",
            timestamp: "2026-04-09T13:00:00Z",
            feedback: "",
          },
        ],
      },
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

// ---- portfolio --------------------------------------------------------------

/**
 * The portfolio layer, added ON TOP of the project above rather than folded
 * into it: the studio suite's 21 tests run against `buildFixture()` exactly as
 * it was, and nothing here changes what they see.
 *
 * Three rooms in the walk, chosen to cover all three shapes the page has to
 * render:
 *
 *   living-room  full     a final AND a palette; has a reference photo, so the
 *                         before/after slider renders, plus a video on disk
 *   bedroom      brief    a final, no palette; NO reference photo, so there is
 *                         nothing to compare against and it shows one still
 *   empty-room   brief    no entry under `rooms` at all — the room that the old
 *                         page silently dropped. It must still appear.
 *
 * `hero.video` names a file that is deliberately NOT on disk, so the page has
 * to resolve it to nothing and emit no `<video>` for it.
 */
export const PORTFOLIO_CONFIG = {
  title: "The Fillmore Apartment",
  eyebrow: "Interior Design",
  subtitle: "Three rooms, one continuous idea.",
  hero: { poster: "lr-001", video: "generated/video/never-rendered.mp4" },
  sections: {
    concept: { title: "The Concept", body: "One material runs through every room." },
    canvas: { title: "The Canvas", body: "What we started with." },
    exploration: { title: "The Exploration", body: "Every option we tried, in order." },
    journey: { title: "The Complete Journey", tagline: "One home, start to finish." },
  },
  themes: {
    forest: { label: "Forest", color: "#4a6b4f" },
    terra: { label: "Terracotta", color: "#b0682a" },
  },
  walk: ["living-room", "bedroom", "empty-room"],
  rooms: {
    "living-room": {
      theme: "forest",
      final: "lr-002",
      narrative: "South light all afternoon, so the palette stays low and warm.",
      palette: [
        { name: "Oak", hex: "#c9a227" },
        { name: "Moss", hex: "#4a6b4f" },
      ],
      pieces: [{ name: "Oak sideboard", detail: "2.1m, white oak" }],
      shopping: [{ text: "Rug, 8x10 wool", ordered: true }, { text: "Floor lamp" }],
      video: "generated/video/lr-transform.mp4",
    },
    bedroom: {
      theme: "terra",
      final: "bd-001",
      narrative: "Warm earth, and nothing else competing with it.",
    },
  },
  // lr-002 carries feedback; lr-003 carries none, so one tile gets a caption and
  // the other must get no caption rather than an invented one.
  filmstrip: ["lr-002", "lr-003"],
};

/** Enough bytes to be a file. It is never decoded — only its presence matters. */
const MP4 = Buffer.from("00000018667479706d70343200000000", "hex");

/** Write portfolio.json. Cheap, so tests re-assert a clean config per run. */
/** @param {any} config */
export async function writePortfolioConfig(config = PORTFOLIO_CONFIG) {
  await writeFile(join(FIXTURE_DIR, "portfolio.json"), JSON.stringify(config, null, 2));
}

export async function buildPortfolioFixture() {
  await buildFixture();

  // A video only reaches a room section if it is on disk AND data.json says
  // which room it belongs to — scanMedia supplies the first, the media block
  // the second.
  await mkdir(join(FIXTURE_DIR, "generated", "video"), { recursive: true });
  await writeFile(join(FIXTURE_DIR, "generated", "video", "lr-transform.mp4"), MP4);
  await editData((data) => {
    data.media = {
      video: [
        {
          name: "lr-transform",
          kind: "transform",
          file: "generated/video/lr-transform.mp4",
          room: "living-room",
        },
      ],
      audio: [],
    };
  });

  await writePortfolioConfig();
  return FIXTURE_DIR;
}
