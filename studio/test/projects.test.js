import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ProjectStore, allocateOptionIds, nextRound, slugId, NotFound, BadRequest } from "../lib/projects.js";

/** @type {string} */ let root;
/** @type {ProjectStore} */ let store;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cd-projects-"));
  store = await ProjectStore.open(root);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ProjectStore", () => {
  test("creates a project with its directories and reads it back", async () => {
    const created = await store.create("The Fillmore");
    assert.match(created.id, /^the-fillmore-[0-9a-f]{8}$/);
    assert.equal(created.name, "The Fillmore");

    const read = await store.read(created.id);
    assert.deepEqual(read.rooms, []);
    assert.deepEqual(read.options, []);
    assert.deepEqual(read.reactions, {});
  });

  // Two projects with the same name must not share a directory.
  test("gives same-named projects distinct ids", async () => {
    const a = await store.create("Apartment");
    const b = await store.create("Apartment");
    assert.notEqual(a.id, b.id);
    assert.equal((await store.list()).length, 2);
  });

  test("falls back to a usable id when the name has nothing to slug", async () => {
    for (const name of ["", "   ", "!!!", "日本語"]) {
      const created = await store.create(name);
      assert.match(created.id, /^project-[0-9a-f]{8}$/, name);
    }
  });

  test("lists newest first", async () => {
    const a = await store.create("First");
    await new Promise((r) => setTimeout(r, 5));
    const b = await store.create("Second");
    assert.deepEqual(
      (await store.list()).map((p) => p.id),
      [b.id, a.id],
    );
  });

  test("reports a missing project rather than throwing ENOENT", async () => {
    await assert.rejects(() => store.read("nope-12345678"), NotFound);
  });

  // A single unparseable project must not take the whole list down with it.
  test("skips a corrupt project when listing", async () => {
    const good = await store.create("Good");
    const bad = await store.create("Bad");
    await writeFile(store.file(bad.id), "{ not json");
    assert.deepEqual(
      (await store.list()).map((p) => p.id),
      [good.id],
    );
  });

  test("refuses an id that is not ours", async () => {
    for (const id of ["../escape", "a/b", "", "A-Capital", "x".repeat(80)]) {
      assert.throws(() => store.dir(id), BadRequest, id);
    }
  });

  test("contains pathIn to the project directory", () => {
    const id = "safe-12345678";
    assert.ok(store.pathIn(id, "original/photo.jpg").endsWith("/original/photo.jpg"));
    for (const bad of ["../../etc/passwd", "original/../../out"]) {
      assert.throws(() => store.pathIn(id, bad), BadRequest, bad);
    }
  });
});

describe("ProjectStore.update", () => {
  test("serializes concurrent updates so none is lost", async () => {
    const { id } = await store.create("Concurrent");
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.update(id, (project) => {
          project.rooms.push(/** @type {any} */ ({ id: `r${i}`, name: `Room ${i}` }));
        }),
      ),
    );
    assert.equal((await store.read(id)).rooms.length, 20);
  });

  test("advances updatedAt and leaves no temp files", async () => {
    const created = await store.create("Stamped");
    await new Promise((r) => setTimeout(r, 5));
    const { project } = await store.update(created.id, (p) => {
      p.name = "Renamed";
    });
    assert.equal(project.name, "Renamed");
    assert.ok(project.updatedAt > created.updatedAt);

    const { readdir } = await import("node:fs/promises");
    assert.deepEqual(
      (await readdir(store.dir(created.id))).filter((f) => f.includes(".tmp")),
      [],
    );
  });

  // The CLI's store chained without a catch, so one failure disabled every
  // later write for the process lifetime. This must not inherit that.
  test("a failed update does not disable later ones", async () => {
    const { id } = await store.create("Resilient");
    await assert.rejects(() =>
      store.update(id, () => {
        throw new Error("boom");
      }),
    );
    await store.update(id, (p) => {
      p.name = "Still writable";
    });
    assert.equal((await store.read(id)).name, "Still writable");
  });
});

describe("option ids", () => {
  /** @param {string[]} ids */
  const projectWith = (ids) =>
    /** @type {any} */ ({ options: ids.map((id) => ({ id, roomId: "living-room", round: 1 })) });

  test("continues a room's existing series", () => {
    const project = projectWith(["li-001", "li-002"]);
    const room = /** @type {any} */ ({ id: "living-room" });
    assert.deepEqual(allocateOptionIds(project, room, 2), ["li-003", "li-004"]);
  });

  test("starts at 001 for a room with nothing yet", () => {
    assert.deepEqual(allocateOptionIds(projectWith([]), /** @type {any} */ ({ id: "bedroom" }), 1), ["be-001"]);
  });

  // Never reuse a number, even after the highest option is deleted — an id in a
  // URL has to keep meaning the same design.
  test("never reuses a number below the high-water mark", () => {
    const project = projectWith(["li-001", "li-005"]);
    assert.deepEqual(allocateOptionIds(project, /** @type {any} */ ({ id: "living-room" }), 1), ["li-006"]);
  });

  test("rounds increment per room, independently", () => {
    const project = /** @type {any} */ ({
      options: [
        { roomId: "a", round: 1 },
        { roomId: "a", round: 2 },
        { roomId: "b", round: 1 },
      ],
    });
    assert.equal(nextRound(project, "a"), 3);
    assert.equal(nextRound(project, "b"), 2);
    assert.equal(nextRound(project, "c"), 1);
  });
});

describe("slugId", () => {
  test("is readable, lowercase and filesystem-safe", () => {
    assert.match(slugId("The Fillmore Apartment!"), /^the-fillmore-apartment-[0-9a-f]{8}$/);
    assert.match(slugId("a/b/../c"), /^a-b-c-[0-9a-f]{8}$/);
  });

  test("bounds the readable part so a long name cannot make an unusable path", () => {
    const id = slugId("x".repeat(200));
    assert.ok(id.length <= 49, `id was ${id.length} chars`);
  });
});
