import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPortfolio, scaffoldPortfolio, PORTFOLIO_FILENAME } from "../lib/portfolio.js";

/**
 * Real directories, not mocks. `buildPortfolio` reads portfolio.json off disk
 * and the whole contract is about what is and is not there, so stubbing the
 * filesystem would stub out the thing under test.
 */

/** @type {string} */
let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-portfolio-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** @param {string} id @param {object} [extra] */
const gen = (id, extra = {}) => ({ id, title: id.toUpperCase(), image: `generated/${id}.png`, ...extra });

/** A three-room project: two with references, one without, one with no options. */
/** @returns {any} */
function project() {
  return {
    rooms: [
      {
        id: "living-room",
        name: "Living Room",
        reference: "original/living.png",
        generations: [gen("lr-001"), gen("lr-002", { feedback: "Love the rug. Couch too bulky." }), gen("lr-003")],
      },
      { id: "bedroom", name: "Bedroom", generations: [gen("bd-001"), gen("bd-002")] },
      { id: "hall", name: "Hall", reference: "original/hall.png", generations: [] },
    ],
    designDecisions: { theme: "forest" },
  };
}

const noMedia = { video: [], audio: [] };

/** @param {unknown} config @returns {Promise<any>} */
/**
 * @param {any} config
 * @param {{media?: any, reactions?: any, proj?: any}} [opts]
 * @returns {Promise<any>}
 */
async function build(config, { media = noMedia, reactions = {}, proj = project() } = {}) {
  if (config !== undefined) {
    await writeFile(
      join(dir, PORTFOLIO_FILENAME),
      typeof config === "string" ? config : JSON.stringify(config),
    );
  }
  return buildPortfolio(dir, proj, media, reactions);
}

// ---- configuration ----------------------------------------------------------

describe("an unconfigured project", () => {
  test("says there is no portfolio yet rather than throwing", async () => {
    const result = await build(undefined);
    assert.equal(result.configured, false);
    assert.match(result.reason, /No portfolio\.json yet/);
  });

  // A half-written file is the common case mid-edit, and it must not look the
  // same as a crash: the page has a command to print for it.
  test("reports malformed JSON as unconfigured, with the parser's complaint", async () => {
    const result = await build("{ walk: [oops");
    assert.equal(result.configured, false);
    assert.match(result.reason, /portfolio\.json is not valid JSON/);
  });

  test("an empty object is configured — it is a portfolio with nothing said yet", async () => {
    const result = await build({});
    assert.equal(result.configured, true);
    assert.equal(result.title, "Portfolio");
    assert.equal(result.walk.length, 3);
  });
});

// ---- the walk ---------------------------------------------------------------

describe("walk order", () => {
  // The defect that motivated the rebuild: the walk is spatial, and reusing
  // data.json's order (or `priority`) silently reorders the whole story.
  test("follows `walk`, not the order the rooms appear in data.json", async () => {
    const result = await build({ walk: ["hall", "bedroom", "living-room"] });
    assert.deepEqual(
      result.walk.map((/** @type {any} */ s) => s.id),
      ["hall", "bedroom", "living-room"],
    );
  });

  test("falls back to data.json order when `walk` is absent or empty", async () => {
    for (const config of [{}, { walk: [] }]) {
      const result = await build(config);
      assert.deepEqual(
        result.walk.map((/** @type {any} */ s) => s.id),
        ["living-room", "bedroom", "hall"],
      );
    }
  });

  test("drops a walk entry naming a room that does not exist", async () => {
    const result = await build({ walk: ["living-room", "conservatory", "hall"] });
    assert.deepEqual(
      result.walk.map((/** @type {any} */ s) => s.id),
      ["living-room", "hall"],
    );
  });

  // The bug this whole rebuild exists to prevent: a room in the walk with no
  // entry under `rooms` still gets a section, in the brief form.
  test("a room with no entry in `rooms` still appears, as brief", async () => {
    const result = await build({
      walk: ["living-room", "bedroom"],
      rooms: { "living-room": { final: "lr-002", palette: [{ name: "Oak", hex: "#c9a227" }] } },
    });
    assert.deepEqual(
      result.walk.map((/** @type {any} */ s) => s.id),
      ["living-room", "bedroom"],
    );
    const bedroom = result.walk[1];
    assert.equal(bedroom.treatment, "brief");
    assert.equal(bedroom.narrative, "");
    assert.deepEqual(bedroom.palette, []);
    assert.deepEqual(bedroom.pieces, []);
    assert.deepEqual(bedroom.shopping, []);
    assert.equal(bedroom.after, null);
  });
});

// ---- the treatment rule -----------------------------------------------------

describe("the full-vs-brief rule", () => {
  test("full needs BOTH a resolvable final and a non-empty palette", async () => {
    const palette = [{ name: "Oak", hex: "#c9a227" }];
    /** @type {[object, string][]} */
    const cases = [
      [{ final: "lr-001", palette }, "full"],
      [{ final: "lr-001", palette: [] }, "brief"],
      [{ palette }, "brief"],
      [{}, "brief"],
    ];
    for (const [spec, expected] of cases) {
      const result = await build({ walk: ["living-room"], rooms: { "living-room": spec } });
      assert.equal(result.walk[0].treatment, expected, `${JSON.stringify(spec)} should be ${expected}`);
      await rm(join(dir, PORTFOLIO_FILENAME), { force: true });
    }
  });

  // There is no third tier. The page has exactly two branches, so anything that
  // is not "full" must be exactly "brief".
  test("never produces a third treatment", async () => {
    const result = await build({
      rooms: {
        "living-room": { final: "lr-001", palette: [{ name: "Oak", hex: "#c9a227" }] },
        bedroom: { final: "bd-001" },
      },
    });
    for (const section of result.walk) {
      assert.ok(section.treatment === "full" || section.treatment === "brief", section.treatment);
    }
  });

  // A `final` pointing at nothing is a typo, not a full room. Downgrading is
  // what keeps the page from rendering an empty frame where the design goes.
  test("a `final` id that does not exist downgrades the room to brief", async () => {
    const result = await build({
      walk: ["living-room"],
      rooms: {
        "living-room": { final: "lr-999", palette: [{ name: "Oak", hex: "#c9a227" }], narrative: "n" },
      },
    });
    assert.equal(result.walk[0].treatment, "brief");
    assert.equal(result.walk[0].after, null);
    assert.equal(result.walk[0].finalTitle, null);
    assert.ok(result.gaps.some((/** @type {string} */ g) => /no final design chosen/.test(g)));
  });

  test("a swatch with an unusable hex does not count toward the palette", async () => {
    const result = await build({
      walk: ["living-room"],
      rooms: { "living-room": { final: "lr-001", palette: [{ name: "Oak", hex: "rgb(1,2,3)" }] } },
    });
    assert.deepEqual(result.walk[0].palette, []);
    assert.equal(result.walk[0].treatment, "brief");
  });

  test("carries the before photo, the final image and its title", async () => {
    const result = await build({
      walk: ["living-room"],
      rooms: { "living-room": { final: "lr-002", palette: [{ name: "Oak", hex: "#c9a227" }] } },
    });
    assert.equal(result.walk[0].before, "original/living.png");
    assert.equal(result.walk[0].after, "generated/lr-002.png");
    assert.equal(result.walk[0].finalTitle, "LR-002");
    assert.equal(result.walk[0].generationCount, 3);
  });

  test("a room with no reference photo reports before as null, not undefined", async () => {
    const result = await build({ walk: ["bedroom"], rooms: { bedroom: { final: "bd-001" } } });
    assert.equal(result.walk[0].before, null);
  });
});

// ---- the filmstrip ----------------------------------------------------------

describe("the filmstrip", () => {
  test("falls back to what was favourited in studio when none is configured", async () => {
    const reactions = {
      "lr-001": { verdict: "favorite" },
      "lr-003": { verdict: "pass" },
      "bd-002": { verdict: "favorite" },
    };
    const result = await build({}, { reactions });
    assert.deepEqual(
      result.filmstrip.map((/** @type {any} */ f) => f.id),
      ["lr-001", "bd-002"],
    );
  });

  test("a configured filmstrip wins over the favourites", async () => {
    const result = await build(
      { filmstrip: ["lr-003"] },
      { reactions: { "lr-001": { verdict: "favorite" } } },
    );
    assert.deepEqual(
      result.filmstrip.map((/** @type {any} */ f) => f.id),
      ["lr-003"],
    );
  });

  test("skips an id with no generation, and one whose generation has no image", async () => {
    const proj = project();
    proj.rooms[0].generations.push({ id: "lr-004", title: "Pending", image: undefined });
    const result = await build({ filmstrip: ["lr-001", "nope", "lr-004"] }, { proj });
    assert.deepEqual(
      result.filmstrip.map((/** @type {any} */ f) => f.id),
      ["lr-001"],
    );
  });

  // The specific defect: the old page paraphrased these into captions and got
  // one backwards, presenting a rejected option as a liked direction. A caption
  // is the client's words or it is nothing.
  test("keeps a quote verbatim, punctuation and all", async () => {
    const said = "Moody Dark Bedroom — No, skip moody dark. Too much for a bedroom!";
    const result = await build({ filmstrip: ["bd-001"] }, { reactions: { "bd-001": { note: said } } });
    assert.equal(result.filmstrip[0].quote, said);
  });

  test("prefers a review note over the recorded feedback — both are the client's words", async () => {
    const result = await build(
      { filmstrip: ["lr-002"] },
      { reactions: { "lr-002": { note: "Actually, the couch grew on me." } } },
    );
    assert.equal(result.filmstrip[0].quote, "Actually, the couch grew on me.");
  });

  test("uses the recorded feedback when there is no note", async () => {
    const result = await build({ filmstrip: ["lr-002"] });
    assert.equal(result.filmstrip[0].quote, "Love the rug. Couch too bulky.");
  });

  // An entry with nothing said about it gets an empty quote, and the page is
  // expected to render no caption at all rather than invent one.
  test("an entry with nothing said about it has an empty quote", async () => {
    const result = await build({ filmstrip: ["lr-001"] });
    assert.equal(result.filmstrip[0].quote, "");
    assert.equal(result.filmstrip[0].image, "generated/lr-001.png");
    assert.equal(result.filmstrip[0].title, "LR-001");
  });
});

// ---- media ------------------------------------------------------------------

describe("media", () => {
  /** @type {{video: any[], audio: any[]}} */
  const media = {
    video: [
      { file: "generated/video/lr-ambient.mp4", kind: "ambient", room: "living-room" },
      { file: "generated/video/lr-transform.mp4", kind: "transform", room: "living-room" },
    ],
    audio: [],
  };

  test("a declared-but-absent hero video resolves to null, so the page has nothing to fall back from", async () => {
    const result = await build({ hero: { video: "generated/video/never-rendered.mp4" } }, { media });
    assert.equal(result.hero.video, null);
  });

  test("a hero video that is on disk comes through", async () => {
    const result = await build({ hero: { video: "generated/video/lr-transform.mp4" } }, { media });
    assert.equal(result.hero.video, "generated/video/lr-transform.mp4");
  });

  test("a hero poster given as a generation id resolves to that image", async () => {
    const result = await build({ hero: { poster: "lr-002" } });
    assert.equal(result.hero.poster, "generated/lr-002.png");
  });

  test("a transform reads better than an ambient loop, so it is picked first", async () => {
    const result = await build({ walk: ["living-room"] }, { media });
    assert.equal(result.walk[0].video.file, "generated/video/lr-transform.mp4");
  });

  test("an explicitly chosen video wins, and an unavailable one is null not a substitute", async () => {
    const chosen = await build({ walk: ["living-room"], rooms: { "living-room": { video: "generated/video/lr-ambient.mp4" } } }, { media });
    assert.equal(chosen.walk[0].video.file, "generated/video/lr-ambient.mp4");

    await rm(join(dir, PORTFOLIO_FILENAME), { force: true });
    const absent = await build({ walk: ["living-room"], rooms: { "living-room": { video: "generated/video/gone.mp4" } } }, { media });
    assert.equal(absent.walk[0].video, null);
  });

  test("a room with no video of its own gets null", async () => {
    const result = await build({ walk: ["bedroom"] }, { media });
    assert.equal(result.walk[0].video, null);
  });
});

// ---- themes, pieces, shopping ----------------------------------------------

describe("themes and lists", () => {
  test("resolves a theme by key, and defaults its label and colour", async () => {
    const result = await build({
      walk: ["living-room", "bedroom"],
      themes: { forest: { label: "Forest", color: "#4a6b4f" }, terra: {} },
      rooms: { "living-room": { theme: "forest" }, bedroom: { theme: "terra" } },
    });
    assert.deepEqual(result.walk[0].theme, { key: "forest", label: "Forest", color: "#4a6b4f" });
    assert.deepEqual(result.walk[1].theme, { key: "terra", label: "terra", color: "#6b6157" });
  });

  test("an unknown or absent theme is null, not a broken lookup", async () => {
    const result = await build({
      walk: ["living-room", "bedroom"],
      themes: { forest: { label: "Forest" } },
      rooms: { "living-room": { theme: "nope" } },
    });
    assert.equal(result.walk[0].theme, null);
    assert.equal(result.walk[1].theme, null);
  });

  test("drops a piece with no name and a shopping line with no text", async () => {
    const result = await build({
      walk: ["living-room"],
      rooms: {
        "living-room": {
          pieces: [{ name: "Oak sideboard" }, { detail: "orphan" }, null],
          shopping: [{ text: "Rug, 8x10", ordered: true }, { ordered: true }, null],
        },
      },
    });
    assert.deepEqual(result.walk[0].pieces, [{ name: "Oak sideboard" }]);
    assert.deepEqual(result.walk[0].shopping, [{ text: "Rug, 8x10", ordered: true }]);
  });
});

// ---- totals and gaps --------------------------------------------------------

describe("totals and gaps", () => {
  test("counts every room and every generation in the project, not just the walk", async () => {
    const result = await build({ walk: ["living-room"] });
    assert.deepEqual(result.totals, { rooms: 3, generations: 5 });
    assert.equal(result.walk.length, 1);
  });

  test("passes designDecisions through untouched", async () => {
    const result = await build({});
    assert.deepEqual(result.designDecisions, { theme: "forest" });
  });

  test("names every room that is missing prose, a final, or a palette", async () => {
    const result = await build({
      walk: ["living-room", "bedroom"],
      rooms: {
        "living-room": { final: "lr-001", narrative: "Warm and low." },
        bedroom: { narrative: "Quiet." },
      },
    });
    const gaps = result.gaps.join("\n");
    assert.match(gaps, /Living Room: brief treatment — add a palette/);
    assert.match(gaps, /Bedroom: no final design chosen \(set rooms\.bedroom\.final\)/);
    assert.match(gaps, /no title/);
    // Both rooms have prose, so neither should be reported for it.
    assert.doesNotMatch(gaps, /no narrative written/);
  });

  test("a complete room contributes no gaps", async () => {
    const result = await build({
      title: "Fillmore",
      walk: ["living-room"],
      rooms: {
        "living-room": {
          final: "lr-001",
          narrative: "Warm and low.",
          palette: [{ name: "Oak", hex: "#c9a227" }],
        },
      },
    });
    assert.deepEqual(result.gaps, []);
  });
});

// ---- the scaffold -----------------------------------------------------------

describe("scaffoldPortfolio", () => {
  test("fills in the walk, every room id, and leaves the prose empty", () => {
    const scaffold = scaffoldPortfolio(project(), {});
    assert.deepEqual(scaffold.walk, ["living-room", "bedroom", "hall"]);
    assert.deepEqual(Object.keys(scaffold.rooms), ["living-room", "bedroom", "hall"]);
    // Empty, not lorem: a blank narrative shows up in `gaps`, placeholder text ships.
    assert.equal(scaffold.title, "");
    assert.equal(scaffold.rooms["living-room"].narrative, "");
    assert.deepEqual(scaffold.rooms["living-room"].palette, []);
    assert.equal(scaffold.sections.concept.body, "");
    assert.equal(scaffold.sections.journey.tagline, "");
  });

  test("what it produces is immediately loadable, and reports itself as unfinished", async () => {
    const proj = project();
    const scaffold = scaffoldPortfolio(proj, {});
    const result = await build(scaffold, { proj });
    assert.equal(result.configured, true);
    assert.deepEqual(
      result.walk.map((/** @type {any} */ s) => s.id),
      ["living-room", "bedroom", "hall"],
    );
    // Empty palettes everywhere means every room starts brief.
    assert.ok(result.walk.every((/** @type {any} */ s) => s.treatment === "brief"));
    assert.ok(result.gaps.length > 0);
  });

  test("guesses the final from the last favourite", () => {
    const scaffold = scaffoldPortfolio(project(), {
      "lr-001": { verdict: "favorite" },
      "lr-003": { verdict: "favorite" },
    });
    assert.equal(scaffold.rooms["living-room"].final, "lr-003");
    assert.deepEqual(scaffold.filmstrip, ["lr-001", "lr-003"]);
  });

  test("falls back to an id or title that says `final`", () => {
    const proj = project();
    proj.rooms[1].generations.push(gen("bd-003-final"));
    const scaffold = scaffoldPortfolio(proj, {});
    assert.equal(scaffold.rooms.bedroom.final, "bd-003-final");
  });

  // "WINNER" appears on more than one generation in a real project, so feedback
  // text is deliberately not a signal.
  test("never guesses from feedback text", () => {
    const proj = project();
    proj.rooms[1].generations[0].feedback = "WINNER — this is the one";
    const scaffold = scaffoldPortfolio(proj, {});
    assert.equal(scaffold.rooms.bedroom.final, "");
  });

  test("a room with no options gets an empty final rather than a wrong one", () => {
    const scaffold = scaffoldPortfolio(project(), {});
    assert.equal(scaffold.rooms.hall.final, "");
  });

  test("a pass is not a favourite", () => {
    const scaffold = scaffoldPortfolio(project(), { "lr-001": { verdict: "pass" } });
    assert.equal(scaffold.rooms["living-room"].final, "");
    assert.deepEqual(scaffold.filmstrip, []);
  });
});
