/**
 * Comfy client construction, deliberately not in config.js.
 *
 * config.js is where the path helpers live, and those are pure — but a
 * top-level `import { Comfy } from "@comfyorg/sdk"` there meant nothing could
 * touch `resolveInProject` without loading the whole SDK first. Anything that
 * only reads data.json (the backfill command, the tests, `status`) now imports
 * config.js on its own, and only code that actually talks to the server pays
 * for this module.
 */

import { Comfy } from "@comfyorg/sdk";

/** @typedef {import("./config.js").Config} Config */

/**
 * Build the Comfy client for a config. `baseUrl` is omitted for Comfy Cloud so
 * the SDK's own default applies.
 * @param {Config} config
 * @returns {Comfy}
 */
export function createClient(config) {
  const options = { apiKey: config.apiKey, clientInfo: "claude-designer" };
  return config.baseUrl ? new Comfy(config.baseUrl, options) : new Comfy(options);
}
