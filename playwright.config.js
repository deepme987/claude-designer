import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against a real studio server over a real fixture
 * project, created per-run in `studio/e2e/fixture/`. Deliberately not pointed
 * at anyone's actual design project: the tests write reactions, and a test
 * suite must never be able to touch real work.
 */
export default defineConfig({
  testDir: "./studio/e2e",
  fullyParallel: false, // one server, one fixture directory
  workers: 1,
  reporter: process.env.CI ? "line" : [["list"]],
  timeout: 20_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: "http://127.0.0.1:4322",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
