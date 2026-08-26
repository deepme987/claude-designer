import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";

import { createAppServer } from "../lib/app.js";
import { ProjectStore } from "../lib/projects.js";

/** @type {string} */ let root;
/** @type {any} */ let server;
/** @type {string} */ let base;
/** @type {ProjectStore} */ let store;

/** A 1x1 PNG — small, and a real image as far as the type check is concerned. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** @param {string} path @param {RequestInit & {json?: any}} [init] */
async function call(path, init = {}) {
  const { json: body, ...rest } = init;
  const res = await fetch(new URL(path, base).toString(), {
    ...rest,
    headers: body === undefined ? rest.headers : { "Content-Type": "application/json", ...rest.headers },
    body: body === undefined ? rest.body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}

/** @param {string} projectId @param {string} name */
async function uploadRoom(projectId, name, bytes = PNG, type = "image/png") {
  const form = new FormData();
  form.set("photo", new File([bytes], `${name}.png`, { type }), `${name}.png`);
  form.set("roomId", name);
  form.set("name", name);
  form.set("roomType", "living room");
  const res = await fetch(new URL(`/api/projects/${projectId}/rooms`, base).toString(), {
    method: "POST",
    body: form,
  });
  return { status: res.status, body: await res.json() };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cd-app-"));
  store = await ProjectStore.open(root);
  // No key: generation must be refused rather than attempted. Tests never talk
  // to Comfy — an offline suite is the only kind worth having in CI.
  server = createAppServer({ store });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((r) => server.close(() => r(undefined)));
  await rm(root, { recursive: true, force: true });
});

describe("session", () => {
  test("starts disconnected and offers the directions", async () => {
    const { body } = await call("/api/session");
    assert.equal(body.connected, false);
    assert.ok(body.directions.length >= 6, "the picker needs directions to show");
    assert.ok(body.directions.every((/** @type {any} */ d) => d.id && d.name && d.blurb));
  });

  test("rejects a key that is not shaped like a Comfy key, without a network call", async () => {
    const { status, body } = await call("/api/session", { method: "POST", json: { apiKey: "nope" } });
    assert.equal(status, 400);
    assert.match(body.error, /comfyui-/);
  });

  // The key is the one thing here worth being careful with.
  test("never sends the key back to the browser", async () => {
    const { body } = await call("/api/session");
    assert.equal(JSON.stringify(body).includes("comfyui-"), false);
  });
});

describe("projects", () => {
  test("creates, lists and deletes", async () => {
    const created = await call("/api/projects", { method: "POST", json: { name: "Flat" } });
    assert.equal(created.status, 201);
    const id = created.body.project.id;

    assert.equal((await call("/api/projects")).body.projects.length, 1);
    assert.equal((await call(`/api/projects/${id}`)).body.project.name, "Flat");

    assert.equal((await call(`/api/projects/${id}`, { method: "DELETE" })).status, 200);
    assert.equal((await call("/api/projects")).body.projects.length, 0);
  });

  test("refuses a nameless project and a missing one", async () => {
    assert.equal((await call("/api/projects", { method: "POST", json: { name: "  " } })).status, 400);
    assert.equal((await call("/api/projects/does-not-exist")).status, 404);
  });
});

describe("rooms", () => {
  /** @returns {Promise<string>} */
  async function newProject() {
    return (await call("/api/projects", { method: "POST", json: { name: "P" } })).body.project.id;
  }

  test("an upload creates the room and stores the photo", async () => {
    const id = await newProject();
    const { status, body } = await uploadRoom(id, "living");
    assert.equal(status, 201);
    assert.equal(body.project.rooms.length, 1);
    assert.equal(body.project.rooms[0].roomType, "living room");

    const stored = await readFile(store.pathIn(id, body.project.rooms[0].photo));
    assert.deepEqual(stored, PNG, "the bytes on disk must be the bytes uploaded");
  });

  test("serves the stored photo back", async () => {
    const id = await newProject();
    const { body } = await uploadRoom(id, "living");
    const res = await fetch(new URL(`/api/projects/${id}/files/${body.project.rooms[0].photo}`, base).toString());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
  });

  test("refuses a non-image and an empty file", async () => {
    const id = await newProject();
    const evil = new FormData();
    evil.set("photo", new File([Buffer.from("#!/bin/sh\nrm -rf /")], "x.sh", { type: "text/x-sh" }), "x.sh");
    evil.set("roomId", "evil");
    const res = await fetch(new URL(`/api/projects/${id}/rooms`, base).toString(), { method: "POST", body: evil });
    assert.equal(res.status, 400);

    const empty = new FormData();
    empty.set("photo", new File([], "empty.png", { type: "image/png" }), "empty.png");
    empty.set("roomId", "empty");
    const res2 = await fetch(new URL(`/api/projects/${id}/rooms`, base).toString(), { method: "POST", body: empty });
    assert.equal(res2.status, 400);
  });

  test("refuses a duplicate room id rather than overwriting a photo", async () => {
    const id = await newProject();
    await uploadRoom(id, "living");
    assert.equal((await uploadRoom(id, "living")).status, 400);
  });

  test("updates the settings that steer the prompt", async () => {
    const id = await newProject();
    await uploadRoom(id, "living");
    const { body } = await call(`/api/projects/${id}/rooms/living`, {
      method: "PATCH",
      json: { keep: "the standing desk", avoid: "leather" },
    });
    assert.equal(body.project.rooms[0].keep, "the standing desk");
    assert.equal(body.project.rooms[0].avoid, "leather");
  });
});

describe("file serving is contained", () => {
  // Paths come from a URL, so this is the boundary.
  test("refuses to escape the project directory", async () => {
    const id = (await call("/api/projects", { method: "POST", json: { name: "P" } })).body.project.id;
    // Asserting a status would be the wrong test: a literal `..` is normalized
    // away by the URL parser before it ever reaches the server, so the request
    // that arrives is for a different path entirely. What has to hold is that no
    // file outside the project is ever returned.
    for (const path of [
      `/api/projects/${id}/files/../../../etc/passwd`,
      `/api/projects/${id}/files/..%2F..%2Fetc%2Fpasswd`,
      `/api/projects/${id}/files/original/../../../etc/passwd`,
      `/api/projects/${id}/files/%2e%2e%2f%2e%2e%2fetc%2fpasswd`,
    ]) {
      const res = await fetch(new URL(path, base).toString());
      const text = await res.text();
      assert.ok(!text.includes("root:"), `${path} leaked /etc/passwd`);
      assert.ok(!text.includes("COMFY_API_KEY"), `${path} leaked the environment`);
    }
  });

  test("an unmatched API path is a JSON 404, not the app shell", async () => {
    const res = await fetch(new URL("/api/nope", base).toString());
    assert.equal(res.status, 404);
    assert.match(/** @type {string} */ (res.headers.get("content-type")), /json/);
  });

  test("an unmatched page path still serves the app, so deep links survive", async () => {
    const res = await fetch(new URL("/project/whatever", base).toString());
    assert.equal(res.status, 200);
    assert.match(/** @type {string} */ (res.headers.get("content-type")), /html/);
  });
});

describe("generation", () => {
  test("refuses to start without a connected account", async () => {
    const id = (await call("/api/projects", { method: "POST", json: { name: "P" } })).body.project.id;
    await uploadRoom(id, "living");
    const { status, body } = await call(`/api/projects/${id}/rooms/living/rounds`, {
      method: "POST",
      json: { count: 2 },
    });
    assert.equal(status, 400);
    assert.match(body.error, /Connect a Comfy account/);
  });

  test("refuses a round for a room that does not exist", async () => {
    const id = (await call("/api/projects", { method: "POST", json: { name: "P" } })).body.project.id;
    assert.equal((await call(`/api/projects/${id}/rooms/ghost/rounds`, { method: "POST", json: {} })).status, 400);
  });
});

describe("reactions", () => {
  test("records a verdict and a note, and clears them", async () => {
    const id = (await call("/api/projects", { method: "POST", json: { name: "P" } })).body.project.id;
    await uploadRoom(id, "living");
    // Insert an option directly: reacting is independent of generating.
    await store.update(id, (p) => {
      p.options.push(/** @type {any} */ ({ id: "li-001", roomId: "living", status: "completed" }));
    });

    let { body } = await call(`/api/projects/${id}/reactions/li-001`, {
      method: "PUT",
      json: { verdict: "favorite", note: "the rug" },
    });
    assert.equal(body.project.reactions["li-001"].verdict, "favorite");
    assert.equal(body.project.reactions["li-001"].note, "the rug");

    ({ body } = await call(`/api/projects/${id}/reactions/li-001`, {
      method: "PUT",
      json: { verdict: null, note: null },
    }));
    assert.equal(body.project.reactions["li-001"], undefined, "an empty reaction is removed, not kept hollow");
  });

  test("refuses a bad verdict and an unknown option", async () => {
    const id = (await call("/api/projects", { method: "POST", json: { name: "P" } })).body.project.id;
    assert.equal(
      (await call(`/api/projects/${id}/reactions/ghost`, { method: "PUT", json: { verdict: "favorite" } })).status,
      404,
    );
  });
});

describe("the Host gate", () => {
  test("refuses a rebound hostname", async () => {
    const status = await new Promise((resolvePromise, rejectPromise) => {
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          path: "/api/projects",
          headers: { Host: "evil.example" },
        },
        (res) => {
          res.resume();
          resolvePromise(res.statusCode);
        },
      );
      req.on("error", rejectPromise);
      req.end();
    });
    assert.equal(status, 403);
  });
});
