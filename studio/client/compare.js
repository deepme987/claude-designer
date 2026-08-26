/**
 * Drag-to-reveal before/after.
 *
 * Lives in its own module because two surfaces need it — the lightbox and every
 * room section of the portfolio. The portfolio page this replaces had its own
 * copy, and the two drifted: only one of them ever got keyboard support.
 *
 * Ported from the portfolio page, with the two things it was missing: keyboard
 * operation (it was a bare div, so the comparison was mouse-only), and listener
 * cleanup — the original attached mousemove/mouseup to `window` once per slider
 * and never removed them.
 */

import { html } from "./html.js";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";

/** @param {{before: string|undefined, after: string|undefined, alt: string}} props */
export function Compare({ before, after, alt }) {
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
