/**
 * `designer studio` — the local review surface.
 *
 * Deliberately binds to 127.0.0.1 only. It serves files out of a project
 * directory using paths that come from a JSON document an LLM writes, and it
 * has no authentication; it is not something to expose on a network.
 */

import { createStudioServer } from "./lib/server.js";
import { isDirectory } from "./lib/project.js";
import { join, resolve } from "node:path";

const DEFAULT_PORT = 4321;
const HOST = "127.0.0.1";

/**
 * @param {{project?: string, port?: number, open?: boolean, strictPort?: boolean}} options
 * @returns {Promise<{url: string, port: number, close: () => Promise<void>}>}
 */
export async function startStudio(options = {}) {
  const projectDir = resolve(options.project ?? process.cwd());
  if (!(await isDirectory(projectDir))) {
    throw new Error(`No such directory: ${projectDir}`);
  }
  const dataPath = join(projectDir, "data.json");

  const server = createStudioServer({ projectDir, dataPath });
  const port = await listen(server, options.port ?? DEFAULT_PORT, options.strictPort === true);
  const url = `http://${HOST}:${port}`;

  return {
    url,
    port,
    close: () =>
      new Promise((done, fail) => {
        // Without this a live browser tab's keep-alive socket holds the server
        // open and close() never settles.
        server.closeAllConnections?.();
        server.close((err) => (err ? fail(err) : done(undefined)));
      }),
  };
}

/**
 * Bind, falling forward through a few ports so a second studio (or a stale one)
 * does not turn into an unexplained EADDRINUSE crash.
 *
 * `strictPort` disables that, and tests must use it. Falling forward is friendly
 * for a person and dangerous for a suite: a test harness that hardcodes a base
 * URL would silently drive whatever server already holds that port — which,
 * since the tests write reactions, means writing into someone's real project.
 *
 * @param {import("node:http").Server} server
 * @param {number} preferred
 * @param {boolean} strictPort
 * @returns {Promise<number>}
 */
function listen(server, preferred, strictPort) {
  return new Promise((resolveListen, rejectListen) => {
    let attempt = 0;

    /** @param {NodeJS.ErrnoException} err */
    const onError = (err) => {
      if (!strictPort && err.code === "EADDRINUSE" && attempt < 10) {
        attempt++;
        tryPort(preferred + attempt);
        return;
      }
      if (err.code === "EADDRINUSE" && strictPort) {
        rejectListen(new Error(`Port ${preferred} is already in use.`));
        return;
      }
      rejectListen(err);
    };

    const tryPort = (/** @type {number} */ port) => {
      server.once("error", onError);
      server.listen(port, HOST, () => {
        // Drop the bind handler: leaving it attached means any later runtime
        // 'error' is swallowed by a settled promise and the process keeps
        // running in a broken state with nothing reported.
        server.removeListener("error", onError);
        server.on("error", (err) => console.error("[studio] server error:", err));
        const address = /** @type {import("node:net").AddressInfo} */ (server.address());
        resolveListen(address.port);
      });
    };
    tryPort(preferred);
  });
}
