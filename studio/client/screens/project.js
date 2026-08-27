/**
 * A project: its rooms, and whichever room is open.
 *
 * Uploading a photo IS creating a room — there is no separate "add room" step,
 * because a room the app has never seen is not something it can do anything with.
 */

import { useState } from "preact/hooks";
import { html } from "../html.js";
import { api, fileUrl } from "../api.js";
import { DisclaimerFooter } from "../chrome.js";
import { useProject } from "../designer.js";
import { RoomScreen } from "./room.js";

/** @param {{projectId: string, roomId: string|null, directions: any[]}} props */
export function ProjectScreen({ projectId, roomId, directions }) {
  const { project, error, refresh, setProject } = useProject(projectId);

  /** Navigating writes the URL; the URL is what decides what renders. */
  const openRoom = (/** @type {string|null} */ id) => {
    window.location.hash = id
      ? `#/project/${encodeURIComponent(projectId)}/room/${encodeURIComponent(id)}`
      : `#/project/${encodeURIComponent(projectId)}`;
    window.scrollTo({ top: 0 });
  };
  const [uploadError, setUploadError] = useState(/** @type {string|null} */ (null));
  const [uploading, setUploading] = useState(false);

  if (error) return html`<main class="narrow"><div class="empty"><h2>${error}</h2></div></main>`;
  if (!project) return html`<main class="narrow"><p class="card-meta">Loading…</p></main>`;

  async function upload(/** @type {FileList|null} */ files) {
    if (!files?.length) return;
    setUploading(true);
    setUploadError(null);
    try {
      // Sequential rather than parallel: each upload allocates a room id from the
      // project it just read, and racing them would collide.
      for (const file of Array.from(files)) {
        const guessed = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
        const form = new FormData();
        form.set("photo", file);
        form.set("roomId", slug(guessed) || `room-${Date.now().toString(36)}`);
        form.set("name", title(guessed) || "Room");
        form.set("roomType", guessRoomType(guessed));
        const { project: next } = await api.addRoom(projectId, form);
        setProject(next);
      }
    } catch (err) {
      setUploadError(/** @type {Error} */ (err).message);
    } finally {
      setUploading(false);
    }
  }

  const roomIndex = project.rooms.findIndex((/** @type {any} */ r) => r.id === roomId);
  const room = roomIndex >= 0 ? project.rooms[roomIndex] : null;
  if (room) {
    return html`<${RoomScreen}
      key=${room.id}
      project=${project}
      room=${room}
      directions=${directions}
      roomIndex=${roomIndex}
      roomCount=${project.rooms.length}
      onBack=${() => openRoom(null)}
      onChanged=${setProject}
      onOpenRoom=${openRoom}
    />`;
  }

  return html`
    <main class="narrow">
      <div class="page-head">
        <h1>${project.name}</h1>
        <a class="linkish" href="#/">All projects</a>
      </div>

      ${project.rooms.length === 0 &&
      html`<div class="guide">
        <strong>Taking a good photo</strong>
        <ol>
          <li>Stand in the doorway and get the whole room in frame.</li>
          <li>Include the windows — the light in the photo becomes the light in the design.</li>
          <li>Don't tidy up first. Clutter gets removed automatically; hiding it just hides the room.</li>
          <li>One photo per room. Name the file after the room and it'll be labelled for you.</li>
        </ol>
      </div>`}

      <label class="dropzone">
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          onChange=${(/** @type {any} */ e) => {
            void upload(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
        <span>${uploading ? "Uploading…" : project.rooms.length ? "Add another room" : "Choose room photos"}</span>
        <small>JPEG, PNG or WebP, up to 25MB each. Pick several at once if you like.</small>
      </label>
      ${uploadError && html`<p class="error">${uploadError}</p>`}

      ${project.rooms.length > 0 &&
      html`<p class="step-hint">Open a room to generate designs for it.</p>
      <ul class="room-list">
        ${project.rooms.map((/** @type {any} */ r) => {
          const done = project.options.filter(
            (/** @type {any} */ o) => o.roomId === r.id && o.status === "completed",
          ).length;
          const running = project.options.filter(
            (/** @type {any} */ o) => o.roomId === r.id && o.status === "generating",
          ).length;
          const favorites = project.options.filter(
            (/** @type {any} */ o) => o.roomId === r.id && project.reactions[o.id]?.verdict === "favorite",
          ).length;
          // Say where the room stands in the words of the next thing to do, not
          // as a count someone has to interpret.
          const status = running
            ? `${running} rendering…`
            : favorites
              ? `★ ${favorites} kept`
              : done
                ? `${done} to look through`
                : "not started";
          return html`<li key=${r.id}>
            <button onClick=${() => openRoom(r.id)}>
              <img src=${fileUrl(project.id, r.photo)} alt="" loading="lazy" />
              <div>
                <strong>${r.name}</strong>
                <span class="card-meta">${status}</span>
              </div>
              <span class="row-go" aria-hidden="true">→</span>
            </button>
          </li>`;
        })}
      </ul>`}
      <${TargetPicker} project=${project} onChanged=${setProject} />
      <${DisclaimerFooter} />
    </main>
  `;
}

/**
 * Where this project's work runs.
 *
 * Comfy Cloud is the default and what almost everyone wants. A dev-platform
 * deployment is the same API on a different host — worth pointing at when you
 * have built one with your own models or nodes, since Comfy Cloud only offers
 * the partner models this app's directions are written against.
 *
 * The billing line is not a detail. On Comfy Cloud the caller's key identifies
 * the workspace that pays. On a deployment, platform-gateway gates spend on the
 * DEPLOYMENT's workspace — so whoever owns it pays, whoever runs it. That is
 * fine when they are the same person and a surprise when they are not.
 *
 * @param {{project: any, onChanged: (p: any) => void}} props
 */
function TargetPicker({ project, onChanged }) {
  const target = project.target ?? { kind: "cloud" };
  const [open, setOpen] = useState(false);
  const [id, setId] = useState(target.kind === "deployment" ? target.id : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));

  async function save(/** @type {any} */ next) {
    setBusy(true);
    setError(null);
    try {
      const { project: updated } = await api.setTarget(project.id, next);
      onChanged(updated);
      setOpen(false);
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="target">
      <span class="card-meta">
        Running on${" "}
        <strong>
          ${target.kind === "deployment" ? `deployment ${target.id}` : "Comfy Cloud"}
        </strong>
      </span>
      <button class="linkish" onClick=${() => setOpen((v) => !v)}>${open ? "Cancel" : "Change"}</button>

      ${open &&
      html`<div class="target-form">
        <p class="step-hint">
          Comfy Cloud is the default. Point this at one of your own dev-platform deployments to use
          your own models or nodes instead.
        </p>
        <form
          class="key-row"
          onSubmit=${(/** @type {any} */ e) => {
            e.preventDefault();
            if (!busy && id.trim()) save({ kind: "deployment", id: id.trim() });
          }}
        >
          <input
            value=${id}
            placeholder="dep-1234abcd-…"
            onInput=${(/** @type {any} */ e) => setId(e.currentTarget.value)}
          />
          <button class="primary" type="submit" disabled=${busy || !id.trim()}>
            ${busy ? "Checking…" : "Use it"}
          </button>
        </form>
        <p class="step-hint">
          Find the id on${" "}
          <a href="https://platform.comfy.org/profile/deployments" target="_blank" rel="noreferrer">
            platform.comfy.org → Deployments
          </a>. Designs run there instead, and${" "}
          <strong>the deployment's owner pays</strong> — not whoever is using this app.
        </p>
        ${target.kind === "deployment" &&
        html`<button class="linkish" onClick=${() => save({ kind: "cloud" })}>
          Go back to Comfy Cloud
        </button>`}
        ${error && html`<p class="error">${error}</p>`}
      </div>`}
    </div>
  `;
}

/** @param {string} value */
function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

/** @param {string} value */
function title(value) {
  return value.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Guess the room type from the filename so the prompt says "living room" rather
 * than "room". Wrong guesses are cheap — the field is editable — and a right one
 * saves a step for the common case where people name photos after rooms.
 *
 * @param {string} name
 */
function guessRoomType(name) {
  const n = name.toLowerCase();
  const known = [
    ["living", "living room"],
    ["lounge", "living room"],
    ["bed", "bedroom"],
    ["kitchen", "kitchen"],
    ["bath", "bathroom"],
    ["office", "home office"],
    ["stud", "study"],
    ["din", "dining room"],
    ["hall", "hallway"],
    ["entry", "entryway"],
    ["nursery", "nursery"],
  ];
  for (const [needle, type] of known) if (n.includes(needle)) return type;
  return "room";
}
