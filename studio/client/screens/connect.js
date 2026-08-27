/**
 * The first screen: connect a Comfy account.
 *
 * The key is sent once and held in the server's memory. It is deliberately not
 * stored in the browser and not written to disk — someone pasting a credential
 * into a local tool does not expect it persisted, and the server is the only
 * thing that ever needs it.
 */

import { useState } from "preact/hooks";
import { html } from "../html.js";
import { api } from "../api.js";
import { DisclaimerFooter, ExperimentalBadge } from "../chrome.js";

/** @param {{onConnected: (session: any) => void}} props */
export function Connect({ onConnected }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));

  async function submit(/** @type {Event} */ event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onConnected(await api.connect(key.trim()));
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="gate">
      <div class="gate-card">
        <div class="gate-title">
          <h1>Claude Designer</h1>
          <${ExperimentalBadge} />
        </div>
        <p class="lede">
          Photograph a room. Get it redesigned eight different ways, keep the ones you like, and
          ask for changes until it's right.
        </p>

        <div class="guide">
          <strong>Before you start</strong>
          <ol>
            <li>You'll need a Comfy Cloud account <em>with an active subscription</em> — without one, Comfy won't run anything.</li>
            <li>Designs are generated on your account and spend your credits. Roughly one per design.</li>
            <li>Your key stays on this machine. It's never sent to a browser and never written to disk.</li>
          </ol>
        </div>

        <form onSubmit=${submit}>
          <label for="key">Comfy API key</label>
          <input
            id="key"
            type="password"
            value=${key}
            autocomplete="off"
            spellcheck="false"
            placeholder="comfyui-…"
            onInput=${(/** @type {any} */ e) => setKey(e.currentTarget.value)}
          />
          <p class="hint">
            Create one at${" "}
            <a href="https://cloud.comfy.org" target="_blank" rel="noreferrer">cloud.comfy.org</a>${" "}
            → Settings → API Keys. It starts with ${" "}<code>comfyui-</code>.
          </p>
          <button type="submit" class="primary" disabled=${busy || !key.trim()}>
            ${busy ? "Checking…" : "Connect"}
          </button>
          ${error && html`<p class="error">${error}</p>`}
        </form>
      </div>
      <${DisclaimerFooter} />
    </div>
  `;
}
