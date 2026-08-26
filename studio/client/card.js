/**
 * One generation.
 *
 * Everything the review loop needs is on the card: the image, why it was tried,
 * the exact prompt, what you said about it last time, and the two buttons that
 * record what you think now. The disclosures stay open across polls because
 * this renders through reconciliation instead of replacing innerHTML.
 */

import { html } from "./html.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { fileUrl, formatTime } from "./util.js";

/**
 * @param {{
 *   generation: import("./types.js").Generation,
 *   reaction: import("./types.js").Reaction|undefined,
 *   isNew: boolean,
 *   onOpen: () => void,
 *   onVerdict: (verdict: "favorite"|"pass"|null) => void,
 *   onNote: (note: string) => void,
 * }} props
 */
export function Card({ generation, reaction, isNew, onOpen, onVerdict, onNote }) {
  const pending = generation.status === "generating";
  const failed = generation.status === "failed";
  const verdict = reaction?.verdict;
  const label = generation.title || generation.id;

  return html`
    <article class=${`card${isNew ? " is-new" : ""}`} data-verdict=${verdict ?? ""} data-id=${generation.id}>
      ${pending
        ? html`<div class="card-img"><div class="card-pending"><div class="spinner"></div><span>Generating…</span></div></div>`
        : failed
          ? html`<div class="card-img"><div class="card-pending"><span>Failed</span>${
              generation.error && html`<small>${generation.error}</small>`
            }</div></div>`
          : html`<button class="card-img" onClick=${onOpen} aria-label=${`Open ${label} full size`}>
              <img src=${fileUrl(generation.image)} alt=${label} loading="lazy" decoding="async" />
            </button>`}

      <div class="card-body">
        <h3 class="card-title">${label}</h3>
        <p class="card-meta">${generation.id}${generation.timestamp ? ` · ${formatTime(generation.timestamp)}` : ""}</p>

        ${!pending &&
        html`<div class="verdicts">
          <button
            class="verdict"
            data-verdict="favorite"
            aria-pressed=${verdict === "favorite"}
            onClick=${() => onVerdict(verdict === "favorite" ? null : "favorite")}
          >
            ★ Favorite
          </button>
          <button
            class="verdict"
            data-verdict="pass"
            aria-pressed=${verdict === "pass"}
            onClick=${() => onVerdict(verdict === "pass" ? null : "pass")}
          >
            Pass
          </button>
        </div>`}

        ${generation.reasoning &&
        html`<details>
          <summary>Why this was tried</summary>
          <p class="reasoning">${generation.reasoning}</p>
        </details>`}

        ${generation.prompt &&
        html`<details>
          <summary>Prompt</summary>
          <pre class="prompt-text">${generation.prompt}</pre>
        </details>`}

        ${generation.feedback && html`<p class="said">“${generation.feedback}”</p>`}

        <${NoteField} value=${reaction?.note ?? ""} onCommit=${onNote} id=${generation.id} />
      </div>
    </article>
  `;
}

/**
 * A note you can type against a generation.
 *
 * Committed on blur rather than per keystroke: every save is a full rewrite of
 * the sidecar, and a poll can arrive mid-sentence. Local state owns the text
 * while focused so an incoming poll cannot yank characters out from under you —
 * that class of bug is exactly what made the old page unusable.
 *
 * @param {{value: string, onCommit: (note: string) => void, id: string}} props
 */
function NoteField({ value, onCommit, id }) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(value);
  }, [value]);

  return html`
    <label>
      <span class="visually-hidden">Your note on ${id}</span>
      <textarea
        class="note-input"
        rows="1"
        placeholder="Add a note…"
        value=${draft}
        onFocus=${() => (focusedRef.current = true)}
        onInput=${(/** @type {any} */ e) => setDraft(e.currentTarget.value)}
        onBlur=${(/** @type {any} */ e) => {
          focusedRef.current = false;
          const next = e.currentTarget.value.trim();
          if (next !== (value ?? "").trim()) onCommit(next);
        }}
        onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Escape") {
            e.stopPropagation(); // don't let Escape close a lightbox behind this
            setDraft(value);
            /** @type {HTMLTextAreaElement} */ (e.currentTarget).blur();
          }
        }}
      ></textarea>
    </label>
  `;
}
