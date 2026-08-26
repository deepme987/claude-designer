/**
 * The studio HTTP server.
 *
 * Local-only by design: it serves files out of a project directory using paths
 * that come from a JSON document an LLM writes, and it has no authentication.
 * It binds to 127.0.0.1 and nothing else.
 *
 * Binding is not the whole threat model. Any page the user visits can point a
 * hostname it controls at 127.0.0.1 (DNS rebinding) and then read /api/project
 * and everything under /files/* as same-origin, because the browser believes it
 * is talking to that hostname. The Host header is what distinguishes those
 * requests from a real local one, so it is checked on every request.
 *
 * Routes
 *   GET  /                     the app shell
 *   GET  /portfolio            the client-facing page shell
 *   GET  /app/*                client modules
 *   GET  /vendor/*             preact + htm, straight from node_modules
 *   GET  /api/project          data.json + media manifest + reactions
 *   GET  /api/portfolio        the same inputs, composed into the portfolio model
 *   PUT  /api/reactions/:id    record a verdict/note (the sidecar, ours to write)
 *   GET  /files/*              project assets: photos, renders, video, audio
 */

import { createReadStream } from "node:fs";
import { stat, realpath, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ProjectError, generationInFlight, loadProjectData, resolveInProject, scanMedia } from "./project.js";
import { buildPortfolio } from "./portfolio.js";
import { ReactionStore } from "./reactions.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(HERE, "..");
const PKG_ROOT = resolve(STUDIO_DIR, "..");

/**
 * Accept only the names a real local client uses. An IP literal or an
 * attacker-controlled hostname resolving to 127.0.0.1 is refused, which is what
 * closes DNS rebinding — the browser sends the hostname it dialled, not the
 * address it resolved to.
 *
 * @param {string|undefined} host
 */
export function isLocalHost(host) {
  if (!host) return false; // HTTP/1.1 requires Host; a request without one is not a browser's
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]" || name === "::1";
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
};

/** Files served straight out of node_modules, by request path. */
const VENDOR = {
  "/vendor/preact.js": "preact/dist/preact.module.js",
  "/vendor/hooks.js": "preact/hooks/dist/hooks.module.js",
  "/vendor/htm.js": "htm/dist/htm.module.js",
};

/**
 * @param {{projectDir: string, dataPath: string}} options
 * @returns {import("node:http").Server}
 */
export function createStudioServer({ projectDir, dataPath }) {
  /** Last good project read, so a mid-edit data.json shows stale data, not a blank page. */
  let lastGood = /** @type {any} */ (null);

  const server = createServer((req, res) => {
    if (!isLocalHost(req.headers.host)) {
      // Deliberately terse: a rebinding probe learns nothing about what exists.
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("studio only serves localhost\n");
      return;
    }
    handle(req, res).catch((err) => {
      console.error(`[studio] ${req.method} ${req.url} failed:`, err);
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      else res.end();
    });
  });

  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = decodeURIComponent(url.pathname);

    if (req.method === "PUT" && path.startsWith("/api/reactions/")) {
      return putReaction(req, res, path.slice("/api/reactions/".length));
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return sendJson(res, 405, { error: "method not allowed" });
    }
    if (path === "/api/project") return getProject(req, res);
    if (path === "/api/portfolio") return getPortfolio(res);
    if (path.startsWith("/files/")) return sendProjectFile(req, res, path.slice("/files/".length));
    if (VENDOR[/** @type {keyof typeof VENDOR} */ (path)]) {
      return sendFile(req, res, join(PKG_ROOT, "node_modules", VENDOR[/** @type {keyof typeof VENDOR} */ (path)]));
    }
    if (path === "/" || path === "/index.html") return sendFile(req, res, join(STUDIO_DIR, "client", "index.html"));
    if (path === "/portfolio" || path === "/portfolio.html") {
      return sendFile(req, res, join(STUDIO_DIR, "client", "portfolio.html"));
    }
    if (path.startsWith("/app/")) {
      const target = resolveInProject(join(STUDIO_DIR, "client"), path.slice("/app/".length));
      if (!target) return sendJson(res, 404, { error: "not found" });
      return sendFile(req, res, target);
    }
    return sendJson(res, 404, { error: "not found" });
  }

  /**
   * The whole app state in one response. Cheap to poll: the body is hashed and
   * answered with 304 when nothing changed, so a 3-second poll costs a stat and
   * a hash rather than re-shipping the document.
   */
  async function getProject(/** @type {import("node:http").IncomingMessage} */ req, /** @type {import("node:http").ServerResponse} */ res) {
    /** @type {any} */
    let payload;
    try {
      const project = await loadProjectData(dataPath);
      const media = await scanMedia(projectDir, project.raw);
      const reactions = await ReactionStore.open(projectDir);
      const reactionSnapshot = await reactions.snapshot();
      payload = {
        ok: true,
        lastUpdated: project.lastUpdated,
        rooms: project.rooms,
        designDecisions: project.designDecisions,
        media,
        reactions: reactionSnapshot,
        inFlight: generationInFlight(project.rooms),
      };
      lastGood = payload;
    } catch (err) {
      if (!(err instanceof ProjectError)) throw err;
      // Keep the last good document on screen and say why it is stale. The old
      // review page did this by accident; here it is the contract.
      payload = lastGood
        ? { ...lastGood, ok: false, error: err.message, hint: err.hint }
        : { ok: false, error: err.message, hint: err.hint, rooms: [], media: { video: [], audio: [] }, reactions: {} };
    }

    const body = JSON.stringify(payload);
    const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, { ETag: etag });
      return res.end();
    }
    res.writeHead(200, {
      "Content-Type": MIME[".json"],
      "Content-Length": Buffer.byteLength(body),
      ETag: etag,
      "Cache-Control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  /**
   * The portfolio model: the same three inputs `getProject` reads, composed by
   * `buildPortfolio` into what the client-facing page renders.
   *
   * Not polled and not ETagged — the portfolio is a document you show someone,
   * fetched once per load, so the cheap-poll machinery on `/api/project` would
   * be cost with no payer. A missing portfolio.json is not an error here:
   * `buildPortfolio` answers `configured: false` and the page explains itself.
   */
  async function getPortfolio(/** @type {import("node:http").ServerResponse} */ res) {
    try {
      const project = await loadProjectData(dataPath);
      const media = await scanMedia(projectDir, project.raw);
      const reactions = await ReactionStore.open(projectDir);
      // `snapshot()`, not `all()`: the store is cached per file for the life of
      // the process, so the in-memory view is whatever the last reader left. The
      // filmstrip falls back to favourites and captions come from review notes,
      // so a stale read here shows yesterday's picks on the finished document.
      const reactionSnapshot = await reactions.snapshot();
      const portfolio = await buildPortfolio(
        projectDir,
        { rooms: project.rooms, designDecisions: project.designDecisions },
        media,
        reactionSnapshot,
      );
      return sendJson(res, 200, portfolio);
    } catch (err) {
      if (!(err instanceof ProjectError)) throw err;
      // Unlike /api/project there is no last-good copy to fall back to: this is
      // a one-shot fetch, so say plainly that the project cannot be read rather
      // than serving a portfolio with rooms silently missing from it.
      return sendJson(res, 503, { error: err.message, hint: err.hint });
    }
  }

  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   * @param {string} generationId
   */
  async function putReaction(req, res, generationId) {
    if (!generationId) return sendJson(res, 400, { error: "generation id required" });

    /** @type {any} */
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return sendJson(res, 400, { error: "body must be JSON" });
    }
    if (!body || typeof body !== "object") return sendJson(res, 400, { error: "body must be an object" });

    try {
      const store = await ReactionStore.open(projectDir);
      const saved = await store.set(generationId, {
        verdict: body.verdict === undefined ? undefined : body.verdict,
        note: body.note === undefined ? undefined : body.note,
      });
      return sendJson(res, 200, { ok: true, id: generationId, reaction: saved });
    } catch (err) {
      if (err instanceof TypeError) return sendJson(res, 400, { error: err.message });
      throw err;
    }
  }

  /**
   * Serve an asset from the project. Containment is checked twice: lexically on
   * the requested path, then against the real path after symlinks resolve, so a
   * link inside the project cannot be used to read outside it.
   *
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   * @param {string} relPath
   */
  async function sendProjectFile(req, res, relPath) {
    const target = resolveInProject(projectDir, relPath);
    if (!target) return sendJson(res, 404, { error: "not found" });
    let real, realRoot;
    try {
      [real, realRoot] = await Promise.all([realpath(target), realpath(projectDir)]);
    } catch {
      return sendJson(res, 404, { error: "not found" });
    }
    if (real !== realRoot && !real.startsWith(realRoot + "/")) {
      return sendJson(res, 404, { error: "not found" });
    }
    return sendFile(req, res, real);
  }

  return server;
}

/**
 * Static file response with Range support, which is what lets a `<video>` seek
 * instead of downloading an 80MB clip before it plays.
 *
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
    return sendJson(res, 404, { error: "not found" });
  }

  const type = MIME[/** @type {keyof typeof MIME} */ (extname(filePath).toLowerCase())] ?? "application/octet-stream";
  const etag = `"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { ETag: etag });
    return res.end();
  }

  const range = parseRange(req.headers.range, info.size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
    return res.end();
  }

  const headers = {
    "Content-Type": type,
    ETag: etag,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  };

  if (range) {
    res.writeHead(206, {
      ...headers,
      "Content-Range": `bytes ${range.start}-${range.end}/${info.size}`,
      "Content-Length": range.end - range.start + 1,
    });
    if (req.method === "HEAD") return res.end();
    return void createReadStream(filePath, range).pipe(res);
  }

  res.writeHead(200, { ...headers, "Content-Length": info.size });
  if (req.method === "HEAD") return res.end();
  createReadStream(filePath).pipe(res);
}

/**
 * @param {string|undefined} header
 * @param {number} size
 * @returns {{start: number, end: number}|null|"unsatisfiable"}
 */
export function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;

  let start, end;
  if (rawStart === "") {
    // A suffix range ("last N bytes") clamps to the whole file when N is larger.
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return "unsatisfiable";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? size - 1 : Number(rawEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    end = Math.min(end, size - 1);
  }
  if (start > end || start >= size) return "unsatisfiable";
  return { start, end };
}

/** @param {import("node:http").IncomingMessage} req @returns {Promise<string>} */
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limit) {
        rejectBody(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", rejectBody);
  });
}

/** @param {import("node:http").ServerResponse} res @param {number} status @param {unknown} payload */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": MIME[".json"], "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}
