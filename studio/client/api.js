/**
 * The browser's whole view of the server.
 *
 * Every call goes through `request`, so error handling is uniform: the server
 * answers `{error}` with a real status, and that message is written for a person
 * to read. Throwing a plain Error with the server's own text means a screen can
 * show it without translating anything.
 */

/**
 * @param {string} path
 * @param {RequestInit & {json?: unknown}} [options]
 */
async function request(path, options = {}) {
  const { json: body, ...init } = options;
  const res = await fetch(path, {
    ...init,
    headers: body === undefined ? init.headers : { "Content-Type": "application/json", ...init.headers },
    body: body === undefined ? init.body : JSON.stringify(body),
  });
  const text = await res.text();
  const payload = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(payload.error ?? `Request failed (${res.status}).`);
  return payload;
}

export const api = {
  session: () => request("/api/session"),
  connect: (/** @type {string} */ apiKey) => request("/api/session", { method: "POST", json: { apiKey } }),
  disconnect: () => request("/api/session", { method: "DELETE" }),

  projects: () => request("/api/projects"),
  createProject: (/** @type {string} */ name) => request("/api/projects", { method: "POST", json: { name } }),
  project: (/** @type {string} */ id) => request(`/api/projects/${id}`),
  deleteProject: (/** @type {string} */ id) => request(`/api/projects/${id}`, { method: "DELETE" }),

  /** Multipart, so the body is a FormData and Content-Type must be left alone. */
  addRoom: (/** @type {string} */ id, /** @type {FormData} */ form) =>
    request(`/api/projects/${id}/rooms`, { method: "POST", body: form }),

  updateRoom: (/** @type {string} */ id, /** @type {string} */ roomId, /** @type {any} */ patch) =>
    request(`/api/projects/${id}/rooms/${roomId}`, { method: "PATCH", json: patch }),

  generate: (/** @type {string} */ id, /** @type {string} */ roomId, /** @type {any} */ spec) =>
    request(`/api/projects/${id}/rooms/${roomId}/rounds`, { method: "POST", json: spec }),

  setTarget: (/** @type {string} */ id, /** @type {any} */ target) =>
    request(`/api/projects/${id}/target`, { method: "PUT", json: target }),

  react: (/** @type {string} */ id, /** @type {string} */ optionId, /** @type {any} */ patch) =>
    request(`/api/projects/${id}/reactions/${optionId}`, { method: "PUT", json: patch }),
};

/** URL for a stored photo or render. */
export function fileUrl(/** @type {string} */ projectId, /** @type {string|null|undefined} */ rel) {
  if (!rel) return undefined;
  return `/api/projects/${projectId}/files/${rel.split("/").map(encodeURIComponent).join("/")}`;
}
