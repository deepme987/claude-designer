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
  const imageUrl = fileUrl(generation.image);

  return html`
    <article class=${`card${isNew ? " is-new" : ""}`} data-verdict=${verdict ?? ""} data-id=${generation.id}>
      ${pending
        ? html`<div class="card-img"><div class="card-pending"><div class="spinner"></div><span>Generating…</span></div></div>`
        : failed
          ? html`<div class="card-img"><div class="card-pending"><span>Failed</span>${
              generation.error && html`<small>${generation.error}</small>`
            }</div></div>`
          : // A generation with no image is not necessarily pending: `status` is
            // optional in real data, and a failed or interrupted row keeps the
            // path of a file that was never downloaded. Rendering the <img>
            // anyway gives it src="", which resolves to this page and paints a
            // broken-image icon.
            !imageUrl
            ? html`<div class="card-img"><div class="card-pending"><span>No image</span></div></div>`
            : html`<button class="card-img" onClick=${onOpen} aria-label=${`Open ${label} full size`}>
                <img src=${imageUrl} alt=${label} loading="lazy" decoding="async" />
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

        <${NoteField} value=${reaction?.note ?? ""} onCommit=${onNote} label=${label} />
      </div>
    </article>
  `;
}

/**
 * A note you can type against a generation.
 *
 * Local state owns the text while focused so an incoming poll cannot pull
 * characters out from under you. The subtle half is the way out: committing on
 * blur by comparing the draft against the CURRENT prop meant that if the value
 * changed while you were focused — a second tab, or your own earlier write
 * landing — the two differed by construction and blur committed over it. Tabbing
 * through an empty field could therefore delete someone else's note.
 *
 * So the comparison is against the value as it was WHEN FOCUS BEGAN. If you did
 * not type, nothing is committed no matter what changed underneath.
 *
 * @param {{value: string, onCommit: (note: string) => void, label: string}} props
 */
function NoteField({ value, onCommit, label }) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);
  /** The value at the moment focus began — what "did the user change it?" means. */
  const baselineRef = useRef(value);

  useEffect(() => {
    if (!focusedRef.current) setDraft(value);
  }, [value]);

  return html`
    <label>
      <span class="visually-hidden">Your note on ${label}</span>
      <textarea
        class="note-input"
        rows="1"
        maxlength="2000"
        placeholder="Add a note…"
        value=${draft}
        onFocus=${(/** @type {any} */ e) => {
          focusedRef.current = true;
          baselineRef.current = e.currentTarget.value;
        }}
        onInput=${(/** @type {any} */ e) => setDraft(e.currentTarget.value)}
        onBlur=${(/** @type {any} */ e) => {
          focusedRef.current = false;
          const next = e.currentTarget.value.trim();
          if (next === baselineRef.current.trim()) {
            // Untouched. Re-sync to whatever the truth is now, in case a poll
            // changed it while the field held focus.
            setDraft(value);
            return;
          }
          onCommit(next);
        }}
        onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Escape") {
            e.stopPropagation(); // don't let Escape close a lightbox behind this
            setDraft(baselineRef.current);
            /** @type {HTMLTextAreaElement} */ (e.currentTarget).blur();
          }
        }}
      ></textarea>
    </label>
  `;
}
