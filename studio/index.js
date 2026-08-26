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
 * @param {{project?: string, port?: number, open?: boolean}} options
 * @returns {Promise<{url: string, close: () => Promise<void>}>}
 */
export async function startStudio(options = {}) {
  const projectDir = resolve(options.project ?? process.cwd());
  if (!(await isDirectory(projectDir))) {
    throw new Error(`No such directory: ${projectDir}`);
  }
  const dataPath = join(projectDir, "data.json");

  const server = createStudioServer({ projectDir, dataPath });
  const port = await listen(server, options.port ?? DEFAULT_PORT);
  const url = `http://${HOST}:${port}`;

  return {
    url,
    close: () =>
      new Promise((done) => {
        server.close(() => done(undefined));
      }),
  };
}

/**
 * Bind, falling forward through a few ports so a second studio (or a stale one)
 * does not turn into an unexplained EADDRINUSE crash.
 *
 * @param {import("node:http").Server} server
 * @param {number} preferred
 * @returns {Promise<number>}
 */
function listen(server, preferred) {
  return new Promise((resolveListen, rejectListen) => {
    let attempt = 0;
    const tryPort = (/** @type {number} */ port) => {
      server.once("error", (/** @type {NodeJS.ErrnoException} */ err) => {
        if (err.code === "EADDRINUSE" && attempt < 10) {
          attempt++;
          tryPort(port + 1);
        } else {
          rejectListen(err);
        }
      });
      server.listen(port, HOST, () => {
        const address = /** @type {import("node:net").AddressInfo} */ (server.address());
        resolveListen(address.port);
      });
    };
    tryPort(preferred);
  });
}
