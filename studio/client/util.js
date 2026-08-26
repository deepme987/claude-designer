/** Small helpers shared by the views. */

/**
 * Turn a project-relative path from data.json into a URL the server will serve.
 * Returns undefined for a missing path so callers can decide, rather than
 * emitting `src="undefined"` and drawing a broken-image icon.
 *
 * @param {string|undefined|null} relPath
 * @returns {string|undefined}
 */
export function fileUrl(relPath) {
  if (!relPath) return undefined;
  if (/^https?:\/\//i.test(relPath)) return relPath; // older projects stored absolute URLs
  return `/files/${relPath.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * Format a timestamp for display. The corpus carries at least two ISO shapes
 * (with and without milliseconds, sometimes without a zone), so anything
 * unparseable is shown verbatim rather than as "Invalid Date".
 *
 * @param {string|undefined} value
 */
export function formatTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** @param {number} n @param {string} singular @param {string} [plural] */
export function count(n, singular, plural = `${singular}s`) {
  return `${n} ${n === 1 ? singular : plural}`;
}
