import { test, expect } from "@playwright/test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  buildPortfolioFixture,
  destroyFixture,
  writePortfolioConfig,
  FIXTURE_DIR,
  PORTFOLIO_CONFIG,
} from "./fixture.js";
import { startStudio } from "../index.js";

/** @type {{url: string, close: () => Promise<void>}} */
let studio;

test.beforeAll(async () => {
  await buildPortfolioFixture();
  studio = await startStudio({ project: FIXTURE_DIR, port: 4322 });
});

test.afterAll(async () => {
  await studio?.close();
  await destroyFixture();
});

test.beforeEach(async () => {
  // Restored every time so the "no portfolio.json" test can delete it without
  // stranding everything that runs after it.
  await writePortfolioConfig();
  await rm(join(FIXTURE_DIR, "reactions.json"), { force: true });
});

const WALK = PORTFOLIO_CONFIG.walk;

/** Write the reactions sidecar directly, as the CLI or a hand edit would. */
async function writeReactions(/** @type {Record<string, unknown>} */ reactions) {
  await writeFile(join(FIXTURE_DIR, "reactions.json"), JSON.stringify({ version: 1, reactions }, null, 2));
}

test.describe("the document", () => {
  test("leads with the hero from the config", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.getByRole("heading", { name: "The Fillmore Apartment", level: 1 })).toBeVisible();
    await expect(page.getByText("Interior Design")).toBeVisible();
    await expect(page.getByText("Three rooms, one continuous idea.")).toBeVisible();
    await expect(page).toHaveTitle("The Fillmore Apartment");
  });

  test("renders the authored prose for each section", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.getByText("One material runs through every room.")).toBeVisible();
    await expect(page.getByText("What we started with.")).toBeVisible();
    await expect(page.getByText("One home, start to finish.")).toBeVisible();
  });

  test("states the real generation count rather than a round number", async ({ page }) => {
    // Derived from the fixture, not hardcoded: the count is the whole point of
    // the assertion, and a literal silently becomes wrong the moment the fixture
    // grows a room.
    const data = JSON.parse(await readFile(join(FIXTURE_DIR, "data.json"), "utf-8"));
    const rooms = data.rooms.length;
    const options = data.rooms.reduce((/** @type {number} */ n, /** @type {any} */ r) => n + r.generations.length, 0);

    await page.goto("/portfolio");
    await expect(page.locator("#exploration")).toContainText(`${options} options across ${rooms} rooms`);
  });
});

test.describe("every room in the walk", () => {
  // THE regression. The page this replaces listed the canvas by hand and left a
  // room out, so it had a node in the concept flow and no section anywhere.
  test("appears in the canvas, with no exceptions", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.locator(".pf-canvas-grid > li")).toHaveCount(WALK.length);
    for (const id of WALK) {
      await expect(page.locator(`.pf-canvas-grid [data-room="${id}"]`)).toHaveCount(1);
    }
  });

  test("has a section of its own, in walk order", async ({ page }) => {
    await page.goto("/portfolio");
    const sections = page.locator("section[data-room]");
    await expect(sections).toHaveCount(WALK.length);
    for (const id of WALK) {
      await expect(page.locator(`section[data-room="${id}"]`)).toHaveCount(1);
    }
    // Order matters: the walk is the route through the home.
    expect(await sections.evaluateAll((els) => els.map((el) => el.getAttribute("data-room")))).toEqual(WALK);
  });

  test("appears in the concept flow and in the journey", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.locator(".pf-flow-node")).toHaveCount(WALK.length);
    for (const id of WALK) {
      await expect(page.locator(`.pf-journey [data-room="${id}"]`)).toHaveCount(1);
    }
  });

  // A room with no reference photo still gets a tile that says so. A drawn gap
  // beats a missing room.
  test("shows a placeholder rather than dropping a room with no photo", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.locator('.pf-canvas-grid [data-room="empty-room"]')).toContainText("no reference photo");
    await expect(page.locator('.pf-journey [data-room="empty-room"]')).toContainText("no final design yet");
  });
});

test.describe("the two treatments", () => {
  test("full gets the palette, the pieces and the video; brief gets none of them", async ({ page }) => {
    await page.goto("/portfolio");

    const full = page.locator('section[data-room="living-room"]');
    await expect(full).toHaveAttribute("data-treatment", "full");
    await expect(full.locator(".pf-swatch")).toHaveCount(2);
    await expect(full.locator(".pf-piece")).toHaveCount(1);
    await expect(full.locator("video")).toHaveCount(1);

    const brief = page.locator('section[data-room="bedroom"]');
    await expect(brief).toHaveAttribute("data-treatment", "brief");
    await expect(brief.locator(".pf-swatch")).toHaveCount(0);
    await expect(brief.locator(".pf-piece")).toHaveCount(0);
    await expect(brief.locator("video")).toHaveCount(0);

    // Both still say what the room is about.
    await expect(full).toContainText("South light all afternoon");
    await expect(brief).toContainText("Warm earth, and nothing else competing");
  });

  test("there is no third treatment", async ({ page }) => {
    await page.goto("/portfolio");
    const treatments = await page
      .locator("section[data-room]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-treatment")));
    expect(new Set(treatments)).toEqual(new Set(["full", "brief"]));
  });

  test("a room with a reference photo gets the slider; one without gets a still", async ({ page }) => {
    await page.goto("/portfolio");

    const slider = page.locator('section[data-room="living-room"]').getByRole("slider", {
      name: "Reveal the redesign",
    });
    await expect(slider).toBeVisible();
    // The extracted Compare, unchanged: still keyboard-operable in its new home.
    await slider.focus();
    await expect(slider).toHaveAttribute("aria-valuenow", "50");
    await slider.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuenow", "55");

    const brief = page.locator('section[data-room="bedroom"]');
    await expect(brief.locator(".compare")).toHaveCount(0);
    await expect(brief.locator(".pf-still img")).toHaveCount(1);
  });

  test("a room with neither photo renders no comparison at all", async ({ page }) => {
    await page.goto("/portfolio");
    const empty = page.locator('section[data-room="empty-room"]');
    await expect(empty).toHaveCount(1);
    await expect(empty.locator(".compare")).toHaveCount(0);
    await expect(empty.locator(".pf-still")).toHaveCount(0);
  });
});

test.describe("the filmstrip", () => {
  // The old page hand-paraphrased these and got one backwards, presenting a
  // rejected option as a liked direction.
  test("prints the client's words verbatim", async ({ page }) => {
    await page.goto("/portfolio");
    const quote = page.locator('.pf-strip-item[data-id="lr-002"] .pf-strip-quote');
    // The fixture's data.json records exactly this, and this is what must appear.
    await expect(quote).toHaveText("Love the rug. Couch too bulky.");
  });

  test("renders no caption where nothing was said", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.locator('.pf-strip-item[data-id="lr-003"]')).toHaveCount(1);
    await expect(page.locator('.pf-strip-item[data-id="lr-003"] .pf-strip-quote')).toHaveCount(0);
  });

  test("labels each still with its generation id", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.locator('.pf-strip-item[data-id="lr-002"] .pf-strip-id')).toHaveText("lr-002");
  });
});

test.describe("media that is not there", () => {
  // `scanMedia` only reports files that exist, so a declared-but-missing hero
  // video must produce no element — there is nothing to fall back from, which
  // is why the page carries no fallback machinery.
  test("emits no <video> for a hero video that is not on disk", async ({ page }) => {
    await page.goto("/portfolio");
    await expect(page.locator(".pf-hero video")).toHaveCount(0);
    // The poster still carries the hero.
    await expect(page.locator(".pf-hero img")).toHaveCount(1);
  });

  test("emits no <video> anywhere for a room whose video is missing", async ({ page }) => {
    await writePortfolioConfig({
      ...PORTFOLIO_CONFIG,
      rooms: {
        ...PORTFOLIO_CONFIG.rooms,
        "living-room": { ...PORTFOLIO_CONFIG.rooms["living-room"], video: "generated/video/gone.mp4" },
      },
    });
    await page.goto("/portfolio");
    await expect(page.locator('section[data-room="living-room"]')).toHaveAttribute("data-treatment", "full");
    await expect(page.locator("video")).toHaveCount(0);
  });
});

test.describe("shopping", () => {
  test("lists only rooms that have something to buy, and marks what is ordered", async ({ page }) => {
    await page.goto("/portfolio");
    const accordion = page.locator(".pf-shop-item");
    await expect(accordion).toHaveCount(1); // only living-room has a list
    await expect(accordion.getByText("Rug, 8x10 wool")).toBeVisible();
    await expect(accordion.locator(".pf-ordered")).toHaveCount(1);
    await expect(accordion.locator("li", { hasText: "Rug, 8x10 wool" }).locator(".pf-ordered")).toHaveText("Ordered");
  });

  test("the accordion is a real disclosure, openable from the keyboard", async ({ page }) => {
    await page.goto("/portfolio");
    const item = page.locator(".pf-shop-item").first();
    await expect(item).toHaveAttribute("open", "");
    await item.locator("summary").click();
    await expect(item).not.toHaveAttribute("open", "");
  });
});

test.describe("the gaps panel", () => {
  // An authoring aid: it is never part of the page body, and it goes away.
  test("reports what the portfolio cannot honestly render, and dismisses", async ({ page }) => {
    await page.goto("/portfolio");
    const panel = page.getByRole("complementary", { name: "Authoring notes" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Bedroom: brief treatment");
    await expect(panel).toContainText("Empty Room: no final design chosen");

    await panel.getByRole("button", { name: "Dismiss authoring notes" }).click();
    await expect(panel).toHaveCount(0);
  });

  test("keeps its contents out of the page body", async ({ page }) => {
    await page.goto("/portfolio");
    const inMain = await page.locator("main.pf").innerText();
    expect(inMain).not.toContain("no final design chosen");
    expect(inMain).not.toContain("brief treatment");
  });
});

test.describe("freshness", () => {
  // `ReactionStore.open` caches one store per file for the life of the process,
  // so `all()` is whatever that process last put in memory. Writes made THROUGH
  // studio update it, so they hide this; a write from outside does not. The CLI
  // (`designer feedback`) and a hand edit are both outside, and the portfolio
  // reads reactions twice over — the filmstrip falls back to favourites and
  // captions come from review notes — so a cached read serves yesterday's picks
  // on the document you hand to a client.
  //
  // Writing reactions.json directly is the point of these two tests. Going via
  // PUT /api/reactions would pass either way.
  test("sees a favourite written to reactions.json from outside", async ({ request }) => {
    // No configured filmstrip, so it falls back to what was favourited.
    const { filmstrip, ...withoutFilmstrip } = PORTFOLIO_CONFIG;
    await writePortfolioConfig(withoutFilmstrip);

    const before = await (await request.get("/api/portfolio")).json();
    expect(before.filmstrip).toEqual([]);

    await writeReactions({ "lr-003": { verdict: "favorite", updatedAt: "2026-04-09T20:00:00Z" } });

    const after = await (await request.get("/api/portfolio")).json();
    expect(after.filmstrip.map((/** @type {any} */ f) => f.id)).toEqual(["lr-003"]);
  });

  test("sees a note written from outside, and prints it verbatim", async ({ request }) => {
    const said = "Actually — the couch grew on me.";
    await request.get("/api/portfolio"); // prime the cached store
    await writeReactions({ "lr-002": { note: said, updatedAt: "2026-04-09T20:00:00Z" } });

    const body = await (await request.get("/api/portfolio")).json();
    const entry = body.filmstrip.find((/** @type {any} */ f) => f.id === "lr-002");
    // A note beats the recorded feedback, and neither is paraphrased.
    expect(entry.quote).toBe(said);
  });
});

test.describe("an unconfigured project", () => {
  test("explains how to start one instead of rendering a broken page", async ({ page }) => {
    await rm(join(FIXTURE_DIR, "portfolio.json"), { force: true });
    await page.goto("/portfolio");

    await expect(page.getByRole("heading", { name: "No portfolio yet", level: 1 })).toBeVisible();
    await expect(page.getByText("designer portfolio init")).toBeVisible();
    // Nothing half-rendered behind it.
    await expect(page.locator("main.pf")).toHaveCount(0);
    await expect(page.locator("section[data-room]")).toHaveCount(0);
  });

  test("says the same for a portfolio.json that will not parse", async ({ page }) => {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(FIXTURE_DIR, "portfolio.json"), "{ walk: [oops");
    await page.goto("/portfolio");
    await expect(page.getByRole("heading", { name: "No portfolio yet", level: 1 })).toBeVisible();
    await expect(page.getByText(/not valid JSON/)).toBeVisible();
  });
});

test.describe("the studio surface is untouched", () => {
  // The portfolio is a second surface, not a replacement: adding it must not
  // change what `/` does.
  test("still serves the review app at /", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("tab", { name: /Living Room/ })).toBeVisible();
    await expect(page.locator(".card")).toHaveCount(4);
  });
});
