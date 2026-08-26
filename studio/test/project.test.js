import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  ProjectError,
  generationInFlight,
  loadProjectData,
  resolveInProject,
  scanMedia,
} from "../lib/project.js";

/** @type {string} */
let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-project-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** @param {unknown} doc */
async function writeData(doc) {
  const p = join(dir, "data.json");
  await writeFile(p, typeof doc === "string" ? doc : JSON.stringify(doc, null, 2));
  return p;
}

describe("loadProjectData", () => {
  test("reads rooms and generations", async () => {
    const p = await writeData({
      lastUpdated: "2026-04-09T18:45:00",
      rooms: [{ id: "living-room", name: "Living Room", generations: [{ id: "lr-001", title: "A" }] }],
    });
    const project = await loadProjectData(p);
    assert.equal(project.rooms.length, 1);
    assert.equal(project.rooms[0].generations[0].id, "lr-001");
    assert.equal(project.lastUpdated, "2026-04-09T18:45:00");
  });

  // These keys are in neither the CLI's typedefs nor its docs, and are most of
  // the descriptive content in the file. They survive only by round-tripping.
  test("preserves designDecisions and per-room prose that no schema documents", async () => {
    const p = await writeData({
      rooms: [
        {
          id: "living-room",
          generations: [],
          notes: "south-facing",
          currentState: { summary: "bare", fixed: ["fireplace"] },
          openQuestions: ["keep the desk?"],
        },
      ],
      designDecisions: { theme: "forest", couch: "cream 3-seater" },
    });
    const project = await loadProjectData(p);
    assert.equal(project.designDecisions?.theme, "forest");
    assert.equal(project.rooms[0].notes, "south-facing");
    assert.deepEqual(project.rooms[0].currentState?.fixed, ["fireplace"]);
    assert.deepEqual(project.rooms[0].openQuestions, ["keep the desk?"]);
    // The untouched document is what any writer would have to serialize back.
    assert.deepEqual(project.raw, JSON.parse(JSON.stringify(project.raw)));
  });

  test("defaults a room's display name to its id", async () => {
    const p = await writeData({ rooms: [{ id: "sink", generations: [] }] });
    assert.equal((await loadProjectData(p)).rooms[0].name, "sink");
  });

  test("tolerates an empty project", async () => {
    const p = await writeData({ rooms: [] });
    const project = await loadProjectData(p);
    assert.deepEqual(project.rooms, []);
    assert.equal(project.designDecisions, null);
  });

  test("survives rooms with no generations array and skips id-less entries", async () => {
    const p = await writeData({ rooms: [{ id: "a" }, { name: "no id" }, { id: "b", generations: [{}] }] });
    const project = await loadProjectData(p);
    assert.deepEqual(
      project.rooms.map((r) => r.id),
      ["a", "b"],
    );
    assert.deepEqual(project.rooms[0].generations, []);
    assert.deepEqual(project.rooms[1].generations, []); // the {} has no id
  });

  test("explains a missing file rather than throwing ENOENT", async () => {
    await assert.rejects(() => loadProjectData(join(dir, "nope.json")), (err) => {
      assert.ok(err instanceof ProjectError);
      assert.match(err.message, /No data.json/);
      assert.ok(err.hint);
      return true;
    });
  });

  test("explains malformed JSON, so a mid-edit file is recoverable", async () => {
    const p = await writeData("{ rooms: [");
    await assert.rejects(() => loadProjectData(p), /not valid JSON/);
  });

  test("rejects a document that is not an object", async () => {
    const p = await writeData([1, 2, 3]);
    await assert.rejects(() => loadProjectData(p), /must contain a JSON object/);
  });
});

describe("scanMedia", () => {
  /** @param {string[]} files */
  async function seed(files) {
    for (const f of files) {
      await mkdir(join(dir, f.split("/").slice(0, -1).join("/")), { recursive: true });
      await writeFile(join(dir, f), "x");
    }
  }

  test("finds media on disk even when data.json declares none", async () => {
    await seed(["generated/video/lr-transform.mp4", "generated/audio/forest.mp3"]);
    const media = await scanMedia(dir, {});
    assert.equal(media.video.length, 1);
    assert.equal(media.audio.length, 1);
    assert.deepEqual(media.unregistered.sort(), [
      "generated/audio/forest.mp3",
      "generated/video/lr-transform.mp4",
    ]);
  });

  test("uses the manifest's meaning for a file that is declared", async () => {
    await seed(["generated/video/lr-transform.mp4"]);
    const media = await scanMedia(dir, {
      media: {
        video: [
          { name: "lr-transform", kind: "transform", room: "living-room", file: "generated/video/lr-transform.mp4" },
        ],
      },
    });
    assert.equal(media.video[0].kind, "transform");
    assert.equal(media.video[0].room, "living-room");
    assert.deepEqual(media.unregistered, []);
  });

  // The whole point: the old page hardcoded paths and papered over missing files
  // with poster images and error listeners, then shipped with an empty video
  // directory and silently rendered stills.
  test("omits a declared file that is not on disk, so nothing needs a fallback", async () => {
    const media = await scanMedia(dir, {
      media: { video: [{ name: "ghost", kind: "transform", file: "generated/video/ghost.mp4" }] },
    });
    assert.deepEqual(media.video, []);
  });

  test("returns empty when the media directories do not exist", async () => {
    const media = await scanMedia(dir, {});
    assert.deepEqual(media.video, []);
    assert.deepEqual(media.audio, []);
  });

  test("ignores dotfiles and unrelated extensions", async () => {
    await seed(["generated/video/.DS_Store", "generated/video/notes.txt", "generated/video/real.mp4"]);
    const media = await scanMedia(dir, {});
    assert.deepEqual(
      media.video.map((v) => v.file),
      ["generated/video/real.mp4"],
    );
  });
});

describe("resolveInProject", () => {
  test("resolves a path inside the project", () => {
    assert.equal(resolveInProject(dir, "generated/lr-001.png"), resolve(dir, "generated/lr-001.png"));
  });

  // This is the containment boundary for a server that serves files from paths
  // written into a JSON document by an LLM.
  test("refuses to escape the project", () => {
    for (const bad of ["../secrets", "../../etc/passwd", "/etc/passwd", "generated/../../out", "a\0b", ""]) {
      assert.equal(resolveInProject(dir, bad), null, `expected ${JSON.stringify(bad)} to be refused`);
    }
  });

  // This function is lexical only. Saying so in the test is the point: the name
  // used to promise symlink containment it never implemented, which is exactly
  // how the next caller trusts it for something it cannot do.
  test("does NOT resolve symlinks — containment through a link is the caller's job", async () => {
    const outside = await mkdtemp(join(tmpdir(), "studio-outside-"));
    await writeFile(join(outside, "secret.txt"), "s");
    await symlink(outside, join(dir, "link"));

    // Lexically contained, so it passes here...
    assert.notEqual(resolveInProject(dir, "link/secret.txt"), null);
    // ...and `..` through the link is still refused, because that is lexical.
    assert.equal(resolveInProject(dir, "link/../../etc/passwd"), null);

    await rm(outside, { recursive: true, force: true });
  });
});

describe("generationInFlight", () => {
  test("counts generations the CLI has claimed but not finished", () => {
    const rooms = /** @type {any} */ ([
      { id: "a", generations: [{ id: "1", status: "completed" }, { id: "2", status: "generating" }] },
      { id: "b", generations: [{ id: "3", status: "generating" }] },
    ]);
    assert.deepEqual(generationInFlight(rooms), { active: true, count: 2 });
  });

  test("is inactive on a settled project", () => {
    const rooms = /** @type {any} */ ([{ id: "a", generations: [{ id: "1", status: "completed" }] }]);
    assert.deepEqual(generationInFlight(rooms), { active: false, count: 0 });
  });
});
