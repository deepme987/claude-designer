/**
 * The full-size viewer.
 *
 * The original had three defects this replaces, all of them the kind you only
 * find by using it:
 *
 *   - Arrow keys from the reference photo skipped a generation, because `idx`
 *     was still 0 from opening the reference and `idx + dir` landed on the
 *     second item. Here the reference is position -1 in one ordered list, so
 *     stepping forward from it lands on the first generation by construction.
 *   - No focus trap and no focus restore. Tab wandered to the page behind the
 *     overlay, and closing dropped you at the top of the document.
 *   - It could not be opened from the keyboard at all: the key handler returned
 *     early unless the lightbox was already open, and the triggers were divs.
 */

import { html } from "./html.js";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { fileUrl } from "./util.js";

/**
 * @param {{
 *   room: import("./types.js").Room,
 *   index: number,
 *   reactions: Record<string, import("./types.js").Reaction>,
 *   onIndex: (next: number | ((prev: number) => number)) => void,
 *   onClose: () => void,
 *   onVerdict: (id: string, verdict: "favorite"|"pass"|null) => void,
 * }} props
 */
export function Lightbox({ room, index, reactions, onIndex, onClose, onVerdict }) {
  const [compare, setCompare] = useState(false);
  const dialogRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const restoreRef = useRef(/** @type {Element|null} */ (null));

  const items = room.generations;
  // -1 is the reference photo, so it is simply the item before the first
  // generation rather than a separate mode with its own navigation rules.
  const atReference = index < 0;
  const current = atReference ? null : items[index];
  const canPrev = index > (room.reference ? -1 : 0);
  const canNext = index < items.length - 1;

  // Navigate from the CURRENT index, not the one captured when this callback was
  // built. Key presses arrive faster than renders, so two arrows inside one
  // render window would otherwise both compute from the same stale index and the
  // second would move from the wrong place.
  const step = useCallback(
    (/** @type {number} */ dir) => {
      const lowest = room.reference ? -1 : 0;
      onIndex((prev) => Math.min(items.length - 1, Math.max(lowest, prev + dir)));
    },
    [items.length, onIndex, room.reference],
  );

  // Focus the dialog on open and put focus back where it came from on close.
  useEffect(() => {
    restoreRef.current = document.activeElement;
    dialogRef.current?.focus();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      if (restoreRef.current instanceof HTMLElement) restoreRef.current.focus();
    };
  }, []);

  useEffect(() => {
    /** @param {KeyboardEvent} event */
    function onKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      } else if (event.key.toLowerCase() === "c" && room.reference && !atReference) {
        event.preventDefault();
        setCompare((on) => !on);
      } else if (event.key.toLowerCase() === "f" && current) {
        event.preventDefault();
        onVerdict(current.id, reactions[current.id]?.verdict === "favorite" ? null : "favorite");
      } else if (event.key.toLowerCase() === "x" && current) {
        event.preventDefault();
        onVerdict(current.id, reactions[current.id]?.verdict === "pass" ? null : "pass");
      } else if (event.key === "Tab") {
        trapFocus(event, dialogRef.current);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [step, onClose, onVerdict, current, reactions, atReference, room.reference]);

  const title = atReference ? `${room.name} — reference photo` : (current?.title ?? current?.id ?? "");
  const verdict = current ? reactions[current.id]?.verdict : undefined;
  const showCompare = compare && !atReference && !!room.reference && !!current?.image;

  return html`
    <div
      class="lb-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label=${title}
      tabindex="-1"
      ref=${dialogRef}
      onClick=${(/** @type {MouseEvent} */ e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="lb-bar">
        <h2 class="lb-title">${title}</h2>
        <span class="lb-pos">
          ${atReference ? "reference" : `${index + 1} of ${items.length}`}
        </span>
        <span class="spacer"></span>
        ${current &&
        html`
          <button
            class="lb-btn"
            data-verdict="favorite"
            aria-pressed=${verdict === "favorite"}
            onClick=${() => onVerdict(current.id, verdict === "favorite" ? null : "favorite")}
          >
            ★ Favorite <kbd>f</kbd>
          </button>
          <button
            class="lb-btn"
            data-verdict="pass"
            aria-pressed=${verdict === "pass"}
            onClick=${() => onVerdict(current.id, verdict === "pass" ? null : "pass")}
          >
            Pass <kbd>x</kbd>
          </button>
        `}
        ${room.reference &&
        !atReference &&
        html`<button class="lb-btn" aria-pressed=${compare} onClick=${() => setCompare((on) => !on)}>
          Compare <kbd>c</kbd>
        </button>`}
        <button class="lb-btn" onClick=${onClose} aria-label="Close viewer">Close <kbd>esc</kbd></button>
      </div>

      <div class="lb-stage">
        ${showCompare
          ? html`<${Compare}
              before=${fileUrl(room.reference)}
              after=${fileUrl(current.image)}
              alt=${title}
            />`
          : html`<img
              src=${fileUrl(atReference ? room.reference : current?.image)}
              alt=${atReference ? `Reference photo of ${room.name}` : title}
              decoding="async"
            />`}
        <button class="lb-nav prev" onClick=${() => step(-1)} disabled=${!canPrev} aria-label="Previous">‹</button>
        <button class="lb-nav next" onClick=${() => step(1)} disabled=${!canNext} aria-label="Next">›</button>
      </div>

      ${current &&
      html`<div class="lb-foot">
        ${current.reasoning && html`<p class="reasoning">${current.reasoning}</p>`}
        ${current.feedback && html`<p class="said">“${current.feedback}”</p>`}
      </div>`}
    </div>
  `;
}

/**
 * Drag-to-reveal before/after.
 *
 * Ported from the portfolio page, with the two things it was missing: keyboard
 * operation (it was a bare div, so the comparison was mouse-only), and listener
 * cleanup — the original attached mousemove/mouseup to `window` once per slider
 * and never removed them.
 *
 * @param {{before: string, after: string, alt: string}} props
 */
function Compare({ before, after, alt }) {
  const [pct, setPct] = useState(50);
  const boxRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const draggingRef = useRef(false);

  const setFromClientX = useCallback((/** @type {number} */ clientX) => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    setPct(Math.min(100, Math.max(0, ((clientX - box.left) / box.width) * 100)));
  }, []);

  useEffect(() => {
    /** @param {PointerEvent} e */
    const move = (e) => {
      if (draggingRef.current) setFromClientX(e.clientX);
    };
    const up = () => {
      draggingRef.current = false;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [setFromClientX]);

  return html`
    <div
      class="compare"
      onPointerDown=${(/** @type {PointerEvent} */ e) => {
        draggingRef.current = true;
        setFromClientX(e.clientX);
      }}
    >
      <div class="compare-inner" ref=${boxRef}>
        <img src=${before} alt=${`Before: ${alt}`} decoding="async" />
        <img
          class="after"
          src=${after}
          alt=${`After: ${alt}`}
          decoding="async"
          style=${{ clipPath: `inset(0 0 0 ${pct}%)` }}
        />
        <span class="compare-label l">Before</span>
        <span class="compare-label r">After</span>
        <button
          class="compare-handle"
          style=${{ left: `${pct}%` }}
          role="slider"
          aria-label="Reveal the redesign"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow=${Math.round(pct)}
          aria-valuetext=${`${Math.round(pct)}% redesign shown`}
          onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
            const delta = e.key === "ArrowLeft" ? -5 : e.key === "ArrowRight" ? 5 : e.key === "Home" ? -100 : e.key === "End" ? 100 : 0;
            if (!delta) return;
            e.preventDefault();
            e.stopPropagation(); // the dialog also listens for arrows
            setPct((p) => Math.min(100, Math.max(0, p + delta)));
          }}
        ></button>
      </div>
    </div>
  `;
}

/**
 * Keep Tab inside the dialog. Without this, tabbing leaves the overlay and
 * lands on the page behind it, which is still scrolled and still clickable.
 *
 * @param {KeyboardEvent} event
 * @param {HTMLElement|null} container
 */
function trapFocus(event, container) {
  if (!container) return;
  const focusable = container.querySelectorAll(
    'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
  );
  if (focusable.length === 0) return;
  const first = /** @type {HTMLElement} */ (focusable[0]);
  const last = /** @type {HTMLElement} */ (focusable[focusable.length - 1]);
  const active = document.activeElement;

  if (event.shiftKey && (active === first || active === container)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}
