import { test, expect } from "@playwright/test";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { buildFixture, destroyFixture, editData, FIXTURE_DIR } from "./fixture.js";
import { startStudio } from "../index.js";

/** @type {{url: string, close: () => Promise<void>}} */
let studio;

test.beforeAll(async () => {
  await buildFixture();
  // strictPort: without it a stale studio on 4322 would keep the port, this
  // server would quietly bind 4323, and every test would drive the OTHER server
  // — writing reactions into whatever project it is serving.
  studio = await startStudio({ project: FIXTURE_DIR, port: 4322, strictPort: true });
});

test.afterAll(async () => {
  await studio?.close();
  await destroyFixture();
});

test.beforeEach(async () => {
  // Each test starts from a clean slate of reactions.
  await rm(join(FIXTURE_DIR, "reactions.json"), { force: true });
});

/**
 * Wait until the lightbox is not just painted but listening.
 *
 * The dialog registers its key handler and takes focus in one effect, so focus
 * landing is the observable proof the handler is live. Asserting visibility
 * alone leaves a one-frame window where a keypress is swallowed — which shows up
 * as an intermittent failure that looks like a product bug and is not.
 *
 * @param {import("@playwright/test").Page} page
 */
async function lightboxReady(page) {
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.classList.contains("lb-backdrop") ?? false))
    .toBe(true);
}

test.describe("the review surface", () => {
  test("renders rooms, options and the room's prose", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("tab", { name: /Living Room/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Living Room", level: 1 })).toBeVisible();
    await expect(page.getByText("South-facing, gets strong afternoon light.")).toBeVisible();
    await expect(page.getByText("Can the desk move to the bedroom?")).toBeVisible();
    // The three-bucket read of what is physically in the room.
    await expect(page.getByText("Fireplace")).toBeVisible();
    await expect(page.getByText("Moving boxes")).toBeVisible();
    await expect(page.locator(".card")).toHaveCount(4);
  });

  test("shows a mid-flight generation as pending rather than broken", async ({ page }) => {
    await page.goto("/");
    const pending = page.locator('.card[data-id="lr-005"]');
    await expect(pending.getByText("Generating…")).toBeVisible();
    // A job in flight has no verdict buttons — there is nothing to judge yet.
    await expect(pending.locator(".verdict")).toHaveCount(0);
  });

  test("switches rooms and keeps the room in the URL", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("tab", { name: /Bedroom/ }).click();
    await expect(page).toHaveURL(/#\/bedroom$/);
    await expect(page.getByRole("heading", { name: "Bedroom", level: 1 })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Bedroom", level: 1 })).toBeVisible();
  });

  test("explains an empty room instead of showing a blank grid", async ({ page }) => {
    await page.goto("/#/empty-room");
    await expect(page.getByText("No options yet")).toBeVisible();
    await expect(page.locator(".card")).toHaveCount(0);
  });
});

test.describe("reactions", () => {
  test("records a favorite, and it survives a reload", async ({ page }) => {
    await page.goto("/");
    const card = page.locator('.card[data-id="lr-001"]');
    await card.getByRole("button", { name: "★ Favorite" }).click();
    await expect(card.getByRole("button", { name: "★ Favorite" })).toHaveAttribute("aria-pressed", "true");

    await page.reload();
    await expect(page.locator('.card[data-id="lr-001"]').getByRole("button", { name: "★ Favorite" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("writes reactions.json and leaves data.json byte-identical", async ({ page }) => {
    const before = await readFile(join(FIXTURE_DIR, "data.json"), "utf-8");

    await page.goto("/");
    await page.locator('.card[data-id="lr-002"]').getByRole("button", { name: "Pass" }).click();
    await expect(page.locator('.card[data-id="lr-002"]')).toHaveAttribute("data-verdict", "pass");

    const sidecar = JSON.parse(await readFile(join(FIXTURE_DIR, "reactions.json"), "utf-8"));
    expect(sidecar.reactions["lr-002"].verdict).toBe("pass");

    // The single most important guarantee in the whole app.
    expect(await readFile(join(FIXTURE_DIR, "data.json"), "utf-8")).toBe(before);
  });

  test("clicking the same verdict twice clears it", async ({ page }) => {
    await page.goto("/");
    const card = page.locator('.card[data-id="lr-001"]');
    const favorite = card.getByRole("button", { name: "★ Favorite" });
    await favorite.click();
    await expect(favorite).toHaveAttribute("aria-pressed", "true");
    await favorite.click();
    await expect(favorite).toHaveAttribute("aria-pressed", "false");
  });

  test("a note persists and is shown on the card", async ({ page }) => {
    await page.goto("/");
    const card = page.locator('.card[data-id="lr-003"]');
    await card.locator("textarea").fill("too dark, but the lamp works");
    await card.locator("textarea").blur();

    await expect
      .poll(async () => {
        try {
          const doc = JSON.parse(await readFile(join(FIXTURE_DIR, "reactions.json"), "utf-8"));
          return doc.reactions["lr-003"]?.note;
        } catch {
          return undefined;
        }
      })
      .toBe("too dark, but the lamp works");

    await page.reload();
    await expect(page.locator('.card[data-id="lr-003"] textarea')).toHaveValue("too dark, but the lamp works");
  });

  test("favorite counts show on the room tab", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"]').getByRole("button", { name: "★ Favorite" }).click();
    await expect(page.getByRole("tab", { name: /Living Room/ }).locator(".badge.fav")).toHaveText("★ 1");
  });

  test("filters by verdict without losing the underlying order", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-002"]').getByRole("button", { name: "★ Favorite" }).click();
    await page.getByRole("button", { name: "★ Favorites" }).click();
    await expect(page.locator(".card")).toHaveCount(1);

    // Opening from a filtered grid must still navigate the room's real sequence:
    // lr-002 is second, so "previous" goes to lr-001, not out of bounds.
    await page.locator('.card[data-id="lr-002"] .card-img').click();
    await lightboxReady(page);
    await expect(page.locator(".lb-pos")).toHaveText("2 of 4");
  });
});

test.describe("the lightbox", () => {
  test("opens, navigates with the keyboard, and closes on Escape", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"] .card-img').click();
    await lightboxReady(page);
    await expect(page.locator(".lb-pos")).toHaveText("1 of 4");

    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".lb-pos")).toHaveText("2 of 4");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".lb-pos")).toHaveText("1 of 4");

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  // Regression: key presses arrive faster than renders. Navigation that reads the
  // index from a closure moves from a stale position on the second press.
  test("survives arrow presses faster than it can re-render", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"] .card-img').click();
    await lightboxReady(page);

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".lb-pos")).toHaveText("1 of 4");

    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
    await expect(page.locator(".lb-pos")).toHaveText("4 of 4");
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".lb-pos")).toHaveText("reference");
  });

  // Regression: the original computed `idx + dir` while idx was still 0 from
  // opening the reference, so the first arrow press landed on generation #2.
  test("stepping forward from the reference photo lands on the first option", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /Open the reference photo/ }).click();
    await lightboxReady(page);
    await expect(page.locator(".lb-pos")).toHaveText("reference");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".lb-pos")).toHaveText("1 of 4");
  });

  test("returns focus to the trigger when closed", async ({ page }) => {
    await page.goto("/");
    const trigger = page.locator('.card[data-id="lr-001"] .card-img');
    await trigger.click();
    await lightboxReady(page);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });

  test("keeps Tab inside the dialog", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"] .card-img').click();
    await lightboxReady(page);
    for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
    const insideDialog = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
    expect(insideDialog).toBe(true);
  });

  test("compares against the reference, and offers no compare where there is no reference", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"] .card-img').click();
    await lightboxReady(page);
    await page.keyboard.press("c");
    await expect(page.locator(".compare")).toBeVisible();
    await expect(page.getByRole("slider", { name: "Reveal the redesign" })).toBeVisible();

    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: /Bedroom/ }).click();
    await page.locator('.card[data-id="bd-001"] .card-img').click();
    await lightboxReady(page);
    await expect(page.getByRole("button", { name: /Compare/ })).toHaveCount(0);
  });

  test("the compare slider is operable by keyboard", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"] .card-img').click();
    await lightboxReady(page);
    await page.getByRole("button", { name: /Compare/ }).click();
    const handle = page.getByRole("slider", { name: "Reveal the redesign" });
    await handle.focus();
    await expect(handle).toHaveAttribute("aria-valuenow", "50");
    await handle.press("ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", "55");
    await handle.press("Home");
    await expect(handle).toHaveAttribute("aria-valuenow", "0");
  });

  test("favorites from the lightbox with the keyboard", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"] .card-img').click();
    await lightboxReady(page);
    await page.keyboard.press("f");
    await expect(page.locator(".lb-btn[data-verdict='favorite']")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator('.card[data-id="lr-001"]')).toHaveAttribute("data-verdict", "favorite");
  });
});

test.describe("the live poll", () => {
  // The defect that motivated the rebuild: the old page assigned innerHTML on
  // every 3s poll, so an open prompt snapped shut before you could read it.
  test("an open prompt stays open across a poll that adds a generation", async ({ page }) => {
    await page.goto("/");
    const details = page.locator('.card[data-id="lr-001"] details').nth(1);
    await details.locator("summary").click();
    await expect(details).toHaveAttribute("open", "");

    await editData((data) => {
      data.rooms[0].generations.push({
        id: "lr-090",
        title: "Arrived during review",
        status: "completed",
        image: "generated/lr-001.png",
        prompt: "p",
        reasoning: "r",
        timestamp: "2026-04-09T20:00:00Z",
        feedback: "",
      });
    });

    await expect(page.locator('.card[data-id="lr-090"]')).toBeVisible({ timeout: 10_000 });
    await expect(details).toHaveAttribute("open", "", { timeout: 1_000 });

    await editData((data) => {
      data.rooms[0].generations = data.rooms[0].generations.filter((/** @type {any} */ g) => g.id !== "lr-090");
    });
  });

  test("a scroll position survives a poll", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 400 });
    await page.goto("/");
    await expect(page.locator(".card")).toHaveCount(4);

    const target = await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      return window.scrollY;
    });
    expect(target, "the fixture page must be tall enough to scroll").toBeGreaterThan(50);

    await page.waitForTimeout(3500); // at least one poll
    expect(await page.evaluate(() => window.scrollY)).toBe(target);
  });

  test("keeps showing the last good data when data.json goes malformed", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".card")).toHaveCount(4);

    const good = await readFile(join(FIXTURE_DIR, "data.json"), "utf-8");
    await writeFile(join(FIXTURE_DIR, "data.json"), "{ broken");
    await expect(page.locator(".banner")).toContainText("last good data", { timeout: 10_000 });
    await expect(page.locator(".card")).toHaveCount(4, { timeout: 1_000 });

    await writeFile(join(FIXTURE_DIR, "data.json"), good);
    await expect(page.locator(".banner")).toHaveCount(0, { timeout: 10_000 });
  });
});

test.describe("shapes that used to break the page", () => {
  // A `%` in a room id threw URIError out of decodeURIComponent. In the state
  // initializer that killed the first render and left a white page.
  test("a room id containing a percent sign is selectable and survives a reload", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("tab", { name: /Odd Room/ }).click();
    await expect(page.getByRole("heading", { name: "Odd Room", level: 1 })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Odd Room", level: 1 })).toBeVisible();
    await expect(page.locator(".card")).toHaveCount(1);
  });

  // `openQuestions: []` printed a bare "0" into the room header, because preact
  // renders numbers and `[].length && x` evaluates to 0, not false.
  test("an empty openQuestions list renders nothing, not a literal zero", async ({ page }) => {
    await page.goto("/#/odd%25room");
    await expect(page.getByRole("heading", { name: "Odd Room", level: 1 })).toBeVisible();
    await expect(page.locator(".open-questions")).toHaveCount(0);
    await expect(page.locator(".room-head")).not.toContainText("0");
  });

  // No image plus a non-pending status used to render src="", which resolves to
  // the studio page itself and paints a broken-image icon.
  test("a completed generation with no image says so instead of loading the page as an image", async ({ page }) => {
    /** @type {string[]} */
    const badRequests = [];
    page.on("response", (r) => {
      if (r.request().resourceType() === "image" && !r.ok()) badRequests.push(r.url());
    });

    await page.goto("/#/odd%25room");
    const card = page.locator('.card[data-id="od-001"]');
    await expect(card.locator(".card-pending")).toHaveText("No image");
    await expect(card.locator("img")).toHaveCount(0);
    expect(badRequests, "no image request should have been made at all").toEqual([]);
  });
});

test.describe("reactions under real interaction", () => {
  // The interaction that lost data: clicking a verdict blurs the note field, so
  // both writes fire in the same tick. Each was a full rewrite of the sidecar
  // from a snapshot taken before the other, and one was silently discarded.
  test("typing a note and immediately clicking Favorite keeps both", async ({ page }) => {
    await page.goto("/");
    const card = page.locator('.card[data-id="lr-001"]');

    await card.locator("textarea").fill("the rug works");
    await card.getByRole("button", { name: "★ Favorite" }).click();

    await expect(card.getByRole("button", { name: "★ Favorite" })).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => {
        try {
          const doc = JSON.parse(await readFile(join(FIXTURE_DIR, "reactions.json"), "utf-8"));
          const r = doc.reactions["lr-001"];
          return r && `${r.verdict}|${r.note}`;
        } catch {
          return undefined;
        }
      })
      .toBe("favorite|the rug works");

    await page.reload();
    await expect(page.locator('.card[data-id="lr-001"] textarea')).toHaveValue("the rug works");
    await expect(page.locator('.card[data-id="lr-001"]')).toHaveAttribute("data-verdict", "favorite");
  });

  // A poll that renamed the open room used to swap it under the viewer, so the
  // keyboard verdict keys filed against a different room's generation.
  test("the viewer closes rather than retargeting when its room changes", async ({ page }) => {
    await page.goto("/");
    await page.locator('.card[data-id="lr-001"] .card-img').click();
    await lightboxReady(page);

    await editData((data) => {
      data.rooms[0].id = "living-room-renamed";
    });
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 10_000 });

    await editData((data) => {
      data.rooms[0].id = "living-room";
    });
  });
});
