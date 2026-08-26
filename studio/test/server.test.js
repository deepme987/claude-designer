import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";

import { createStudioServer, isLocalHost, parseRange } from "../lib/server.js";

/** @type {string} */ let dir;
/** @type {import("node:http").Server} */ let server;
/** @type {string} */ let base;

/** @param {string} path @param {RequestInit} [init] */
/** @param {string} path @param {RequestInit} [init] */
const call = (path, init) => fetch(new URL(path, base).toString(), init);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-server-"));
  await writeFile(
    join(dir, "data.json"),
    JSON.stringify({
      lastUpdated: "2026-04-09T18:45:00",
      rooms: [
        {
          id: "living-room",
          name: "Living Room",
          notes: "south-facing",
          generations: [
            { id: "lr-001", title: "Japandi", status: "completed", image: "generated/lr-001.png" },
            { id: "lr-002", title: "Coastal", status: "generating" },
          ],
        },
      ],
      designDecisions: { theme: "forest" },
    }),
  );
  await mkdir(join(dir, "generated"), { recursive: true });
  await writeFile(join(dir, "generated/lr-001.png"), "PNGDATA-0123456789");

  server = createStudioServer({ projectDir: dir, dataPath: join(dir, "data.json") });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  base = `http://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
});

describe("GET /api/project", () => {
  test("returns rooms, prose, media and in-flight state", async () => {
    const body = await (await call("/api/project")).json();
    assert.equal(body.ok, true);
    assert.equal(body.rooms[0].name, "Living Room");
    assert.equal(body.rooms[0].notes, "south-facing");
    assert.equal(body.designDecisions.theme, "forest");
    assert.deepEqual(body.inFlight, { active: true, count: 1 });
  });

  test("answers 304 when nothing changed, so polling is cheap", async () => {
    const first = await call("/api/project");
    const etag = first.headers.get("etag");
    assert.ok(etag);
    const second = await call("/api/project", { headers: { "If-None-Match": etag } });
    assert.equal(second.status, 304);
  });

  test("a new etag appears once the data changes", async () => {
    const etag = (await call("/api/project")).headers.get("etag");
    await writeFile(join(dir, "data.json"), JSON.stringify({ rooms: [] }));
    const after = await call("/api/project", { headers: { "If-None-Match": /** @type {string} */ (etag) } });
    assert.equal(after.status, 200);
  });

  // A hand-edit mid-session must not blank the page the user is reading.
  test("keeps the last good document on screen when data.json goes malformed", async () => {
    await call("/api/project"); // prime
    await writeFile(join(dir, "data.json"), "{ broken");
    const body = await (await call("/api/project")).json();
    assert.equal(body.ok, false);
    assert.match(body.error, /not valid JSON/);
    assert.equal(body.rooms[0].name, "Living Room", "stale data should still be served");
  });

  test("reports a missing project rather than crashing", async () => {
    await rm(join(dir, "data.json"));
    const body = await (await call("/api/project")).json();
    assert.equal(body.ok, false);
    assert.deepEqual(body.rooms, []);
    assert.ok(body.hint);
  });
});

describe("PUT /api/reactions/:id", () => {
  test("records a verdict and reflects it in the next read", async () => {
    const put = await call("/api/reactions/lr-001", {
      method: "PUT",
      body: JSON.stringify({ verdict: "favorite", note: "the rug" }),
    });
    assert.equal(put.status, 200);
    const body = await (await call("/api/project")).json();
    assert.equal(body.reactions["lr-001"].verdict, "favorite");
    assert.equal(body.reactions["lr-001"].note, "the rug");
  });

  test("clearing a verdict removes the entry when nothing else is on it", async () => {
    await call("/api/reactions/lr-001", { method: "PUT", body: JSON.stringify({ verdict: "pass" }) });
    await call("/api/reactions/lr-001", { method: "PUT", body: JSON.stringify({ verdict: null }) });
    const body = await (await call("/api/project")).json();
    assert.deepEqual(body.reactions, {});
  });

  test("rejects a bad verdict, bad JSON and a missing id", async () => {
    assert.equal(
      (await call("/api/reactions/lr-001", { method: "PUT", body: JSON.stringify({ verdict: "maybe" }) })).status,
      400,
    );
    assert.equal((await call("/api/reactions/lr-001", { method: "PUT", body: "not json" })).status, 400);
    assert.equal((await call("/api/reactions/", { method: "PUT", body: "{}" })).status, 400);
  });

  test("does not write data.json", async () => {
    const before = await (await call("/api/project")).json();
    await call("/api/reactions/lr-001", { method: "PUT", body: JSON.stringify({ verdict: "favorite" }) });
    const raw = JSON.parse(await (await import("node:fs/promises")).readFile(join(dir, "data.json"), "utf-8"));
    assert.equal(raw.rooms[0].generations[0].feedback, undefined);
    assert.equal(raw.designDecisions.theme, "forest");
    assert.equal(before.lastUpdated, raw.lastUpdated, "lastUpdated must be untouched");
  });
});

describe("GET /files/*", () => {
  test("serves a project asset", async () => {
    const res = await call("/files/generated/lr-001.png");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(await res.text(), "PNGDATA-0123456789");
  });

  test("supports Range so video can seek", async () => {
    const res = await call("/files/generated/lr-001.png", { headers: { Range: "bytes=0-6" } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes 0-6/18");
    assert.equal(await res.text(), "PNGDATA");
  });

  // Paths here originate in a JSON file written by an LLM.
  test("refuses to escape the project directory", async () => {
    await writeFile(join(dir, "..", "studio-escape-probe.txt"), "secret").catch(() => {});
    for (const path of [
      "/files/../studio-escape-probe.txt",
      "/files/..%2F..%2Fetc%2Fpasswd",
      "/files/generated/../../etc/passwd",
      "/files//etc/passwd",
    ]) {
      const res = await call(path);
      assert.equal(res.status, 404, `${path} should be refused`);
    }
    await rm(join(dir, "..", "studio-escape-probe.txt"), { force: true });
  });

  test("refuses a symlink that points outside the project", async () => {
    const outside = await mkdtemp(join(tmpdir(), "studio-outside-"));
    await writeFile(join(outside, "secret.txt"), "SECRET");
    await symlink(join(outside, "secret.txt"), join(dir, "leak.txt"));
    assert.equal((await call("/files/leak.txt")).status, 404);
    await rm(outside, { recursive: true, force: true });
  });

  test("404s a file that does not exist", async () => {
    assert.equal((await call("/files/generated/nope.png")).status, 404);
  });
});

describe("app shell + vendor", () => {
  test("serves the vendored preact and htm modules", async () => {
    for (const path of ["/vendor/preact.js", "/vendor/hooks.js", "/vendor/htm.js"]) {
      const res = await call(path);
      assert.equal(res.status, 200, path);
      assert.match(/** @type {string} */ (res.headers.get("content-type")), /javascript/);
    }
  });

  test("rejects unknown methods and unknown paths", async () => {
    assert.equal((await call("/api/project", { method: "DELETE" })).status, 405);
    assert.equal((await call("/nope")).status, 404);
  });
});

describe("parseRange", () => {
  test("parses the forms a browser actually sends", () => {
    assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
    assert.deepEqual(parseRange("bytes=100-", 1000), { start: 100, end: 999 });
    assert.deepEqual(parseRange("bytes=-100", 1000), { start: 900, end: 999 });
    assert.deepEqual(parseRange("bytes=0-99999", 1000), { start: 0, end: 999 }, "clamps past EOF");
    assert.deepEqual(parseRange("bytes=-99999", 1000), { start: 0, end: 999 }, "suffix larger than file");
  });

  test("ignores what it cannot parse and refuses what it cannot satisfy", () => {
    assert.equal(parseRange(undefined, 1000), null);
    assert.equal(parseRange("items=0-9", 1000), null);
    assert.equal(parseRange("bytes=-", 1000), null);
    assert.equal(parseRange("bytes=1000-", 1000), "unsatisfiable");
    assert.equal(parseRange("bytes=500-100", 1000), "unsatisfiable");
  });
});

describe("isLocalHost", () => {
  test("accepts the names a real local client dials", () => {
    for (const host of ["localhost", "localhost:4321", "127.0.0.1", "127.0.0.1:4321", "[::1]:4321"]) {
      assert.equal(isLocalHost(host), true, host);
    }
  });

  // Binding to 127.0.0.1 does not stop DNS rebinding: a page can point a
  // hostname it controls at the loopback address and then read this API as
  // same-origin. The browser sends the name it dialled, which is the tell.
  test("refuses a rebound hostname and a missing Host", () => {
    for (const host of ["evil.example", "evil.example:4321", "attacker.localtest.me", "0.0.0.0", "", undefined]) {
      assert.equal(isLocalHost(host), false, String(host));
    }
  });

  // "localhost.evil.example" must not pass on a prefix match.
  test("matches the whole hostname, not a prefix", () => {
    assert.equal(isLocalHost("localhost.evil.example"), false);
    assert.equal(isLocalHost("127.0.0.1.evil.example"), false);
  });
});

describe("the Host gate on real requests", () => {
  /**
   * Raw http.request, not fetch: `Host` is a forbidden header name, so undici
   * silently drops it and the request goes out with the real host — which would
   * make this test pass against a server with no gate at all.
   *
   * @param {string} path @param {string} host
   */
  function requestWithHost(path, host) {
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    return new Promise((resolvePromise, rejectPromise) => {
      const req = httpRequest(
        { hostname: "127.0.0.1", port, path, method: "GET", headers: { Host: host } },
        (res) => {
          res.resume();
          resolvePromise(res.statusCode);
        },
      );
      req.on("error", rejectPromise);
      req.end();
    });
  }

  test("serves a request that looks local", async () => {
    assert.equal(await requestWithHost("/api/project", "127.0.0.1"), 200);
    assert.equal(await requestWithHost("/api/project", "localhost:1234"), 200);
  });

  test("refuses a rebound hostname on every route", async () => {
    assert.equal(await requestWithHost("/api/project", "evil.example"), 403);
    assert.equal(await requestWithHost("/files/generated/lr-001.png", "evil.example"), 403);
    assert.equal(await requestWithHost("/", "evil.example"), 403);
  });
});
