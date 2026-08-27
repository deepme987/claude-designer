/**
 * Claude Designer — the app.
 *
 * Three screens and a hash router. State is deliberately simple: one project is
 * loaded at a time and re-fetched after anything that changes it, plus a poll
 * while a round is running. Generation takes a minute or more, so watching
 * options land is most of the experience.
 */

import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { html } from "./html.js";
import { api } from "./api.js";
import { ExperimentalBadge } from "./chrome.js";
import { Connect } from "./screens/connect.js";
import { Projects } from "./screens/projects.js";
import { ProjectScreen } from "./screens/project.js";

/** Poll only while something is generating; an idle project needs no traffic. */
const POLL_MS = 4000;

function App() {
  const [session, setSession] = useState(/** @type {any} */ (null));
  const [route, setRoute] = useState(readHash());
  const [error, setError] = useState(/** @type {string|null} */ (null));

  useEffect(() => {
    const onHash = () => setRoute(readHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    api
      .session()
      .then(setSession)
      .catch((err) => setError(err.message));
  }, []);

  if (error) {
    return html`<div class="empty"><h2>Cannot reach the server</h2><p>${error}</p></div>`;
  }
  if (!session) return html`<p class="boot">Loading…</p>`;

  if (!session.connected) {
    return html`<${Connect}
      directions=${session.directions}
      onConnected=${(/** @type {any} */ s) => setSession({ ...session, ...s })}
    />`;
  }

  return html`
    <div class="app">
      <header class="topbar">
        <a class="brand" href="#/">Claude Designer</a>
        <${ExperimentalBadge} />
        <div class="topbar-right">
          <span class="card-meta" title="The Comfy account designs are generated on">
            ${session.workspace}
          </span>
          <button
            class="linkish"
            onClick=${async () => {
              await api.disconnect();
              setSession({ connected: false, directions: session.directions });
            }}
          >
            Disconnect
          </button>
        </div>
      </header>
      ${route.projectId
        ? html`<${ProjectScreen}
            key=${route.projectId}
            projectId=${route.projectId}
            roomId=${route.roomId}
            directions=${session.directions}
          />`
        : html`<${Projects} />`}
    </div>
  `;
}

/**
 * Load a project and keep it fresh while a round is running.
 * Shared by the project screen; here so the polling rule lives in one place.
 *
 * @param {string} projectId
 */
export function useProject(projectId) {
  const [project, setProject] = useState(/** @type {any} */ (null));
  const [error, setError] = useState(/** @type {string|null} */ (null));
  const timer = useRef(/** @type {any} */ (null));

  const refresh = useCallback(async () => {
    try {
      const { project: next } = await api.project(projectId);
      setProject(next);
      setError(null);
      return next;
    } catch (err) {
      setError(/** @type {Error} */ (err).message);
      return null;
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll only while something is in flight. An option that never settles would
  // otherwise poll forever, so this stops as soon as nothing is `generating`.
  useEffect(() => {
    const busy = project?.options?.some((/** @type {any} */ o) => o.status === "generating");
    clearTimeout(timer.current);
    if (!busy) return;
    timer.current = setTimeout(() => void refresh(), POLL_MS);
    return () => clearTimeout(timer.current);
  }, [project, refresh]);

  return { project, error, refresh, setProject };
}

function readHash() {
  const match = /^#\/project\/([^/]+)(?:\/room\/([^/]+))?/.exec(window.location.hash);
  if (!match) return { projectId: null, roomId: null };
  const decode = (/** @type {string|undefined} */ v) => {
    if (v === undefined) return null;
    try {
      return decodeURIComponent(v);
    } catch {
      return v; // an id an LLM or a filename produced may not be valid escaping
    }
  };
  return { projectId: decode(match[1]), roomId: decode(match[2]) };
}

const root = document.getElementById("root");
if (root) {
  root.innerHTML = "";
  render(html`<${App} />`, root);
}
