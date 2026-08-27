/**
 * The first thing anyone sees.
 *
 * Someone arriving has never heard of this and is being asked for a credential
 * to an account that costs money. Three things have to land before that is a
 * reasonable ask: what it does, what it will cost, and who is and is not behind
 * it. Then the key step has to be short enough that nobody gives up hunting for
 * one.
 *
 * On why this asks for an API key rather than "Sign in with Comfy": Comfy Cloud
 * does have OAuth, and it is the better experience. It cannot be used here yet.
 * A self-registered client can only be granted the MCP resource — asking for the
 * Cloud API resource fails with `invalid_scope` — so no third-party app can get
 * a token that runs workflows. Tracked as Comfy-Org/cloud#7568. When that lands,
 * this screen gets a sign-in button and the key path becomes the fallback.
 */

import { useState } from "preact/hooks";
import { html } from "../html.js";
import { api } from "../api.js";
import { DisclaimerFooter, ExperimentalBadge } from "../chrome.js";

const KEYS_URL = "https://platform.comfy.org/profile/api-keys";

/** @param {{onConnected: (session: any) => void, directions: any[]}} props */
export function Connect({ onConnected, directions }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));
  const [whyKey, setWhyKey] = useState(false);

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
      <div class="gate-inner">
        <header class="gate-hero">
          <div class="gate-title">
            <h1>Claude Designer</h1>
            <${ExperimentalBadge} />
          </div>
          <p class="lede">
            Photograph a room. See it redesigned eight different ways. Keep what works and ask for
            changes until it's right.
          </p>
        </header>

        <ol class="how">
          <li>
            <span class="how-n">1</span>
            <strong>Add a photo</strong>
            <span>Stand in the doorway, get the whole room. Don't tidy up first.</span>
          </li>
          <li>
            <span class="how-n">2</span>
            <strong>Pick directions</strong>
            <span>Or take four assorted ones. Each is a genuinely different room, not a filter.</span>
          </li>
          <li>
            <span class="how-n">3</span>
            <strong>Keep and refine</strong>
            <span>“Swap the rug for jute” changes the rug and leaves everything else alone.</span>
          </li>
        </ol>

        ${directions?.length > 0 &&
        html`<div class="gate-directions">
          <p class="card-meta">The eight directions</p>
          <div class="chips">
            ${directions.map(
              (/** @type {any} */ d) => html`<span key=${d.id} class="chip is-static" style=${{ "--chip": d.accent }}>
                ${d.name}
              </span>`,
            )}
          </div>
        </div>`}

        <div class="gate-connect">
          <h2>Connect your Comfy account</h2>
          <p class="step-hint">
            Designs are rendered by Comfy Cloud on your account, so you'll need a key and an active
            subscription. Roughly one credit per design.
          </p>

          <ol class="key-steps">
            <li>
              Open${" "}
              <a href=${KEYS_URL} target="_blank" rel="noreferrer">platform.comfy.org → API Keys</a>
            </li>
            <li>Create a key and copy it — it starts with <code>comfyui-</code></li>
            <li>Paste it below</li>
          </ol>

          <form onSubmit=${submit}>
            <label class="visually-hidden" for="key">Comfy API key</label>
            <div class="key-row">
              <input
                id="key"
                type="password"
                value=${key}
                autocomplete="off"
                spellcheck="false"
                placeholder="comfyui-…"
                onInput=${(/** @type {any} */ e) => setKey(e.currentTarget.value)}
              />
              <button type="submit" class="primary" disabled=${busy || !key.trim()}>
                ${busy ? "Checking…" : "Connect"}
              </button>
            </div>
            ${error && html`<p class="error">${error}</p>`}
          </form>

          <p class="hint">
            The key stays on this machine — held in memory by the local server, never written to
            disk, never sent back to the browser.
          </p>

          <button class="linkish" onClick=${() => setWhyKey((v) => !v)}>
            ${whyKey ? "Hide" : "Why a key and not “Sign in with Comfy”?"}
          </button>
          ${whyKey &&
          html`<p class="aside-note">
            Comfy Cloud does support sign-in, and it would be the better experience here. It is not
            available to apps like this one yet: an app that registers itself can only be granted
            Comfy's MCP permissions, not permission to run workflows, so the token it gets back
            can't render anything. Until that changes, a key is the only way for a third-party app
            to work on your account.
          </p>`}
        </div>
      </div>
      <${DisclaimerFooter} />
    </div>
  `;
}
