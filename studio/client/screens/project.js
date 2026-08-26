/**
 * A project: its rooms, and whichever room is open.
 *
 * Uploading a photo IS creating a room — there is no separate "add room" step,
 * because a room the app has never seen is not something it can do anything with.
 */

import { useState } from "preact/hooks";
import { html } from "../html.js";
import { api, fileUrl } from "../api.js";
import { useProject } from "../designer.js";
import { RoomScreen } from "./room.js";

/** @param {{projectId: string, directions: any[]}} props */
export function ProjectScreen({ projectId, directions }) {
  const { project, error, refresh, setProject } = useProject(projectId);
  const [openRoom, setOpenRoom] = useState(/** @type {string|null} */ (null));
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

  const room = project.rooms.find((/** @type {any} */ r) => r.id === openRoom);
  if (room) {
    return html`<${RoomScreen}
      project=${project}
      room=${room}
      directions=${directions}
      onBack=${() => setOpenRoom(null)}
      onChanged=${setProject}
      refresh=${refresh}
    />`;
  }

  return html`
    <main class="narrow">
      <div class="page-head">
        <h1>${project.name}</h1>
        <a class="linkish" href="#/">All projects</a>
      </div>

      ${project.rooms.length === 0 &&
      html`<div class="empty">
        <h2>Add a room</h2>
        <p>Stand in the doorway and photograph the whole room. Don't tidy first — the mess is data.</p>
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
        <span>${uploading ? "Uploading…" : "Add room photos"}</span>
        <small>JPEG, PNG or WebP, up to 25MB each. One photo per room.</small>
      </label>
      ${uploadError && html`<p class="error">${uploadError}</p>`}

      ${project.rooms.length > 0 &&
      html`<ul class="room-list">
        ${project.rooms.map((/** @type {any} */ r) => {
          const done = project.options.filter(
            (/** @type {any} */ o) => o.roomId === r.id && o.status === "completed",
          ).length;
          const favorites = project.options.filter(
            (/** @type {any} */ o) => o.roomId === r.id && project.reactions[o.id]?.verdict === "favorite",
          ).length;
          return html`<li key=${r.id}>
            <button onClick=${() => setOpenRoom(r.id)}>
              <img src=${fileUrl(project.id, r.photo)} alt="" loading="lazy" />
              <div>
                <strong>${r.name}</strong>
                <span class="card-meta">
                  ${done === 0 ? "no designs yet" : `${done} ${done === 1 ? "design" : "designs"}`}
                  ${favorites > 0 ? ` · ★ ${favorites}` : ""}
                </span>
              </div>
            </button>
          </li>`;
        })}
      </ul>`}
    </main>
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
