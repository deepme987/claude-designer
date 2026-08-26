/** A room: its reference photo, what is currently in it, and every option tried. */

import { html } from "./html.js";
import { useMemo, useState } from "preact/hooks";
import { Card } from "./card.js";
import { fileUrl, count } from "./util.js";

const FILTERS = /** @type {const} */ ([
  { key: "all", label: "All" },
  { key: "favorite", label: "★ Favorites" },
  { key: "undecided", label: "Undecided" },
  { key: "pass", label: "Passed" },
]);

/**
 * @param {{
 *   room: import("./types.js").Room,
 *   reactions: Record<string, import("./types.js").Reaction>,
 *   freshIds: Set<string>,
 *   onOpen: (index: number) => void,
 *   onVerdict: (id: string, verdict: "favorite"|"pass"|null) => void,
 *   onNote: (id: string, note: string) => void,
 * }} props
 */
export function RoomView({ room, reactions, freshIds, onOpen, onVerdict, onNote }) {
  const [filter, setFilter] = useState("all");

  // Filtering keeps the ORIGINAL index alongside each item, so opening the
  // lightbox from a filtered grid still navigates the room's real sequence.
  const visible = useMemo(() => {
    return room.generations
      .map((generation, index) => ({ generation, index }))
      .filter(({ generation }) => {
        const verdict = reactions[generation.id]?.verdict;
        if (filter === "all") return true;
        if (filter === "undecided") return !verdict;
        return verdict === filter;
      });
  }, [room.generations, reactions, filter]);

  const favorites = room.generations.filter((g) => reactions[g.id]?.verdict === "favorite").length;
  const referenceUrl = fileUrl(room.reference);
  const openQuestions = room.openQuestions ?? [];

  return html`
    <section>
      <div class="room-head">
        ${referenceUrl
          ? html`<figure class="room-ref" style="margin:0">
              <button class="room-ref" onClick=${() => onOpen(-1)} aria-label=${`Open the reference photo of ${room.name} full size`}>
                <img src=${referenceUrl} alt=${`Reference photo of ${room.name}`} decoding="async" />
              </button>
              <figcaption>Reference photo</figcaption>
            </figure>`
          : html`<div></div>`}

        <div>
          <h1 class="room-title">${room.name}</h1>
          ${room.notes && html`<p class="room-notes">${room.notes}</p>`}
          <${CurrentState} state=${room.currentState} />
          ${openQuestions.length > 0 &&
          html`<ul class="open-questions">
            ${openQuestions.map((q) => html`<li key=${q}>${q}</li>`)}
          </ul>`}
        </div>
      </div>

      <div class="toolbar">
        <div class="filters" role="group" aria-label="Filter options">
          ${FILTERS.map(
            (f) => html`<button
              key=${f.key}
              aria-pressed=${filter === f.key}
              onClick=${() => setFilter(f.key)}
            >
              ${f.label}
            </button>`,
          )}
        </div>
        <span class="count">
          ${count(visible.length, "option")}${filter !== "all" ? ` of ${room.generations.length}` : ""}
          ${favorites > 0 ? ` · ${favorites} favorited` : ""}
        </span>
      </div>

      ${visible.length === 0
        ? html`<div class="empty">
            <h2>${room.generations.length === 0 ? "No options yet" : "Nothing matches this filter"}</h2>
            <p>
              ${room.generations.length === 0
                ? html`Options appear here as they finish generating. Ask Claude to run a round for
                    <code>${room.id}</code>.`
                : "Try a different filter."}
            </p>
          </div>`
        : html`<div class="grid">
            ${visible.map(
              ({ generation, index }) => html`<${Card}
                key=${generation.id}
                generation=${generation}
                reaction=${reactions[generation.id]}
                isNew=${freshIds.has(generation.id)}
                onOpen=${() => onOpen(index)}
                onVerdict=${(/** @type {any} */ v) => onVerdict(generation.id, v)}
                onNote=${(/** @type {string} */ n) => onNote(generation.id, n)}
              />`,
            )}
          </div>`}
    </section>
  `;
}

/**
 * The three-bucket read of what is physically in the room. Worth keeping from
 * the original: it separates what cannot change from what exists from what is
 * going away, which is the distinction that actually drives a redesign.
 *
 * @param {{state: Record<string, any>|undefined}} props
 */
function CurrentState({ state }) {
  if (!state) return null;
  const buckets = [
    { kind: "fixed", label: "Fixed", items: state.fixed },
    { kind: "furniture", label: "Furniture", items: state.furniture },
    { kind: "temporary", label: "Temporary", items: state.temporary },
  ].filter((b) => Array.isArray(b.items) && b.items.length > 0);

  const footer = [state.lighting && `Light: ${state.lighting}`, state.view && `View: ${state.view}`]
    .filter(Boolean)
    .join(" · ");

  if (buckets.length === 0 && !footer && !state.summary) return null;

  return html`
    <div>
      ${state.summary && html`<p class="room-notes">${state.summary}</p>`}
      ${buckets.length > 0 &&
      html`<div class="state-grid">
        ${buckets.map(
          (b) => html`<div class="state-col" data-kind=${b.kind} key=${b.kind}>
            <h4>${b.label}</h4>
            <ul>
              ${b.items.map((/** @type {string} */ item) => html`<li key=${item}>${item}</li>`)}
            </ul>
          </div>`,
        )}
      </div>`}
      ${footer && html`<p class="card-meta">${footer}</p>`}
    </div>
  `;
}
