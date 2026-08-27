/**
 * One room: generate options, react to them, refine the good ones.
 *
 * The loop this screen exists for — pick directions, watch them land, keep the
 * ones that work, ask for a change — is the whole product. Everything else is
 * getting a photo to this page.
 */

import { useMemo, useState } from "preact/hooks";
import { html } from "../html.js";
import { api, fileUrl } from "../api.js";
import { Compare } from "../compare.js";
import { CostNote, DisclaimerFooter } from "../chrome.js";

/**
 * @param {{
 *   project: any, room: any, directions: any[],
 *   onBack: () => void, onChanged: (project: any) => void, refresh: () => Promise<any>,
 * }} props
 */
export function RoomScreen({ project, room, directions, onBack, onChanged, refresh }) {
  const [picked, setPicked] = useState(/** @type {string[]} */ ([]));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));
  const [zoom, setZoom] = useState(/** @type {any} */ (null));
  const [refining, setRefining] = useState(/** @type {any} */ (null));
  const [showSettings, setShowSettings] = useState(false);

  const options = useMemo(
    () =>
      project.options
        .filter((/** @type {any} */ o) => o.roomId === room.id)
        .sort((/** @type {any} */ a, /** @type {any} */ b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [project.options, room.id],
  );
  const generating = options.filter((/** @type {any} */ o) => o.status === "generating").length;
  const settled = options.filter((/** @type {any} */ o) => o.status === "completed");
  // The "what now" guidance appears once there is something to judge and
  // disappears the moment the user judges anything — it is scaffolding, not
  // permanent furniture.
  const anyVerdict = settled.some((/** @type {any} */ o) => project.reactions[o.id]?.verdict);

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

  return html`
    <main class="wide">
      <div class="page-head">
        <div>
          <button class="linkish" onClick=${onBack}>← ${project.name}</button>
          <h1>${room.name}</h1>
        </div>
        <button class="linkish" onClick=${() => setShowSettings((s) => !s)}>
          ${showSettings ? "Done" : "Room settings"}
        </button>
      </div>

      ${showSettings &&
      html`<${RoomSettings}
        project=${project}
        room=${room}
        onSaved=${onChanged}
        onClose=${() => setShowSettings(false)}
      />`}

      <div class="room-layout">
        <aside>
          <img class="ref" src=${fileUrl(project.id, room.photo)} alt=${`${room.name} as it is now`} />
          <p class="card-meta">Your ${room.roomType}</p>
          ${room.keep && html`<p class="card-meta">Keeping: ${room.keep}</p>`}
          ${room.avoid && html`<p class="card-meta">Avoiding: ${room.avoid}</p>`}
        </aside>

        <section>
          ${refining
            ? html`<${RefinePanel}
                option=${refining}
                busy=${busy}
                onCancel=${() => setRefining(null)}
                onSubmit=${(/** @type {string} */ change) =>
                  generate({ refineFrom: refining.id, change })}
              />`
            : html`<${DirectionPicker}
                directions=${directions}
                picked=${picked}
                note=${note}
                busy=${busy}
                onToggle=${(/** @type {string} */ id) =>
                  setPicked((current) =>
                    current.includes(id) ? current.filter((d) => d !== id) : [...current, id],
                  )}
                onNote=${setNote}
                onGenerate=${() =>
                  generate(picked.length ? { directions: picked, note } : { count: 4, note })}
              />`}

          ${error && html`<p class="error">${error}</p>`}
          ${generating > 0 &&
          html`<p class="working">
            ${generating} ${generating === 1 ? "design is" : "designs are"} rendering on your Comfy
            account. They appear as they finish — this takes about a minute each.
          </p>`}

          ${settled.length > 0 && !anyVerdict &&
          html`<div class="guide">
            <strong>What now</strong>
            <ol>
              <li><strong>Keep</strong> anything you'd live with. <strong>Pass</strong> the rest — passed designs stay, just dimmed.</li>
              <li>Click a design to see it full size, and drag to compare it against your actual room.</li>
              <li><strong>Refine</strong> a good one to change a single thing without losing the rest.</li>
            </ol>
          </div>`}

          ${options.length === 0 && generating === 0
            ? html`<div class="empty">
                <h2>No designs yet</h2>
                <p>Pick a few directions above, or just hit Generate and see what comes back.</p>
              </div>`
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
                    onRefine=${() => setRefining(option)}
                  />`,
                )}
              </div>`}
        </section>
      </div>

      <${DisclaimerFooter} />

      ${zoom &&
      html`<${Zoom}
        projectId=${project.id}
        option=${zoom}
        room=${room}
        onClose=${() => setZoom(null)}
      />`}
    </main>
  `;
}

/** @param {any} props */
function DirectionPicker({ directions, picked, note, busy, onToggle, onNote, onGenerate }) {
  return html`
    <div class="picker">
      <div class="picker-head">
        <h2>Generate designs</h2>
        <span class="card-meta">
          ${picked.length === 0 ? "four assorted directions" : `${picked.length} selected`}
        </span>
      </div>
      <p class="step-hint">
        Pick the directions you're curious about, or take the four assorted ones — it's usually
        faster to react to something than to decide up front.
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
    <div class="picker refine">
      <div class="picker-head">
        <h2>Refine “${option.title}”</h2>
        <button class="linkish" onClick=${onCancel}>Cancel</button>
      </div>
      <p class="card-meta">
        Starts from this design rather than your photo, so everything you liked stays put. Change
        one thing at a time — “swap the rug for jute” lands better than a list.
      </p>
      <input
        class="steer"
        value=${change}
        autofocus
        placeholder="What should change? “swap the rug for jute”, “warmer lighting”…"
        onInput=${(/** @type {any} */ e) => setChange(e.currentTarget.value)}
        onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Enter" && change.trim()) onSubmit(change.trim());
        }}
      />
      <button class="primary" disabled=${busy || !change.trim()} onClick=${() => onSubmit(change.trim())}>
        ${busy ? "Starting…" : "Refine"}
      </button>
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
            : // The title IS the direction name for a first-round option, so
              // repeating it says nothing. Show which round it came from instead.
              option.title === option.directionName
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

/** What the model must keep, and what it must never suggest. @param {any} props */
function RoomSettings({ project, room, onSaved, onClose }) {
  const [name, setName] = useState(room.name);
  const [roomType, setRoomType] = useState(room.roomType);
  const [keep, setKeep] = useState(room.keep ?? "");
  const [avoid, setAvoid] = useState(room.avoid ?? "");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      const { project: next } = await api.updateRoom(project.id, room.id, { name, roomType, keep, avoid });
      onSaved(next);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="settings">
      <label>Room name<input value=${name} onInput=${(/** @type {any} */ e) => setName(e.currentTarget.value)} /></label>
      <label>
        What kind of room
        <input
          value=${roomType}
          placeholder="living room"
          onInput=${(/** @type {any} */ e) => setRoomType(e.currentTarget.value)}
        />
      </label>
      <label>
        Keep these things
        <input
          value=${keep}
          placeholder="the standing desk, the bookshelf"
          onInput=${(/** @type {any} */ e) => setKeep(e.currentTarget.value)}
        />
      </label>
      <label>
        Never suggest
        <input
          value=${avoid}
          placeholder="leather, anything grey"
          onInput=${(/** @type {any} */ e) => setAvoid(e.currentTarget.value)}
        />
      </label>
      <button class="primary" onClick=${save} disabled=${busy}>${busy ? "Saving…" : "Save"}</button>
    </div>
  `;
}
