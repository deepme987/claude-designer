/**
 * Studio — the review surface for a design session.
 *
 * Root component: owns the poll, the selected room, and the lightbox. Reactions
 * are written optimistically and reconciled by the next poll, so a click never
 * waits on the network and a rejected write visibly springs back.
 */

import { html } from "./html.js";
import { render } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { createProjectFeed, saveReaction } from "./state.js";
import { RoomView } from "./room.js";
import { Lightbox } from "./lightbox.js";
import { count } from "./util.js";

/**
 * The states worth distinguishing, in the words a person would use.
 * @type {Record<string, string>}
 */
const STATUS_TEXT = {
  loading: "connecting",
  live: "live",
  working: "generating",
  stale: "stale",
  unreadable: "no project",
  error: "disconnected",
};

/** Statuses where something is wrong and the banner should explain it. */
const PROBLEM_STATES = new Set(["stale", "unreadable"]);

function App() {
  const [feedState, setFeedState] = useState(
    /** @type {{project: import("./types.js").Project|null, status: string, error: string|null, freshIds: Set<string>}} */ ({
      project: null,
      status: "loading",
      error: null,
      freshIds: new Set(),
    }),
  );
  const [roomId, setRoomId] = useState(/** @type {string|null} */ (readHash()));
  const [lightboxIndex, setLightboxIndex] = useState(/** @type {number|null} */ (null));
  /** Verdicts applied locally but not yet confirmed by a poll. */
  const [pending, setPending] = useState(/** @type {Record<string, import("./types.js").Reaction|null>} */ ({}));
  const [writeError, setWriteError] = useState(/** @type {string|null} */ (null));

  const feed = useMemo(() => createProjectFeed({ onChange: setFeedState }), []);
  /** Latest confirmed reactions, readable from a callback without re-creating it. */
  const reactionsRef = useRef(/** @type {Record<string, any>} */ ({}));
  useEffect(() => {
    feed.start();
    return () => feed.stop();
  }, [feed]);

  // Deep-linking: the room lives in the URL, so a reload keeps your place and a
  // link points at a room. The old page had no URL state at all.
  useEffect(() => {
    const onHash = () => setRoomId(readHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const project = feedState.project;
  const rooms = project?.rooms ?? [];
  const activeRoom = rooms.find((r) => r.id === roomId) ?? rooms[0] ?? null;

  // Merge confirmed reactions with un-acked local ones so the UI never flickers
  // back to the old value between the click and the next poll.
  const reactions = useMemo(() => {
    const merged = { ...(project?.reactions ?? {}) };
    for (const [id, value] of Object.entries(pending)) {
      if (value === null) delete merged[id];
      else merged[id] = value;
    }
    return merged;
  }, [project?.reactions, pending]);

  reactionsRef.current = project?.reactions ?? {};

  const applyReaction = useCallback(
    async (/** @type {string} */ id, /** @type {any} */ patch) => {
      setWriteError(null);

      // Merge over whatever is already pending for this id, not over the
      // render-time `reactions` snapshot. Two handlers can fire in one tick
      // before any re-render — blurring a note field to click Favorite does
      // exactly that — and merging over the snapshot made the second write
      // discard the first, which the user saw as their sentence disappearing.
      setPending((current) => {
        const base = id in current ? (current[id] ?? {}) : (reactionsRef.current[id] ?? {});
        const next = { ...base, updatedAt: new Date().toISOString() };
        if (patch.verdict !== undefined) {
          if (patch.verdict === null) delete next.verdict;
          else next.verdict = patch.verdict;
        }
        if (patch.note !== undefined) {
          if (!patch.note) delete next.note;
          else next.note = patch.note;
        }
        const settled = next.verdict === undefined && next.note === undefined ? null : next;
        return { ...current, [id]: settled };
      });

      try {
        await saveReaction(id, patch);
        feed.refresh();
        // The override is NOT cleared here. Clearing on the write's ack would
        // briefly fall back to the last polled value and make the button spring
        // back — and while data.json is unreadable the server replays its last
        // good payload, whose reactions never contain the new value, so it would
        // spring back and stay there. A separate effect drops the override once
        // a poll actually carries it.
      } catch (err) {
        setPending((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
        setWriteError(/** @type {Error} */ (err).message);
      }
    },
    [feed],
  );

  // Retire an optimistic override once the server's own view agrees with it.
  // Comparing values rather than trusting the write's ack is what makes this
  // correct when the poll is serving a stale document.
  useEffect(() => {
    const confirmed = project?.reactions;
    if (!confirmed) return;
    setPending((current) => {
      let changed = false;
      const next = { ...current };
      for (const [id, local] of Object.entries(current)) {
        const server = confirmed[id];
        const agrees =
          local === null
            ? server === undefined
            : !!server && server.verdict === local.verdict && (server.note ?? "") === (local.note ?? "");
        if (agrees) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [project?.reactions]);

  const onVerdict = useCallback(
    (/** @type {string} */ id, /** @type {any} */ verdict) => applyReaction(id, { verdict }),
    [applyReaction],
  );
  const onNote = useCallback(
    (/** @type {string} */ id, /** @type {string} */ note) => applyReaction(id, { note: note || null }),
    [applyReaction],
  );

  // Close the viewer whenever the room under it changes identity or shrinks past
  // the open index. Leaving it open silently retargets the keyboard verdict keys
  // at a different room's generation at the same ordinal — a misfiled reaction
  // with no visible cause.
  const openRoomId = useRef(/** @type {string|null} */ (null));
  useEffect(() => {
    if (lightboxIndex === null) {
      openRoomId.current = null;
      return;
    }
    if (!activeRoom || lightboxIndex >= activeRoom.generations.length) {
      setLightboxIndex(null);
      return;
    }
    if (openRoomId.current === null) openRoomId.current = activeRoom.id;
    else if (openRoomId.current !== activeRoom.id) setLightboxIndex(null);
  }, [lightboxIndex, activeRoom]);

  if (!project) {
    return html`<div class="app">
      <div class="empty">
        <h2>${feedState.status === "error" ? "Cannot reach the studio server" : "Loading…"}</h2>
        ${feedState.error && html`<p>${feedState.error}</p>`}
      </div>
    </div>`;
  }

  const totalGenerations = rooms.reduce((sum, r) => sum + r.generations.length, 0);

  return html`
    <div class="app">
      <header class="topbar">
        <div class="brand">Design Studio <span>· ${count(rooms.length, "room")}, ${count(totalGenerations, "option")}</span></div>
        <div class="topbar-right">
          ${project.inFlight?.active &&
          html`<span class="card-meta">${count(project.inFlight.count, "job")} running</span>`}
          <span class="livedot" data-state=${feedState.status} title=${feedState.error ?? ""}>
            ${STATUS_TEXT[feedState.status] ?? feedState.status}
          </span>
        </div>
      </header>

      ${rooms.length > 0 &&
      html`<nav class="tabs" role="tablist" aria-label="Rooms">
        ${rooms.map(
          (room) => html`<button
            key=${room.id}
            class="tab"
            role="tab"
            aria-selected=${room.id === activeRoom?.id}
            onClick=${() => {
              window.location.hash = `#/${encodeURIComponent(room.id)}`;
              setRoomId(room.id);
            }}
          >
            ${room.name}
            <span class="badge">${room.generations.length}</span>
            ${countFavorites(room, reactions) > 0 &&
            html`<span class="badge fav">★ ${countFavorites(room, reactions)}</span>`}
          </button>`,
        )}
      </nav>`}

      <main>
        ${PROBLEM_STATES.has(feedState.status) &&
        (rooms.length > 0
          ? // There is real data on screen and it is out of date.
            html`<p class="banner">
              <strong>Showing the last good data.</strong> ${feedState.error}
              ${project.hint && html` ${project.hint}`}
            </p>`
          : // Nothing was ever loaded — do not claim to be showing anything.
            html`<p class="banner">
              <strong>Cannot read this project.</strong> ${feedState.error}
              ${project.hint && html` ${project.hint}`}
            </p>`)}
        ${writeError && html`<p class="banner"><strong>Could not save.</strong> ${writeError}</p>`}

        ${activeRoom
          ? html`<${RoomView}
              key=${activeRoom.id}
              room=${activeRoom}
              reactions=${reactions}
              freshIds=${feedState.freshIds}
              onOpen=${setLightboxIndex}
              onVerdict=${onVerdict}
              onNote=${onNote}
            />`
          : PROBLEM_STATES.has(feedState.status)
            ? null // the banner above already says what is wrong
            : html`<div class="empty">
                <h2>No rooms yet</h2>
                <p>
                  Put photos in <code>original/</code> and ask Claude to catalog them, or add rooms to
                  <code>data.json</code> by hand.
                </p>
              </div>`}
      </main>

      ${lightboxIndex !== null &&
      activeRoom &&
      html`<${Lightbox}
        room=${activeRoom}
        index=${lightboxIndex}
        reactions=${reactions}
        onIndex=${setLightboxIndex}
        onClose=${() => setLightboxIndex(null)}
        onVerdict=${onVerdict}
      />`}
    </div>
  `;
}

/** @param {import("./types.js").Room} room @param {Record<string, any>} reactions */
function countFavorites(room, reactions) {
  return room.generations.filter((g) => reactions[g.id]?.verdict === "favorite").length;
}

/**
 * Room ids come from a file an LLM writes. A `%` is legal in a fragment and
 * survives assignment, then throws URIError out of decodeURIComponent — which,
 * in the state initializer, killed the first render and left a blank page.
 */
function readHash() {
  const match = /^#\/(.+)$/.exec(window.location.hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

const root = document.getElementById("root");
if (root) {
  root.innerHTML = "";
  render(html`<${App} />`, root);
}
