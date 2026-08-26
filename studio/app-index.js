/**
 * `designer app` — the Claude Designer product.
 *
 * Distinct from `designer studio`, which serves one CLI-created project
 * directory read-only. This one owns its projects: photos come in over HTTP,
 * generation happens here, and nobody touches a file.
 */

import { createAppServer } from "./lib/app.js";
import { DEFAULT_ROOT, ProjectStore } from "./lib/projects.js";

const DEFAULT_PORT = 4400;
const HOST = "127.0.0.1";

/**
 * @param {{root?: string, port?: number, apiKey?: string, strictPort?: boolean}} [options]
 * @returns {Promise<{url: string, port: number, root: string, close: () => Promise<void>}>}
 */
export async function startApp(options = {}) {
  const root = options.root ?? DEFAULT_ROOT;
  const store = await ProjectStore.open(root);
  const server = createAppServer({ store, apiKey: options.apiKey });

  const port = await listen(server, options.port ?? DEFAULT_PORT, options.strictPort === true);
  return {
    url: `http://${HOST}:${port}`,
    port,
    root,
    close: () =>
      new Promise((done, fail) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? fail(err) : done(undefined)));
      }),
  };
}

/**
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
      rejectListen(err.code === "EADDRINUSE" ? new Error(`Port ${preferred} is already in use.`) : err);
    };
    const tryPort = (/** @type {number} */ port) => {
      server.once("error", onError);
      server.listen(port, HOST, () => {
        server.removeListener("error", onError);
        server.on("error", (err) => console.error("[app] server error:", err));
        resolveListen(/** @type {import("node:net").AddressInfo} */ (server.address()).port);
      });
    };
    tryPort(preferred);
  });
}
