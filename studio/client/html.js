/**
 * htm bound to preact — tagged templates instead of JSX, so there is no build
 * step. The whole client is native ES modules the server hands over as-is.
 *
 * Interpolations are escaped by preact, which closes the injection hole in the
 * page this replaces: that one built HTML by string concatenation and escaped
 * exactly two of its fields, in a document written by an LLM.
 */
import { h } from "preact";
import htm from "htm";

// htm ships types that describe the tag function but not Function.prototype,
// so `bind` is invisible to the checker. The call is correct; the type is thin.
export const html = /** @type {any} */ (htm).bind(h);
