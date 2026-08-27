/**
 * One room, as a sequence of steps rather than a page with controls on it.
 *
 * The job someone is here for: "my room doesn't work and I can't picture what
 * would fix it — show me options so I can decide what to actually do." That job
 * has an order, and the screen now follows it: say what the room is, get
 * options, decide. Each step explains itself, so nobody has to be told.
 *
 * What this replaces: the room's context (what stays, what to avoid) lived
 * behind a "Room settings" link in the corner, with its own Save button and a
 * toggle that said "Done". Typing something and clicking Done — the obvious move
 * — silently discarded it. Two controls meaning "finish", one of which threw
 * your work away.
 *
 * So there is no Save button here. Fields commit when you leave them, the way
 * every other text field in this app already does, and the panel is part of the
 * page rather than something you open and close.
 */

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { html } from "../html.js";
import { api, fileUrl } from "../api.js";
import { Compare } from "../compare.js";
import { CostNote, DisclaimerFooter } from "../chrome.js";

/**
 * @param {{
 *   project: any, room: any, directions: any[], roomIndex: number, roomCount: number,
 *   onBack: () => void, onChanged: (project: any) => void, onOpenRoom: (roomId: string) => void,
 * }} props
 */
export function RoomScreen({
  project,
  room,
  directions,
  roomIndex,
  roomCount,
  onBack,
  onChanged,
  onOpenRoom,
}) {
  const [picked, setPicked] = useState(/** @type {string[]} */ ([]));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));
  const [zoom, setZoom] = useState(/** @type {any} */ (null));
  const [refining, setRefining] = useState(/** @type {any} */ (null));

  const options = useMemo(
    () =>
      project.options
        .filter((/** @type {any} */ o) => o.roomId === room.id)
        .sort((/** @type {any} */ a, /** @type {any} */ b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [project.options, room.id],
  );
  const generating = options.filter((/** @type {any} */ o) => o.status === "generating").length;
  const settled = options.filter((/** @type {any} */ o) => o.status === "completed");
  const kept = settled.filter((/** @type {any} */ o) => project.reactions[o.id]?.verdict === "favorite");
  const judged = settled.some((/** @type {any} */ o) => project.reactions[o.id]?.verdict);

  async function generate(/** @type {any} */ spec) {
    setBusy(true);
    setError(null);
    try {
      const { project: next } = await api.generate(project.id, room.id, spec);
      onChanged(next);
      setPicked([]);
      setNote("");
      setRefining(null);
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
    } finally {
      setBusy(false);
    }
  }

  async function react(/** @type {string} */ optionId, /** @type {any} */ patch) {
    try {
      const { project: next } = await api.react(project.id, optionId, patch);
      onChanged(next);
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
    }
  }

  async function saveRoom(/** @type {any} */ patch) {
    try {
      const { project: next } = await api.updateRoom(project.id, room.id, patch);
      onChanged(next);
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
    }
  }

  const nextRoom = project.rooms[roomIndex + 1];

  return html`
    <main class="wide room-page">
      <nav class="crumbs">
        <button class="linkish" onClick=${onBack}>← ${project.name}</button>
        <span class="crumb-sep">/</span>
        <span class="crumb-current">${room.name}</span>
        <span class="crumb-count">Room ${roomIndex + 1} of ${roomCount}</span>
      </nav>

      <div class="room-layout">
        <aside>
          <img class="ref" src=${fileUrl(project.id, room.photo)} alt=${`${room.name} as it is now`} />
          <p class="card-meta">Your ${room.roomType} as it is now</p>
        </aside>

        <div class="steps">
          <${Step} n="1" title="Tell it about this room" done=${!!(room.keep || room.avoid)}>
            <p class="step-hint">
              Optional, but it is the difference between a design you could act on and a nice
              picture of someone else's room.
            </p>
            <${AutoField}
              label="Anything staying?"
              placeholder="the standing desk, the bookshelf"
              value=${room.keep ?? ""}
              onCommit=${(/** @type {string} */ v) => saveRoom({ keep: v })}
            />
            <${AutoField}
              label="Anything you never want to see?"
              placeholder="leather, anything grey"
              value=${room.avoid ?? ""}
              onCommit=${(/** @type {string} */ v) => saveRoom({ avoid: v })}
            />
            <${AutoField}
              label="What kind of room is it?"
              placeholder="living room"
              value=${room.roomType ?? ""}
              onCommit=${(/** @type {string} */ v) => v.trim() && saveRoom({ roomType: v })}
            />
          </>

          <${Step} n="2" title=${refining ? "Ask for a change" : "Pick some directions"} done=${settled.length > 0}>
            ${refining
              ? html`<${RefinePanel}
                  option=${refining}
                  busy=${busy}
                  onCancel=${() => setRefining(null)}
                  onSubmit=${(/** @type {string} */ change) => generate({ refineFrom: refining.id, change })}
                />`
              : html`<${DirectionPicker}
                  directions=${directions}
                  picked=${picked}
                  note=${note}
                  busy=${busy}
                  firstTime=${options.length === 0}
                  onToggle=${(/** @type {string} */ id) =>
                    setPicked((current) =>
                      current.includes(id) ? current.filter((d) => d !== id) : [...current, id],
                    )}
                  onNote=${setNote}
                  onGenerate=${() =>
                    generate(picked.length ? { directions: picked, note } : { count: 4, note })}
                />`}
            ${error && html`<p class="error">${error}</p>`}
          </>

          <${Step}
            n="3"
            title="Keep what works"
            done=${kept.length > 0}
            muted=${settled.length === 0 && generating === 0}
          >
            ${generating > 0 &&
            html`<p class="working">
              ${generating} ${generating === 1 ? "design is" : "designs are"} rendering. They appear
              below as they finish — about a minute each.
            </p>`}

            ${settled.length > 0 && !judged &&
            html`<p class="step-hint">
              <strong>Keep</strong> anything you'd live with, <strong>Pass</strong> the rest. Click a
              design to see it big and drag to compare against your real room. Then
              <strong>Refine</strong> a good one to change a single thing.
            </p>`}

            ${options.length === 0 && generating === 0
              ? html`<p class="step-hint">Designs will show up here.</p>`
              : html`<div class="grid">
                  ${options.map(
                    (/** @type {any} */ option) => html`<${OptionCard}
                      key=${option.id}
                      projectId=${project.id}
                      option=${option}
                      reaction=${project.reactions[option.id]}
                      onZoom=${() => option.image && setZoom(option)}
                      onVerdict=${(/** @type {any} */ v) => react(option.id, { verdict: v })}
                      onNote=${(/** @type {string} */ n) => react(option.id, { note: n || null })}
                      onRefine=${() => {
                        setRefining(option);
                        document.querySelector(".steps")?.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}
                    />`,
                  )}
                </div>`}
          </>

          ${kept.length > 0 &&
          html`<div class="done-strip">
            <div>
              <strong>${kept.length} kept for ${room.name}.</strong>
              <span class="card-meta"> Refine them further, or move on.</span>
            </div>
            ${nextRoom
              ? html`<button class="primary" onClick=${() => onOpenRoom(nextRoom.id)}>
                  Next: ${nextRoom.name} →
                </button>`
              : html`<button class="primary" onClick=${onBack}>Back to ${project.name}</button>`}
          </div>`}
        </div>
      </div>

      <${DisclaimerFooter} />

      ${zoom &&
      html`<${Zoom} projectId=${project.id} option=${zoom} room=${room} onClose=${() => setZoom(null)} />`}
    </main>
  `;
}

/**
 * A numbered step. The number and the tick are the whole navigational model:
 * where you are, and what you have already done.
 *
 * @param {any} props
 */
function Step({ n, title, done, muted, children }) {
  return html`
    <section class=${`step${done ? " is-done" : ""}${muted ? " is-muted" : ""}`}>
      <h2><span class="step-n">${done ? "✓" : n}</span>${title}</h2>
      <div class="step-body">${children}</div>
    </section>
  `;
}

/**
 * A field that saves itself.
 *
 * No Save button, because the version with one had a sibling labelled "Done"
 * that discarded everything. Committing on blur is what every other text field
 * in this app already does, so there is one rule instead of two.
 *
 * @param {{label: string, placeholder: string, value: string, onCommit: (value: string) => void}} props
 */
function AutoField({ label, placeholder, value, onCommit }) {
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(false);
  const focused = useRef(false);
  const baseline = useRef(value);

  // Adopt an external change only while the field is not being typed in.
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 1800);
    return () => clearTimeout(t);
  }, [saved]);

  return html`
    <label class="auto-field">
      <span class="auto-label">
        ${label}
        ${saved && html`<span class="saved-flag">saved</span>`}
      </span>
      <input
        value=${draft}
        placeholder=${placeholder}
        onFocus=${(/** @type {any} */ e) => {
          focused.current = true;
          baseline.current = e.currentTarget.value;
        }}
        onInput=${(/** @type {any} */ e) => setDraft(e.currentTarget.value)}
        onBlur=${(/** @type {any} */ e) => {
          focused.current = false;
          const next = e.currentTarget.value.trim();
          if (next === baseline.current.trim()) return;
          onCommit(next);
          setSaved(true);
        }}
        onKeyDown=${(/** @type {any} */ e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  `;
}

/** @param {any} props */
function DirectionPicker({ directions, picked, note, busy, firstTime, onToggle, onNote, onGenerate }) {
  return html`
    <div>
      <p class="step-hint">
        ${firstTime
          ? "Not sure? Take the four assorted ones — it is easier to react to something than to decide up front."
          : "Pick the directions you want to see, or leave it and get four assorted ones."}
      </p>
      <div class="chips">
        ${directions.map(
          (/** @type {any} */ d) => html`<button
            key=${d.id}
            class="chip"
            aria-pressed=${picked.includes(d.id)}
            style=${{ "--chip": d.accent }}
            title=${d.blurb}
            onClick=${() => onToggle(d.id)}
          >
            ${d.name}
          </button>`,
        )}
      </div>
      <input
        class="steer"
        value=${note}
        placeholder="Anything else? “more plants”, “keep it bright”…"
        onInput=${(/** @type {any} */ e) => onNote(e.currentTarget.value)}
      />
      <button class="primary" onClick=${onGenerate} disabled=${busy}>
        ${busy ? "Starting…" : picked.length ? `Generate ${picked.length}` : "Generate 4"}
      </button>
      <${CostNote} count=${picked.length || 4} />
    </div>
  `;
}

/** @param {any} props */
function RefinePanel({ option, busy, onCancel, onSubmit }) {
  const [change, setChange] = useState("");
  return html`
    <div class="refine">
      <p class="step-hint">
        Refining <strong>${option.title}</strong>. It starts from that design rather than your photo,
        so everything you liked stays put. One change at a time lands better than a list.
      </p>
      <input
        class="steer"
        value=${change}
        autofocus
        placeholder="“swap the rug for jute”, “warmer lighting”…"
        onInput=${(/** @type {any} */ e) => setChange(e.currentTarget.value)}
        onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Enter" && change.trim()) onSubmit(change.trim());
        }}
      />
      <div class="row-actions">
        <button class="primary" disabled=${busy || !change.trim()} onClick=${() => onSubmit(change.trim())}>
          ${busy ? "Starting…" : "Refine"}
        </button>
        <button class="linkish" onClick=${onCancel}>Cancel</button>
      </div>
      <${CostNote} count=${1} />
    </div>
  `;
}

/** @param {any} props */
function OptionCard({ projectId, option, reaction, onZoom, onVerdict, onNote, onRefine }) {
  const verdict = reaction?.verdict;
  const [draft, setDraft] = useState(reaction?.note ?? "");

  return html`
    <article class="card" data-verdict=${verdict ?? ""} data-id=${option.id}>
      ${option.status === "generating"
        ? html`<div class="card-img"><div class="card-pending"><div class="spinner"></div><span>Rendering…</span></div></div>`
        : option.status === "failed"
          ? html`<div class="card-img"><div class="card-pending"><span>Didn't render</span><small>${option.error ?? ""}</small></div></div>`
          : html`<button class="card-img" onClick=${onZoom} aria-label=${`Open ${option.title}`}>
              <img src=${fileUrl(projectId, option.image)} alt=${option.title} loading="lazy" decoding="async" />
            </button>`}

      <div class="card-body">
        <h3 class="card-title">${option.title}</h3>
        <p class="card-meta">
          ${option.parentId
            ? `refined from ${option.parentId}`
            : option.title === option.directionName
              ? `round ${option.round}`
              : option.directionName}
        </p>

        ${option.status === "completed" &&
        html`
          <div class="verdicts">
            <button
              class="verdict"
              data-verdict="favorite"
              aria-pressed=${verdict === "favorite"}
              onClick=${() => onVerdict(verdict === "favorite" ? null : "favorite")}
            >
              ★ Keep
            </button>
            <button
              class="verdict"
              data-verdict="pass"
              aria-pressed=${verdict === "pass"}
              onClick=${() => onVerdict(verdict === "pass" ? null : "pass")}
            >
              Pass
            </button>
            <button class="verdict" onClick=${onRefine}>Refine</button>
          </div>
          <textarea
            class="note-input"
            rows="1"
            maxlength="2000"
            placeholder="Note…"
            value=${draft}
            onInput=${(/** @type {any} */ e) => setDraft(e.currentTarget.value)}
            onBlur=${(/** @type {any} */ e) => {
              const next = e.currentTarget.value.trim();
              if (next !== (reaction?.note ?? "").trim()) onNote(next);
            }}
          ></textarea>
        `}
      </div>
    </article>
  `;
}

/** Full-size, with the room's own photo one drag away. @param {any} props */
function Zoom({ projectId, option, room, onClose }) {
  const [compare, setCompare] = useState(false);
  return html`
    <div
      class="lb-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label=${option.title}
      tabindex="-1"
      onClick=${(/** @type {MouseEvent} */ e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
        if (e.key === "Escape") onClose();
      }}
      ref=${(/** @type {HTMLElement|null} */ el) => el?.focus()}
    >
      <div class="lb-bar">
        <h2 class="lb-title">${option.title}</h2>
        <span class="spacer"></span>
        <button class="lb-btn" aria-pressed=${compare} onClick=${() => setCompare((c) => !c)}>
          Before / after
        </button>
        <button class="lb-btn" onClick=${onClose}>Close</button>
      </div>
      <div class="lb-stage">
        ${compare
          ? html`<${Compare}
              before=${fileUrl(projectId, room.photo)}
              after=${fileUrl(projectId, option.image)}
              alt=${option.title}
            />`
          : html`<img src=${fileUrl(projectId, option.image)} alt=${option.title} />`}
      </div>
    </div>
  `;
}
