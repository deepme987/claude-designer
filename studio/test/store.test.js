import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Store } from "../../src/store.js";

/** @type {string} */
let dir;
/** @type {string} */
let dataPath;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "designer-store-"));
  dataPath = join(dir, "data.json");
  await writeFile(
    dataPath,
    JSON.stringify(
      {
        lastUpdated: "2026-04-09T18:45:00.000Z",
        rooms: [{ id: "living-room", name: "Living Room", reference: "original/lr.JPG", generations: [] }],
      },
      null,
      2,
    ),
  );
});
afterEach(async () => {
  await chmod(dir, 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const read = async () => JSON.parse(await readFile(dataPath, "utf-8"));
/** Temp files the atomic write is supposed to leave behind: none, ever. */
const litter = async () => (await readdir(dir)).filter((name) => name.endsWith(".tmp"));

/** @param {Store} store @param {string} id */
function add(store, id) {
  return store.addGeneration(store.room("living-room"), { id, title: id, prompt: "a prompt" });
}

describe("Store.save", () => {
  test("replaces the file atomically and leaves no temp behind", async () => {
    const store = await Store.open(dataPath);
    add(store, "lr-001");
    await store.save();

    const onDisk = await read();
    assert.equal(onDisk.rooms[0].generations[0].id, "lr-001");
    assert.notEqual(onDisk.lastUpdated, "2026-04-09T18:45:00.000Z", "every write stamps the time");
    assert.deepEqual(await litter(), []);
  });

  test("reports a failed write to the caller that asked for it", async () => {
    const store = await Store.open(dataPath);
    await chmod(dir, 0o500); // read+execute only: the temp file cannot be created
    await assert.rejects(store.save(), /EACCES|EPERM|EROFS/);
    await chmod(dir, 0o700);
  });

  // The regression this file exists for. `writeChain = writeChain.then(fn)` with
  // no recovery left a rejected promise in place, so every later save() did
  // `rejected.then(fn)` — fn never ran again and each caller got the original
  // stale error. One transient ENOSPC made the process read-only for good.
  test("a failed write does not disable the writes after it", async () => {
    const store = await Store.open(dataPath);
    add(store, "lr-001");
    await store.save();

    await chmod(dir, 0o500);
    const failure = await store.save().then(
      () => null,
      (err) => err,
    );
    assert.ok(failure, "the write during the outage must fail");
    await chmod(dir, 0o700);

    add(store, "lr-002");
    await store.save(); // must resolve, not re-report the outage

    const onDisk = await read();
    assert.deepEqual(
      onDisk.rooms[0].generations.map((/** @type {{id: string}} */ g) => g.id),
      ["lr-001", "lr-002"],
      "the write after the outage must actually land on disk",
    );

    add(store, "lr-003");
    await store.save();
    assert.equal((await read()).rooms[0].generations.length, 3, "and stay working");
  });

  test("cleans up its temp file when the rename fails", async () => {
    const store = await Store.open(dataPath);
    // A directory where data.json belongs: the temp file is written and fsynced
    // fine, and only the rename fails — the one path that can leave litter.
    await rm(dataPath);
    await mkdir(dataPath);
    await writeFile(join(dataPath, "blocker"), "x");

    await assert.rejects(store.save(), /EISDIR|ENOTDIR|EPERM|ENOTEMPTY/);
    assert.deepEqual(await litter(), [], "a failed rename must not leave data.json.<uuid>.tmp");

    await rm(dataPath, { recursive: true });
    await store.save();
    assert.ok((await read()).rooms, "and the store still writes afterwards");
  });

  test("serializes concurrent callers into one complete document", async () => {
    const store = await Store.open(dataPath);
    const saves = [];
    for (const id of ["lr-001", "lr-002", "lr-003"]) {
      add(store, id);
      saves.push(store.save());
    }
    await Promise.all(saves);

    const onDisk = await read();
    assert.equal(onDisk.rooms[0].generations.length, 3);
    assert.deepEqual(await litter(), []);
  });
});

describe("Store.addMedia", () => {
  // The collision `backfill-media` has to work around: within a bucket the name
  // is the key, so registering a second file under a taken name deletes the
  // first file's entry with nothing to show for it.
  test("replaces by name within a bucket", async () => {
    const store = await Store.open(dataPath);
    store.addMedia({ name: "br", kind: "ambient", file: "generated/video/br.mp4", prompt: "one", timestamp: "t" });
    store.addMedia({ name: "br", kind: "ambient", file: "generated/video/br.mov", prompt: "two", timestamp: "t" });

    assert.equal(store.data.media?.video.length, 1);
    assert.equal(store.data.media?.video[0].file, "generated/video/br.mov");
  });

  test("treats video and audio as separate namespaces", async () => {
    const store = await Store.open(dataPath);
    store.addMedia({ name: "forest", kind: "ambient", file: "generated/video/forest.mp4", prompt: "", timestamp: "t" });
    store.addMedia({ name: "forest", kind: "audio", file: "generated/audio/forest.mp3", prompt: "", timestamp: "t" });

    assert.equal(store.data.media?.video.length, 1);
    assert.equal(store.data.media?.audio.length, 1);
  });
});
