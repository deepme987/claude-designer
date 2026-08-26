/**
 * Talking to the studio server.
 *
 * The polling loop is the reason this app exists: `data.json` is written by an
 * agent while you watch, and the point is to see options land. The original
 * review page polled correctly and then re-rendered by assigning
 * `main.innerHTML`, which destroyed every open disclosure, every scroll
 * position, and every decoded image every three seconds — you could not finish
 * reading a prompt. Here the poll only produces new state; rendering is
 * reconciled, so open UI stays open.
 *
 * Three things this loop must get right:
 *   - never overlap requests (an abort + in-flight guard)
 *   - never blank the screen on a transient failure (keep the last good payload)
 *   - report "new since last poll" exactly once per generation
 */

const POLL_MS = 3000;

/** @typedef {import("./types.js").Project} Project */

/**
 * @param {{onChange: (state: {project: Project|null, status: string, error: string|null, freshIds: Set<string>}) => void}} opts
 */
export function createProjectFeed({ onChange }) {
  /** @type {Project|null} */
  let project = null;
  /** @type {string|null} */
  let etag = null;
  /** @type {Set<string>} */
  let knownIds = new Set();
  /** @type {Set<string>} */
  let freshIds = new Set();
  /** Suppresses the "new" flash for everything present on the very first load. */
  let primed = false;
  let inFlight = false;
  let stopped = false;
  /** @type {AbortController|null} */
  let controller = null;
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer;
  let status = "loading";
  /** @type {string|null} */
  let error = null;

  function emit() {
    onChange({ project, status, error, freshIds });
  }

  async function tick() {
    if (stopped || inFlight) return;
    inFlight = true;
    controller = new AbortController();
    try {
      const res = await fetch("/api/project", {
        headers: etag ? { "If-None-Match": etag } : undefined,
        signal: controller.signal,
      });

      if (res.status === 304) {
        // Nothing changed. Clear the flash so a card highlights once, not forever.
        if (freshIds.size) {
          freshIds = new Set();
          emit();
        }
        status = "live";
        error = null;
        return;
      }
      if (!res.ok) throw new Error(`server returned ${res.status}`);

      etag = res.headers.get("etag");
      /** @type {Project} */
      const next = await res.json();

      const ids = collectIds(next);
      freshIds = primed ? difference(ids, knownIds) : new Set();
      knownIds = ids;
      primed = true;
      project = next;

      // `ok: false` means the live document is unreadable. That is "stale" only
      // when there is a previous version still on screen; with nothing ever
      // loaded it is a plain error, and calling it stale would imply otherwise.
      status =
        next.ok === false
          ? (next.rooms?.length ?? 0) > 0
            ? "stale" // a previous version is still on screen
            : "unreadable" // the server is fine; the project is not
          : next.inFlight?.active
            ? "working"
            : "live";
      error = next.ok === false ? next.error ?? "data.json is unreadable" : null;
      emit();
    } catch (err) {
      if (/** @type {Error} */ (err).name === "AbortError") return;
      // A genuine transport failure — the server is gone, not the data.
      status = project ? "stale" : "error";
      error = /** @type {Error} */ (err).message;
      emit();
    } finally {
      inFlight = false;
      controller = null;
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    }
  }

  return {
    start() {
      stopped = false;
      void tick();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    },
    /** Force an immediate refresh (after a write, so the UI never lags a click). */
    refresh() {
      clearTimeout(timer);
      controller?.abort();
      inFlight = false;
      void tick();
    },
  };
}

/** @param {Project} project @returns {Set<string>} */
function collectIds(project) {
  const ids = new Set();
  for (const room of project.rooms ?? []) {
    for (const gen of room.generations ?? []) ids.add(gen.id);
  }
  return ids;
}

/** @param {Set<string>} next @param {Set<string>} previous */
function difference(next, previous) {
  const out = new Set();
  for (const id of next) if (!previous.has(id)) out.add(id);
  return out;
}

/**
 * Record a reaction. Optimism is deliberate: the click paints immediately and
 * the server is the source of truth on the next poll, so a failed write shows
 * up as the button springing back rather than a lie that persists.
 *
 * @param {string} generationId
 * @param {{verdict?: "favorite"|"pass"|null, note?: string|null}} patch
 */
export async function saveReaction(generationId, patch) {
  const res = await fetch(`/api/reactions/${encodeURIComponent(generationId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `could not save (${res.status})`);
  }
  return (await res.json()).reaction;
}
