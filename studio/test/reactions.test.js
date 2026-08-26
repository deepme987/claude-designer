import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ReactionStore, REACTIONS_FILENAME, isVerdict } from "../lib/reactions.js";

/** @type {string} */
let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-reactions-"));
  ReactionStore._reset(); // stores are cached per path for the process
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = async () => JSON.parse(await readFile(join(dir, REACTIONS_FILENAME), "utf-8"));

describe("ReactionStore", () => {
  test("starts empty when no sidecar exists, and writes nothing until asked", async () => {
    const store = await ReactionStore.open(dir);
    assert.deepEqual(store.all(), {});
    await assert.rejects(readFile(join(dir, REACTIONS_FILENAME)), /ENOENT/);
  });

  test("records a verdict and persists it", async () => {
    const store = await ReactionStore.open(dir);
    const saved = await store.set("lr-003", { verdict: "favorite" });
    assert.equal(saved?.verdict, "favorite");
    assert.deepEqual((await read()).reactions["lr-003"].verdict, "favorite");
  });

  test("a verdict replaces the previous one rather than accumulating", async () => {
    const store = await ReactionStore.open(dir);
    await store.set("lr-003", { verdict: "favorite" });
    await store.set("lr-003", { verdict: "pass" });
    assert.equal(store.get("lr-003")?.verdict, "pass");
  });

  test("keeps a note when the verdict is cleared", async () => {
    const store = await ReactionStore.open(dir);
    await store.set("lr-003", { verdict: "favorite", note: "the rug works" });
    await store.set("lr-003", { verdict: null });
    assert.equal(store.get("lr-003")?.verdict, undefined);
    assert.equal(store.get("lr-003")?.note, "the rug works");
  });

  // An entry with neither a verdict nor a note records no decision, so keeping
  // it would make the file misrepresent what was actually reviewed.
  test("removes the entry once nothing is left on it", async () => {
    const store = await ReactionStore.open(dir);
    await store.set("lr-003", { verdict: "favorite" });
    await store.set("lr-003", { verdict: null });
    assert.equal(store.get("lr-003"), undefined);
    assert.deepEqual((await read()).reactions, {});
  });

  test("trims notes and drops whitespace-only ones", async () => {
    const store = await ReactionStore.open(dir);
    await store.set("lr-003", { verdict: "pass", note: "   too dark   " });
    assert.equal(store.get("lr-003")?.note, "too dark");
    await store.set("lr-003", { note: "   " });
    assert.equal(store.get("lr-003")?.note, undefined);
  });

  test("rejects a verdict that is not one of the two", async () => {
    const store = await ReactionStore.open(dir);
    await assert.rejects(() => store.set("lr-003", { verdict: /** @type {any} */ ("maybe") }), TypeError);
    await assert.rejects(() => store.set("", { verdict: "favorite" }), TypeError);
  });

  test("reloads what a previous session wrote", async () => {
    const first = await ReactionStore.open(dir);
    await first.set("lr-003", { verdict: "favorite", note: "keep" });
    const second = await ReactionStore.open(dir);
    assert.equal(second.get("lr-003")?.note, "keep");
  });

  test("drops malformed entries on load but keeps the good ones", async () => {
    await writeFile(
      join(dir, REACTIONS_FILENAME),
      JSON.stringify({
        version: 1,
        reactions: {
          good: { verdict: "favorite", updatedAt: "2026-01-01T00:00:00Z" },
          badVerdict: { verdict: "sideways", updatedAt: "x" },
          notAnObject: "nope",
          empty: { updatedAt: "x" },
        },
      }),
    );
    const store = await ReactionStore.open(dir);
    assert.deepEqual(Object.keys(store.all()), ["good"]);
  });

  // Silently resetting would throw away every reaction the user recorded.
  test("refuses to start on an unreadable sidecar instead of clobbering it", async () => {
    await writeFile(join(dir, REACTIONS_FILENAME), "{ this is not json");
    await assert.rejects(() => ReactionStore.open(dir), /could not be read/);
  });

  // Parsing successfully is not the same as being the right shape. Each of these
  // is valid JSON, and each used to fall through to an empty document that the
  // next write would commit over the top of.
  test("refuses valid JSON of the wrong shape rather than resetting it", async () => {
    for (const body of ["null", "[]", "42", '"hello"', '{"reactions": []}', '{"reactions": 5}']) {
      ReactionStore._reset();
      await writeFile(join(dir, REACTIONS_FILENAME), body);
      await assert.rejects(() => ReactionStore.open(dir), /could not be read/, `accepted ${body}`);
      // And the file is still exactly what it was.
      assert.equal(await readFile(join(dir, REACTIONS_FILENAME), "utf-8"), body);
    }
  });

  test("accepts a document with no reactions key at all", async () => {
    await writeFile(join(dir, REACTIONS_FILENAME), JSON.stringify({ version: 1 }));
    const store = await ReactionStore.open(dir);
    assert.deepEqual(store.all(), {});
  });

  test("rejects a non-string note rather than storing [object Object]", async () => {
    const store = await ReactionStore.open(dir);
    await assert.rejects(() => store.set("lr-001", { note: /** @type {any} */ ({}) }), TypeError);
    await assert.rejects(() => store.set("lr-001", { note: /** @type {any} */ (7) }), TypeError);
  });

  test("leaves no temp files behind", async () => {
    const store = await ReactionStore.open(dir);
    await store.set("a", { verdict: "favorite" });
    await store.set("b", { verdict: "pass" });
    const { readdir } = await import("node:fs/promises");
    assert.deepEqual(
      (await readdir(dir)).filter((f) => f.includes(".tmp")),
      [],
    );
  });

  // This is the shape the SERVER uses: a store obtained per request, writing
  // concurrently. The previous version of this test shared one instance and so
  // proved the opposite of what production does — it passed 25/25 while the real
  // code path kept 1 of 10.
  test("concurrent writes through separate open() calls all land", async () => {
    await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const store = await ReactionStore.open(dir);
        return store.set(`g-${i}`, { verdict: i % 2 ? "pass" : "favorite" });
      }),
    );
    assert.equal(Object.keys((await read()).reactions).length, 10);
  });

  // The exact interaction that loses data: blurring a note field fires a note
  // write, and the click that blurred it fires a verdict write in the same tick.
  test("a note and a verdict written in the same tick both survive", async () => {
    const [a, b] = await Promise.all([ReactionStore.open(dir), ReactionStore.open(dir)]);
    await Promise.all([a.set("lr-001", { note: "too dark" }), b.set("lr-001", { verdict: "favorite" })]);

    const saved = (await read()).reactions["lr-001"];
    assert.equal(saved.note, "too dark");
    assert.equal(saved.verdict, "favorite");
  });

  test("picks up a change another writer made between operations", async () => {
    const store = await ReactionStore.open(dir);
    await store.set("lr-001", { verdict: "favorite" });

    // Simulate an edit from outside this store instance.
    await writeFile(
      join(dir, REACTIONS_FILENAME),
      JSON.stringify({
        version: 1,
        reactions: { "lr-001": { verdict: "favorite", updatedAt: "x" }, "lr-002": { verdict: "pass", updatedAt: "x" } },
      }),
    );

    await store.set("lr-003", { verdict: "favorite" });
    assert.deepEqual(Object.keys((await read()).reactions).sort(), ["lr-001", "lr-002", "lr-003"]);
  });

  // The CLI's store chains with `.then(fn)` and no catch, so one transient
  // failure makes every later save a no-op for the life of the process. A
  // long-running server must not inherit that.
  test("a failed write does not disable later writes", async () => {
    const store = await ReactionStore.open(dir);
    await store.set("before", { verdict: "favorite" });

    await chmod(dir, 0o500); // read+execute only: temp file creation fails
    await assert.rejects(() => store.set("during", { verdict: "pass" }));
    await chmod(dir, 0o700);

    await store.set("after", { verdict: "favorite" });
    const onDisk = await read();
    assert.ok(onDisk.reactions.after, "a write after a failure must still land");
    assert.ok(onDisk.reactions.before);
  });

  test("stamps updatedAt from the injected clock", async () => {
    const store = await ReactionStore.open(dir, { now: () => "2026-05-05T05:05:05.000Z" });
    await store.set("lr-001", { verdict: "favorite" });
    assert.equal(store.get("lr-001")?.updatedAt, "2026-05-05T05:05:05.000Z");
  });
});

describe("isVerdict", () => {
  test("accepts only the two real verdicts", () => {
    assert.equal(isVerdict("favorite"), true);
    assert.equal(isVerdict("pass"), true);
    for (const bad of ["", "FAVORITE", "maybe", null, 1, {}]) assert.equal(isVerdict(bad), false);
  });
});
