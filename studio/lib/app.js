/**
 * The Claude Designer app server.
 *
 * This is the product: someone opens a URL, uploads photos of their rooms, and
 * gets designs. The browser never sees a Comfy key and never talks to Comfy —
 * the SDK runs here, server-side, which is what it is built for.
 *
 * Distinct from `server.js`, which serves a single CLI-created project directory
 * read-only. That one is a viewer over files another tool owns; this one owns
 * everything it stores.
 *
 * Local-only, and the Host header is checked on every request: binding to
 * 127.0.0.1 does not stop a page from pointing a hostname it controls at the
 * loopback address and reading this API as same-origin.
 */

import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BadRequest, NotFound, ProjectStore, allocateOptionIds, nextRound } from "./projects.js";
import {
  baseUrlFor,
  createComfy,
  describeFailure,
  randomSeed,
  runRound,
  verifyDeployment,
  verifyKey,
} from "./generate.js";
import { DIRECTIONS, composePrompt, composeRefinement, directionById, spread } from "./styles.js";
import { isLocalHost } from "./server.js";

const CLIENT_DIR = fileURLToPath(new URL("../client", import.meta.url));
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".svg": "image/svg+xml",
};

const VENDOR = {
  "/vendor/preact.js": "preact/dist/preact.module.js",
  "/vendor/hooks.js": "preact/hooks/dist/hooks.module.js",
  "/vendor/htm.js": "htm/dist/htm.module.js",
};
const PKG_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * @param {{store: ProjectStore, apiKey?: string}} options
 */
export function createAppServer({ store, apiKey: initialKey }) {
  /**
   * The Comfy key, held in memory only. Deliberately not written to disk by the
   * app: the user pasted it into a browser and would not expect it persisted.
   * An operator who wants it to survive a restart puts it in .env.
   */
  let apiKey = initialKey ?? "";
  /** @type {string|null} */
  let workspace = null;
  /** Rounds currently running, so a page reload can still see progress. */
  const running = new Map();

  const server = createServer((req, res) => {
    if (!isLocalHost(req.headers.host)) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("this app only serves localhost\n");
      return;
    }
    route(req, res).catch((err) => {
      const status = /** @type {any} */ (err)?.status ?? 500;
      if (status >= 500) console.error(`[app] ${req.method} ${req.url}`, err);
      if (!res.headersSent) json(res, status, { error: err?.message ?? "internal error" });
      else res.end();
    });
  });

  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  async function route(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    // Split first, THEN decode each segment. Decoding the whole path up front
    // turns an encoded %2F into a real separator, so a single segment could
    // silently become several and walk out of the directory it was scoped to.
    /** @type {string[]} */
    let segments;
    try {
      segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      return json(res, 400, { error: "Malformed path." });
    }
    if (segments.some((segment) => segment === ".." || segment.includes("\0"))) {
      return json(res, 400, { error: "Invalid path." });
    }
    const path = "/" + segments.join("/");

    // ---- session -----------------------------------------------------------
    if (path === "/api/session" && method === "GET") {
      return json(res, 200, { connected: !!apiKey, workspace, directions: DIRECTIONS });
    }
    if (path === "/api/session" && method === "POST") {
      const body = await readJson(req);
      const check = await verifyKey(String(body.apiKey ?? "").trim());
      if (!check.ok) return json(res, 400, { error: check.error });
      apiKey = String(body.apiKey).trim();
      workspace = check.workspace;
      return json(res, 200, { connected: true, workspace });
    }
    if (path === "/api/session" && method === "DELETE") {
      apiKey = "";
      workspace = null;
      return json(res, 200, { connected: false });
    }

    // ---- projects ----------------------------------------------------------
    if (path === "/api/projects" && method === "GET") {
      return json(res, 200, { projects: await store.list() });
    }
    if (path === "/api/projects" && method === "POST") {
      const body = await readJson(req);
      const name = String(body.name ?? "").trim();
      if (!name) throw new BadRequest("A project needs a name.");
      return json(res, 201, { project: await store.create(name) });
    }

    if (segments[0] === "api" && segments[1] === "projects" && segments[2]) {
      const id = segments[2];

      if (segments.length === 3 && method === "GET") {
        const project = await store.read(id);
        return json(res, 200, { project, running: [...(running.get(id) ?? [])] });
      }
      if (segments.length === 3 && method === "DELETE") {
        await store.remove(id);
        return json(res, 200, { ok: true });
      }

      // Photos: one upload becomes one room.
      if (segments[3] === "rooms" && segments.length === 4 && method === "POST") {
        return addRoom(req, res, id);
      }
      if (segments[3] === "rooms" && segments[4] && segments.length === 5 && method === "PATCH") {
        const patch = await readJson(req);
        const { project } = await store.update(id, (p) => {
          const room = p.rooms.find((r) => r.id === segments[4]);
          if (!room) throw new NotFound("No such room.");
          for (const field of /** @type {const} */ (["name", "roomType", "keep", "avoid"])) {
            if (typeof patch[field] === "string") room[field] = patch[field].slice(0, 500);
          }
        });
        return json(res, 200, { project });
      }

      // A round of options for one room.
      if (segments[3] === "rooms" && segments[4] && segments[5] === "rounds" && method === "POST") {
        return startRound(req, res, id, segments[4]);
      }

      if (segments[3] === "target" && method === "PUT") {
        if (!apiKey) throw new BadRequest("Connect a Comfy account first.");
        const body = await readJson(req);
        const kind = body?.kind === "deployment" ? "deployment" : "cloud";

        /** @type {{kind: "cloud"} | {kind: "deployment", id: string}} */
        let target = { kind: "cloud" };
        if (kind === "deployment") {
          const deploymentId = String(body.id ?? "").trim();
          // Verified before it is stored: a project pointed at a deployment that
          // does not answer would fail at generation, a minute later, with an
          // error about the wrong thing.
          const check = await verifyDeployment(apiKey, deploymentId);
          if (!check.ok) return json(res, 400, { error: check.error });
          target = { kind: "deployment", id: deploymentId };
        }

        const { project } = await store.update(id, (p) => {
          p.target = target;
        });
        return json(res, 200, { project });
      }

      if (segments[3] === "reactions" && segments[4] && method === "PUT") {
        const body = await readJson(req);
        const { project } = await store.update(id, (p) => applyReaction(p, segments[4], body));
        return json(res, 200, { project });
      }

      // Stored photos and renders.
      if (segments[3] === "files") {
        const rel = segments.slice(4).join("/");
        return sendFile(req, res, store.pathIn(id, rel));
      }
    }

    // ---- static ------------------------------------------------------------
    if (method !== "GET" && method !== "HEAD") return json(res, 405, { error: "method not allowed" });
    const vendored = VENDOR[/** @type {keyof typeof VENDOR} */ (path)];
    if (vendored) return sendFile(req, res, join(PKG_ROOT, "node_modules", vendored));
    if (path.startsWith("/app/")) return sendFile(req, res, join(CLIENT_DIR, path.slice(5)));
    // An unmatched /api path is a missing endpoint, not a page. Serving the app
    // shell there hands a fetch() HTML where it expects JSON and turns a 404
    // into a parse error three layers away.
    if (segments[0] === "api") return json(res, 404, { error: "No such endpoint." });
    // Everything else is the single-page app, so a deep link survives a reload.
    return sendFile(req, res, join(CLIENT_DIR, "app.html"));
  }

  /**
   * Accept one photo and turn it into a room.
   *
   * `Response.formData()` does the multipart parsing, which is why this needs no
   * upload library: Node's own fetch implementation already contains a spec
   * parser, and reusing it is less code and less risk than hand-rolling one.
   */
  async function addRoom(
    /** @type {import("node:http").IncomingMessage} */ req,
    /** @type {import("node:http").ServerResponse} */ res,
    /** @type {string} */ id,
  ) {
    const contentType = req.headers["content-type"] ?? "";
    if (!contentType.startsWith("multipart/form-data")) {
      throw new BadRequest("Upload a photo as multipart/form-data.");
    }
    const length = Number(req.headers["content-length"] ?? 0);
    if (length > MAX_UPLOAD_BYTES) throw new BadRequest("That photo is larger than 25MB.");

    const form = await new Response(/** @type {any} */ (req), {
      headers: { "content-type": contentType },
    }).formData();

    const file = form.get("photo");
    if (!(file instanceof File)) throw new BadRequest("No photo in the upload.");
    if (file.size === 0) throw new BadRequest("That file is empty.");
    if (file.size > MAX_UPLOAD_BYTES) throw new BadRequest("That photo is larger than 25MB.");
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      throw new BadRequest(`That is a ${file.type || "unknown"} file. Upload a JPEG, PNG or WebP.`);
    }

    const roomId = String(form.get("roomId") ?? "").trim() || `room-${Date.now().toString(36)}`;
    const name = String(form.get("name") ?? "").trim() || "Room";
    const roomType = String(form.get("roomType") ?? "").trim() || "room";
    const ext = extname(file.name || "").toLowerCase() || ".jpg";
    const rel = `original/${roomId}${ext}`;

    await mkdir(join(store.dir(id), "original"), { recursive: true });
    await writeFile(store.pathIn(id, rel), Buffer.from(await file.arrayBuffer()));

    const { project } = await store.update(id, (p) => {
      if (p.rooms.some((r) => r.id === roomId)) throw new BadRequest("That room already exists.");
      p.rooms.push({
        id: roomId,
        name,
        roomType,
        photo: rel,
        keep: "",
        avoid: "",
        createdAt: new Date().toISOString(),
      });
    });
    return json(res, 201, { project });
  }

  /**
   * Kick off a round and answer immediately.
   *
   * The options are written as `generating` before anything is submitted, so a
   * reload mid-round shows the right number of placeholders rather than an empty
   * room. Each finishes independently and is written the moment it lands.
   */
  async function startRound(
    /** @type {import("node:http").IncomingMessage} */ req,
    /** @type {import("node:http").ServerResponse} */ res,
    /** @type {string} */ id,
    /** @type {string} */ roomId,
  ) {
    if (!apiKey) throw new BadRequest("Connect a Comfy account first.");
    const body = await readJson(req);

    const project = await store.read(id);
    const room = project.rooms.find((r) => r.id === roomId);
    if (!room) throw new NotFound("No such room.");

    const refineFrom = body.refineFrom ? project.options.find((o) => o.id === body.refineFrom) : null;
    if (body.refineFrom && !refineFrom) throw new NotFound("No such option to refine.");
    if (refineFrom && !refineFrom.image) throw new BadRequest("That option has no image to refine.");

    /** @type {{directionId: string, directionName: string, title: string, prompt: string}[]} */
    let specs;

    if (refineFrom) {
      const change = String(body.change ?? "").trim();
      if (!change) throw new BadRequest("Say what to change.");
      specs = [
        {
          directionId: refineFrom.directionId,
          directionName: refineFrom.directionName,
          title: `${refineFrom.title} — ${change.slice(0, 40)}`,
          prompt: composeRefinement({ roomType: room.roomType, change }),
        },
      ];
    } else {
      const requested = Array.isArray(body.directions) ? body.directions : [];
      const chosen = requested.length
        ? requested.map((/** @type {string} */ d) => directionById(d)).filter(Boolean)
        : spread(Number(body.count) || 4, nextRound(project, roomId) - 1);
      if (chosen.length === 0) throw new BadRequest("Pick at least one direction.");
      specs = chosen.map((/** @type {any} */ direction) => ({
        directionId: direction.id,
        directionName: direction.name,
        title: direction.name,
        prompt: composePrompt({
          direction,
          roomType: room.roomType,
          keep: room.keep,
          avoid: room.avoid,
          note: typeof body.note === "string" ? body.note : undefined,
        }),
      }));
    }

    const round = nextRound(project, roomId);
    const ids = allocateOptionIds(project, room, specs.length);

    const { project: withPlaceholders } = await store.update(id, (p) => {
      specs.forEach((spec, i) => {
        p.options.push({
          id: ids[i],
          roomId,
          directionId: spec.directionId,
          directionName: spec.directionName,
          title: spec.title,
          prompt: spec.prompt,
          seed: randomSeed(),
          status: "generating",
          image: null,
          round,
          ...(refineFrom ? { parentId: refineFrom.id } : {}),
          createdAt: new Date().toISOString(),
        });
      });
    });

    const created = ids.map((oid) => withPlaceholders.options.find((o) => o.id === oid));
    running.set(id, new Set([...(running.get(id) ?? []), ...ids]));

    // Answer now; the round continues in the background and each option is
    // written as it settles. The browser polls the project to watch them land.
    void (async () => {
      try {
        const client = createComfy(apiKey, baseUrlFor(project.target));
        const reference = refineFrom?.image
          ? store.pathIn(id, refineFrom.image)
          : store.pathIn(id, room.photo);

        await runRound({
          client,
          apiKey,
          referencePath: reference,
          options: created.map((option) => ({
            id: /** @type {any} */ (option).id,
            prompt: /** @type {any} */ (option).prompt,
            seed: /** @type {any} */ (option).seed,
            outputPath: store.pathIn(id, `generated/${/** @type {any} */ (option).id}.png`),
          })),
          onSettled: (optionId, update) => {
            void store
              .update(id, (p) => {
                const option = p.options.find((o) => o.id === optionId);
                if (!option) return;
                option.status = /** @type {any} */ (update.status);
                if (update.status === "completed") option.image = `generated/${optionId}.png`;
                if (update.error) option.error = update.error;
              })
              .catch((err) => console.error(`[app] could not record ${optionId}:`, err))
              .finally(() => running.get(id)?.delete(optionId));
          },
        });
      } catch (err) {
        // A failure before any job started would otherwise leave every option
        // stuck on `generating` with nothing ever resolving them.
        const error = describeFailure(err);
        await store
          .update(id, (p) => {
            for (const oid of ids) {
              const option = p.options.find((o) => o.id === oid);
              if (option && option.status === "generating") {
                option.status = "failed";
                option.error = error;
              }
            }
          })
          .catch(() => {});
        for (const oid of ids) running.get(id)?.delete(oid);
      }
    })();

    return json(res, 202, { project: withPlaceholders, started: ids });
  }

  return server;
}

/**
 * @param {import("./projects.js").Project} project
 * @param {string} optionId
 * @param {any} body
 */
function applyReaction(project, optionId, body) {
  if (!project.options.some((o) => o.id === optionId)) throw new NotFound("No such option.");
  const current = project.reactions[optionId] ?? {};
  /** @type {any} */
  const next = { ...current, updatedAt: new Date().toISOString() };

  if (body.verdict !== undefined) {
    if (body.verdict === null) delete next.verdict;
    else if (body.verdict === "favorite" || body.verdict === "pass") next.verdict = body.verdict;
    else throw new BadRequest("A verdict is `favorite`, `pass`, or null.");
  }
  if (body.note !== undefined) {
    if (body.note === null) delete next.note;
    else if (typeof body.note !== "string") throw new BadRequest("A note is text.");
    else {
      const trimmed = body.note.trim().slice(0, 2000);
      if (trimmed) next.note = trimmed;
      else delete next.note;
    }
  }

  if (next.verdict === undefined && next.note === undefined) delete project.reactions[optionId];
  else project.reactions[optionId] = next;
}

// ---- http helpers ----------------------------------------------------------

/** @param {import("node:http").IncomingMessage} req */
async function readJson(req, limit = 256 * 1024) {
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new BadRequest("Request body too large.");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf-8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequest("Body must be JSON.");
  }
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {string} filePath
 */
async function sendFile(req, res, filePath) {
  /** @type {import("node:fs").Stats} */
  let info;
  try {
    info = await stat(filePath);
    if (!info.isFile()) throw new Error("not a file");
  } catch {
    return json(res, 404, { error: "not found" });
  }
  const etag = `"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { ETag: etag });
    return res.end();
  }
  res.writeHead(200, {
    "Content-Type": MIME[/** @type {keyof typeof MIME} */ (extname(filePath).toLowerCase())] ?? "application/octet-stream",
    "Content-Length": info.size,
    ETag: etag,
    "Cache-Control": "no-cache",
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(filePath).pipe(res);
}

/** @param {import("node:http").ServerResponse} res @param {number} status @param {unknown} payload */
function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": MIME[".json"], "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}
