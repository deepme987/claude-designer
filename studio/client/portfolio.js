/**
 * The portfolio — the surface you show the client.
 *
 * Studio (`/`) is the working surface: it polls, it is full of ids and prompts,
 * and it is for you. This is the finished document, and every word on it either
 * came out of `portfolio.json` or is a fact from `data.json`. Nothing is
 * authored here.
 *
 * That is the whole point. The page this replaces was ~65% hand-written prose
 * interleaved with markup, and drifted from the data three ways at once: a room
 * in the walk had a node in the concept flow and no section anywhere, a
 * filmstrip caption presented a rejected option as a liked direction, and the
 * deployed copy silently rendered stills because its video directory was empty.
 * Here the walk is iterated (so a room cannot be dropped), quotes are printed
 * verbatim or not at all (so a caption cannot be invented), and a `<video>` is
 * emitted only for a file `scanMedia` found on disk (so there is nothing to
 * fall back from).
 *
 * Deliberately NOT ported from that page: auto-scrolling on video `ended`,
 * resetting `currentTime` when a section re-enters the viewport, spacebar
 * slideshow navigation, the media fallback chains, and the ambient audio. The
 * first two together made scrolling backwards hostile; the third fought the
 * scroll wheel; the last two existed only because it guessed at file paths.
 */

import { html } from "./html.js";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Compare } from "./compare.js";
import { count, fileUrl } from "./util.js";

/** @typedef {import("../lib/portfolio.js").PortfolioConfigured} PortfolioConfigured */
/** @typedef {import("../lib/portfolio.js").PortfolioSection} PortfolioSection */

/** A room with no theme still needs a colour; the neutral token is it. */
const NO_TINT = "var(--ink-3)";

/** @param {PortfolioSection} room */
const tintOf = (room) => room.theme?.color ?? NO_TINT;

// ---- root -------------------------------------------------------------------

function Portfolio() {
  const [state, setState] = useState(
    /** @type {{status: "loading"} | {status: "error", error: string} | {status: "ready", data: any}} */ ({
      status: "loading",
    }),
  );

  useEffect(() => {
    let cancelled = false;
    // One fetch, no polling. This is a document you show someone, not a live
    // view of a session — studio is where you watch options land.
    fetch("/api/portfolio")
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error ?? `server returned ${res.status}`);
        return body;
      })
      .then(
        (data) => {
          if (!cancelled) setState({ status: "ready", data });
        },
        (err) => {
          if (!cancelled) setState({ status: "error", error: err.message });
        },
      );
    return () => {
      cancelled = true;
    };
  }, []);

  const title = state.status === "ready" && state.data.configured ? state.data.title : null;
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  if (state.status === "loading") {
    return html`<div class="pf-state"><h1>Loading…</h1></div>`;
  }
  if (state.status === "error") {
    return html`<div class="pf-state">
      <h1>Cannot read this project</h1>
      <p>${state.error}</p>
    </div>`;
  }
  if (!state.data.configured) {
    return html`<${Unconfigured} reason=${state.data.reason} />`;
  }
  return html`<${Page} data=${state.data} />`;
}

/**
 * No portfolio.json, or an unparseable one. Both arrive as `configured: false`,
 * and both want the same answer: here is the command that starts one. Rendering
 * a half-page with empty sections would be worse than saying nothing.
 *
 * @param {{reason: string}} props
 */
function Unconfigured({ reason }) {
  return html`
    <div class="pf-state">
      <h1>No portfolio yet</h1>
      <p>${reason}</p>
      <p>
        The portfolio is described by a <code>portfolio.json</code> beside <code>data.json</code>: the order someone
        walks the home, a theme and palette per room, and the prose. Scaffold one from what this project already
        knows:
      </p>
      <pre>designer portfolio init</pre>
      <p>
        That fills in the walk order, every room id, a guessed final per room and a filmstrip seeded from what you
        favourited in studio, and leaves the prose fields empty — then prints what still needs writing.
      </p>
    </div>
  `;
}

/** @param {{data: PortfolioConfigured}} props */
function Page({ data }) {
  const shopping = data.walk.filter((room) => room.shopping.length > 0);

  return html`
    <main class="pf">
      <${Hero} title=${data.title} eyebrow=${data.eyebrow} subtitle=${data.subtitle} hero=${data.hero} />
      <${Concept} copy=${data.copy.concept} walk=${data.walk} />
      <${Canvas} copy=${data.copy.canvas} walk=${data.walk} />
      <${Exploration} copy=${data.copy.exploration} totals=${data.totals} filmstrip=${data.filmstrip} />

      ${data.walk.flatMap((room, index) => [
        html`<hr key=${`rule-${room.id}`} class="pf-divider" />`,
        html`<${RoomSection} key=${room.id} room=${room} index=${index} />`,
      ])}

      <${Journey} copy=${data.copy.journey} walk=${data.walk} />
      ${shopping.length > 0 && html`<${Shopping} copy=${data.copy.shopping} rooms=${shopping} />`}

      <footer class="pf-footer">${data.title}</footer>
    </main>
    <${GapsPanel} gaps=${data.gaps} />
  `;
}

// ---- sections ---------------------------------------------------------------

/**
 * The hero.
 *
 * `hero.video` is a path only when the file is on disk — `scanMedia` dropped
 * everything declared-but-missing before `buildPortfolio` ever saw it. So there
 * is deliberately no `onError`, no hidden `<img>` twin behind the video, and no
 * readyState timeout. That machinery existed on the old page because it guessed
 * at paths, and it is what let a videoless deploy look fine while showing
 * nothing.
 *
 * @param {{title: string, eyebrow: string, subtitle: string, hero: {video: string|null, poster: string|null}}} props
 */
function Hero({ title, eyebrow, subtitle, hero }) {
  const poster = fileUrl(hero.poster);
  const video = fileUrl(hero.video);

  return html`
    <header class="pf-hero">
      <div class="pf-hero-media">
        ${video
          ? html`<video src=${video} poster=${poster} autoplay muted loop playsinline />`
          : poster && html`<img src=${poster} alt="" decoding="async" />`}
      </div>
      <div class="pf-hero-scrim"></div>
      <div class="pf-hero-content">
        ${eyebrow && html`<p class="pf-eyebrow">${eyebrow}</p>`}
        <h1 class="pf-hero-title">${title}</h1>
        ${subtitle && html`<p class="pf-hero-subtitle">${subtitle}</p>`}
      </div>
    </header>
  `;
}

/** @param {{copy: any, walk: PortfolioSection[]}} props */
function Concept({ copy, walk }) {
  return html`
    <${Section} id="concept">
      <${Head} id="concept-title" copy=${copy} centred />
      <ol class="pf-flow">
        ${walk.flatMap((room, index) => {
          const node = html`<li key=${room.id} class="pf-flow-node" style=${{ "--pf-tint": tintOf(room) }}>
            <span class="pf-flow-dot"></span>
            <span class="pf-flow-name">${room.name}</span>
            ${room.theme && html`<span class="pf-flow-theme">${room.theme.label}</span>`}
          </li>`;
          if (index === 0) return [node];
          // The connector is one room's colour becoming the next one's, so the
          // palette itself carries the sequence.
          return [
            html`<li
              key=${`line-${room.id}`}
              class="pf-flow-line"
              aria-hidden="true"
              style=${{ "--pf-from": tintOf(walk[index - 1]), "--pf-to": tintOf(room) }}
            ></li>`,
            node,
          ];
        })}
      </ol>
    <//>
  `;
}

/**
 * Every room's "before" photo.
 *
 * Iterating `walk` is the fix for the defect that motivated this rebuild: the
 * old page listed these by hand and left one out. A room with no reference
 * photo still gets a tile that says so, because a missing room is worse than a
 * visible gap.
 *
 * @param {{copy: any, walk: PortfolioSection[]}} props
 */
function Canvas({ copy, walk }) {
  return html`
    <${Section} id="canvas">
      <${Head} id="canvas-title" copy=${copy} />
      <ul class="pf-canvas-grid">
        ${walk.map(
          (room) => html`<li key=${room.id} class="pf-tile" data-room=${room.id}>
            ${room.before
              ? html`<img
                    src=${fileUrl(room.before)}
                    alt=${`${room.name} before the redesign`}
                    loading="lazy"
                    decoding="async"
                  />
                  <span class="pf-tile-label">${room.name}</span>`
              : html`<p class="pf-tile-missing">${room.name}<br />no reference photo</p>`}
          </li>`,
        )}
      </ul>
    <//>
  `;
}

/**
 * The exploration: how many options it took, and a sample of them.
 *
 * The count is the real one out of `totals`, not a round number in prose. Each
 * caption is the client's own words — a note written while reviewing, else the
 * recorded feedback — printed verbatim, with no quotation marks added around
 * it. Where there are no words there is no caption. The page this replaces
 * paraphrased them into captions and got one backwards, presenting a rejected
 * bedroom as a liked direction.
 *
 * @param {{copy: any, totals: {rooms: number, generations: number}, filmstrip: any[]}} props
 */
function Exploration({ copy, totals, filmstrip }) {
  return html`
    <${Section} id="exploration" className="is-wide is-dark">
      <div class="pf-inset">
        <${Head}
          id="exploration-title"
          copy=${copy}
          eyebrow=${`${count(totals.generations, "option")} across ${count(totals.rooms, "room")}`}
        />
      </div>
      ${filmstrip.length > 0 &&
      html`<div class="pf-strip-wrap">
        <ul class="pf-strip" tabindex="0" aria-label="Explorations">
          ${filmstrip.map(
            (item) => html`<li key=${item.id} class="pf-strip-item" data-id=${item.id}>
              <img src=${fileUrl(item.image)} alt=${item.title} loading="lazy" decoding="async" />
              <span class="pf-strip-id">${item.id}</span>
              ${item.quote && html`<blockquote class="pf-strip-quote">${item.quote}</blockquote>`}
            </li>`,
          )}
        </ul>
        ${filmstrip.length > 1 && html`<p class="pf-strip-hint">Scroll to explore →</p>`}
      </div>`}
    <//>
  `;
}

/**
 * One room.
 *
 * Two treatments, and the choice is not made here: `buildPortfolio` derives it
 * from one rule (a final AND a palette). "full" adds the video, the palette and
 * the pieces; "brief" is the narrative and the comparison. There is no third
 * tier — the old page had three ad-hoc ones, which is how a room ended up with
 * no section at all.
 *
 * @param {{room: PortfolioSection, index: number}} props
 */
function RoomSection({ room, index }) {
  const full = room.treatment === "full";
  const video = fileUrl(room.video?.file);

  return html`
    <${Section}
      id=${room.id}
      labelledBy=${`room-${room.id}`}
      style=${{ "--pf-tint": tintOf(room) }}
      data-room=${room.id}
      data-treatment=${room.treatment}
    >
      <p class="pf-room-number">Room ${String(index + 1).padStart(2, "0")}</p>
      <h2 class="pf-room-title" id=${`room-${room.id}`}>${room.name}</h2>
      ${room.theme && html`<p class="pf-room-theme">${room.theme.label}</p>`}
      ${room.narrative && html`<p class="pf-body">${room.narrative}</p>`}

      <${BeforeAfter} room=${room} />

      ${full &&
      video &&
      html`<div class="pf-room-media pf-video">
        <video
          src=${video}
          poster=${fileUrl(room.after)}
          controls
          muted
          loop
          playsinline
          preload="metadata"
        ></video>
      </div>`}

      ${full &&
      room.palette.length > 0 &&
      html`<ul class="pf-palette" aria-label=${`${room.name} palette`}>
        ${room.palette.map(
          (swatch) => html`<li key=${swatch.hex + swatch.name} class="pf-swatch">
            <span class="pf-swatch-chip" style=${{ background: swatch.hex }}></span>
            <span class="pf-swatch-name">${swatch.name}</span>
          </li>`,
        )}
      </ul>`}

      ${full &&
      room.pieces.length > 0 &&
      html`<ul class="pf-pieces">
        ${room.pieces.map(
          (piece) => html`<li key=${piece.name} class="pf-piece">
            ${piece.icon && html`<div class="pf-piece-icon" aria-hidden="true">${piece.icon}</div>`}
            <p class="pf-piece-name">${piece.name}</p>
            ${piece.detail && html`<p class="pf-piece-detail">${piece.detail}</p>`}
          </li>`,
        )}
      </ul>`}
    <//>
  `;
}

/**
 * The comparison, in the one shape the data supports.
 *
 * A room can legitimately arrive with only one of the two images: `before` is
 * null when the room has no reference photo, and `after` is null when no final
 * has been chosen (which a "full" room can still be, since the treatment rule
 * looks at the final's existence, not at whether it has an image). Neither is
 * an error, and neither is a slider.
 *
 * @param {{room: PortfolioSection}} props
 */
function BeforeAfter({ room }) {
  const before = fileUrl(room.before);
  const after = fileUrl(room.after);

  if (before && after) {
    return html`<div class="pf-room-media pf-ba">
      <${Compare} before=${before} after=${after} alt=${room.name} />
    </div>`;
  }

  const only = after ?? before;
  if (!only) return null;
  return html`<figure class="pf-room-media">
    <div class="pf-still">
      <img
        src=${only}
        alt=${after ? `${room.name} redesigned` : `${room.name} before the redesign`}
        loading="lazy"
        decoding="async"
      />
    </div>
    <figcaption class="pf-caption">${after ? (room.finalTitle ?? "Final design") : "Reference photo"}</figcaption>
  </figure>`;
}

/** @param {{copy: any, walk: PortfolioSection[]}} props */
function Journey({ copy, walk }) {
  // Built from the real theme colours, so the bar cannot drift from the rooms
  // it summarises.
  const spectrum =
    walk.length > 1
      ? `linear-gradient(90deg, ${walk
          .map((room, i) => `${tintOf(room)} ${Math.round((i / (walk.length - 1)) * 100)}%`)
          .join(", ")})`
      : tintOf(walk[0] ?? /** @type {any} */ ({}));

  return html`
    <${Section} id="journey">
      <${Head} id="journey-title" copy=${copy} centred />
      <ul class="pf-journey">
        ${walk.map(
          (room) => html`<li key=${room.id} class="pf-journey-card" data-room=${room.id}>
            ${room.after
              ? html`<img
                    src=${fileUrl(room.after)}
                    alt=${`${room.name} redesigned`}
                    loading="lazy"
                    decoding="async"
                  />
                  <span class="pf-journey-label">
                    <span class="pf-journey-room">${room.name}</span>
                    ${room.theme && html`<span class="pf-journey-theme">${room.theme.label}</span>`}
                  </span>`
              : html`<p class="pf-tile-missing">${room.name}<br />no final design yet</p>`}
          </li>`,
        )}
      </ul>
      ${walk.length > 0 && html`<div class="pf-spectrum" style=${{ background: spectrum }} aria-hidden="true"></div>`}
      ${copy?.tagline && html`<p class="pf-tagline">${copy.tagline}</p>`}
    <//>
  `;
}

/**
 * One accordion per room that has anything to buy.
 *
 * Native `<details>`: keyboard-operable, findable by the browser's own in-page
 * search, and printable, all for free. The accordion this replaces animated
 * `max-height` to a hardcoded 600px, which silently clipped the longest list.
 *
 * @param {{copy: any, rooms: PortfolioSection[]}} props
 */
function Shopping({ copy, rooms }) {
  return html`
    <${Section} id="shopping">
      <${Head} id="shopping-title" copy=${copy} fallbackTitle="Shopping List" centred />
      <div class="pf-shop">
        ${rooms.map(
          (room, index) => html`<details
            key=${room.id}
            class="pf-shop-item"
            open=${index === 0}
            style=${{ "--pf-tint": tintOf(room) }}
          >
            <summary>
              <span class="pf-shop-dot" aria-hidden="true"></span>
              <span class="pf-shop-room">${room.name}</span>
              <span class="pf-shop-count">${count(room.shopping.length, "item")}</span>
            </summary>
            <ul class="pf-shop-list">
              ${room.shopping.map(
                (item, i) => html`<li key=${`${room.id}-${i}`}>
                  ${item.text}${item.ordered && html`<span class="pf-ordered">Ordered</span>`}
                </li>`,
              )}
            </ul>
          </details>`,
        )}
      </div>
    <//>
  `;
}

/**
 * What the portfolio cannot honestly render, from `buildPortfolio`'s `gaps`.
 *
 * Localhost only and dismissible, because this page is meant to be shown to a
 * client and a list of your own unfinished work is not part of the document.
 * It is also hidden in print. Deliberately NOT rendered into the page body for
 * the same reason.
 *
 * @param {{gaps: string[]}} props
 */
function GapsPanel({ gaps }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed || gaps.length === 0 || !isLocalhost()) return null;

  return html`
    <aside class="pf-gaps" aria-label="Authoring notes">
      <button class="pf-gaps-close" onClick=${() => setDismissed(true)} aria-label="Dismiss authoring notes">×</button>
      <h2>${count(gaps.length, "gap")}</h2>
      <ul>
        ${gaps.map((gap) => html`<li key=${gap}>${gap}</li>`)}
      </ul>
    </aside>
  `;
}

// ---- shared pieces ----------------------------------------------------------

/**
 * A section heading. The title comes from `portfolio.json`; `fallbackTitle` is
 * only ever a functional label for a section the schema has no copy slot for.
 * Nothing here invents a sentence.
 *
 * @param {{id: string, copy: any, eyebrow?: string, fallbackTitle?: string, centred?: boolean}} props
 */
function Head({ id, copy, eyebrow, fallbackTitle, centred }) {
  const title = copy?.title || fallbackTitle;
  if (!title && !copy?.body && !eyebrow) return null;
  return html`
    <div class=${`pf-head${centred ? " is-centred" : ""}`}>
      ${eyebrow && html`<p class="pf-eyebrow">${eyebrow}</p>`}
      ${title && html`<h2 class="pf-title" id=${id}>${title}</h2>`}
      ${copy?.body && html`<p class="pf-body">${copy.body}</p>`}
    </div>
  `;
}

/**
 * A revealed section.
 *
 * @param {{id?: string, className?: string, labelledBy?: string, style?: any, children: any}} props
 */
function Section({ id, className = "", labelledBy, style, children, ...rest }) {
  const ref = useReveal();
  return html`<section
    id=${id}
    ref=${ref}
    class=${`pf-section pf-reveal ${className}`.trim()}
    aria-labelledby=${labelledBy}
    style=${style}
    ...${rest}
  >
    ${children}
  </section>`;
}

/**
 * Reveal on scroll.
 *
 * Cheap and correct, so it survived the cut. Three things it does that the
 * original did not: it unobserves after the first reveal (re-hiding content you
 * scroll back to is hostile), it disconnects on unmount, and it degrades to
 * "everything visible" where `IntersectionObserver` is missing rather than
 * leaving a page of `opacity: 0`.
 *
 * The reduced-motion gate is entirely in CSS — `.pf-reveal` is already opaque
 * and untranslated under `prefers-reduced-motion`, so this observer just adds a
 * class that changes nothing. Do not add a matchMedia check here; a media query
 * that changes mid-session would leave this out of step with the stylesheet.
 */
function useReveal() {
  const ref = useRef(/** @type {HTMLElement|null} */ (null));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver !== "function") {
      el.classList.add("is-in");
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-in");
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/** The gaps panel is for whoever is authoring, and they are the one on loopback. */
function isLocalhost() {
  return ["localhost", "127.0.0.1", "[::1]", "::1", ""].includes(window.location.hostname);
}

const root = document.getElementById("root");
if (root) {
  root.innerHTML = "";
  render(html`<${Portfolio} />`, root);
}
