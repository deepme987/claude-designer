/** The projects list — where someone starts, and comes back to. */

import { useEffect, useState } from "preact/hooks";
import { html } from "../html.js";
import { api, fileUrl } from "../api.js";
import { DisclaimerFooter } from "../chrome.js";

export function Projects() {
  const [projects, setProjects] = useState(/** @type {any[]|null} */ (null));
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));

  useEffect(() => {
    api
      .projects()
      .then((r) => setProjects(r.projects))
      .catch((err) => setError(err.message));
  }, []);

  async function remove(/** @type {any} */ project) {
    // Deleting removes generated images from disk and cannot be undone, so it
    // asks — but only once, and with the name in the question so it is obvious
    // which project is about to go.
    if (!window.confirm(`Delete “${project.name}” and everything in it? This cannot be undone.`)) return;
    try {
      await api.deleteProject(project.id);
      setProjects((current) => (current ?? []).filter((p) => p.id !== project.id));
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
    }
  }

  async function create(/** @type {Event} */ event) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { project } = await api.createProject(name.trim());
      window.location.hash = `#/project/${project.id}`;
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
      setBusy(false);
    }
  }

  return html`
    <main class="narrow">
      <div class="page-head">
        <div>
          <h1>${projects && projects.length === 0 ? "Start your first project" : "Your projects"}</h1>
          <p class="step-hint">
            A project is one home or space. Rooms live inside it, one photo each.
          </p>
        </div>
      </div>

      <form class="new-project" onSubmit=${create}>
        <label class="visually-hidden" for="pname">Project name</label>
        <input
          id="pname"
          value=${name}
          placeholder="Name a project — “The Fillmore”, “Mum's flat”…"
          onInput=${(/** @type {any} */ e) => setName(e.currentTarget.value)}
        />
        <button type="submit" class="primary" disabled=${busy || !name.trim()}>New project</button>
      </form>
      ${error && html`<p class="error">${error}</p>`}

      ${projects === null
        ? html`<p class="card-meta">Loading…</p>`
        : projects.length === 0
          ? html`<div class="guide">
              <strong>What happens next</strong>
              <ol>
                <li>Name the place above — “The Fillmore”, “Mum's flat”, anything.</li>
                <li>Add a photo of each room you want to redesign.</li>
                <li>Open a room and generate. The first four take about a minute.</li>
              </ol>
            </div>`
          : html`<ul class="project-list">
              ${projects.map(
                (p) => html`<li key=${p.id}>
                  <a href=${`#/project/${p.id}`}>
                    <div class="thumbs">
                      ${p.rooms.slice(0, 4).map(
                        (/** @type {any} */ room) =>
                          html`<img key=${room.id} src=${fileUrl(p.id, room.photo)} alt="" loading="lazy" />`,
                      )}
                      ${p.rooms.length === 0 && html`<div class="thumb-empty">no photos yet</div>`}
                    </div>
                    <div class="project-meta">
                      <strong>${p.name}</strong>
                      <span class="card-meta">
                        ${p.rooms.length} ${p.rooms.length === 1 ? "room" : "rooms"} ·
                        ${" "}${p.options.length} ${p.options.length === 1 ? "design" : "designs"}
                      </span>
                    </div>
                  </a>
                  <button
                    class="row-delete"
                    aria-label=${`Delete ${p.name}`}
                    title=${`Delete ${p.name}`}
                    onClick=${() => remove(p)}
                  >
                    ×
                  </button>
                </li>`,
              )}
            </ul>`}
      <${DisclaimerFooter} />
    </main>
  `;
}
