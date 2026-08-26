import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

// Importing this at all is the point: main() used to run at module scope, so
// this line would have executed the CLI against the test runner's argv.
import { coerceSpecs, numberFlag, parseGenerateArgs } from "../../src/cli.js";
import { loadConfig, relativeToProject, resolveInProject } from "../../src/config.js";
import { assertConcurrency, assertMediaName, generateImages, runPool } from "../../src/runner.js";
import { backfillMedia, planBackfill } from "../../src/backfill.js";
import { Store } from "../../src/store.js";

const run = promisify(execFile);
const CLI = fileURLToPath(new URL("../../src/cli.js", import.meta.url));

/** @type {string} */
let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "designer-cli-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// ---- entry point ------------------------------------------------------------

describe("entry point", () => {
  test("importing the module does not run the CLI", async () => {
    // Trailing args become process.argv[1..], so an unguarded main() would take
    // "explode" for a command and print "Unknown command" to stderr.
    const { stdout, stderr } = await run(process.execPath, [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(CLI).href)});`,
      "explode",
    ]);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
  });

  test("running the file still runs the CLI", async () => {
    const { stdout } = await run(process.execPath, [CLI, "--help"]);
    assert.match(stdout, /^designer — Comfy Cloud integration/);
    assert.match(stdout, /backfill-media/);
  });
});

// ---- numeric flags ----------------------------------------------------------

describe("numberFlag", () => {
  test("passes through a real number", () => {
    assert.equal(numberFlag("42", "--seed"), 42);
    assert.equal(numberFlag("  7 ", "--seed"), 7);
    assert.equal(numberFlag("-3", "--seed"), -3);
    assert.equal(numberFlag("0.5", "--duration"), 0.5);
  });

  test("an absent flag stays absent", () => {
    assert.equal(numberFlag(undefined, "--seed"), undefined);
  });

  // NaN survives all the way to JSON.stringify, which writes it as `null` — a
  // value the Generation typedef says cannot occur, on a row that otherwise
  // looks normal.
  test("refuses anything Number() would turn into NaN or Infinity", () => {
    for (const bad of ["abc", "", "   ", "12abc", "Infinity", "-Infinity", "1e999", "NaN"]) {
      assert.throws(
        () => numberFlag(bad, "--seed"),
        /--seed must be a number/,
        `expected ${JSON.stringify(bad)} to be refused`,
      );
    }
  });

  test("names the flag that was wrong", () => {
    assert.throws(() => numberFlag("xyz", "--duration"), /--duration must be a number, got "xyz"/);
  });
});

describe("assertConcurrency", () => {
  test("accepts a positive whole number", () => {
    assert.equal(assertConcurrency(1), 1);
    assert.equal(assertConcurrency(8), 8);
  });

  test("refuses everything that would produce zero workers", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Infinity, "8", null, undefined]) {
      assert.throws(
        () => assertConcurrency(/** @type {any} */ (bad)),
        /--concurrency must be a positive whole number/,
        `expected ${JSON.stringify(bad)} to be refused`,
      );
    }
  });
});

// ---- generate args ----------------------------------------------------------

describe("parseGenerateArgs", () => {
  const base = ["--room", "living-room", "--title", "Japandi", "--prompt", "warm oak"];

  test("defaults resolution and concurrency", () => {
    const args = parseGenerateArgs(base);
    assert.equal(args.roomId, "living-room");
    assert.equal(args.resolution, "2K");
    assert.equal(args.concurrency, 8);
    assert.equal(args.watch, false);
    assert.deepEqual(args.single, {
      title: "Japandi",
      prompt: "warm oak",
      reasoning: undefined,
      reference: undefined,
      seed: undefined,
    });
  });

  test("requires --room", () => {
    assert.throws(() => parseGenerateArgs(["--title", "a", "--prompt", "b"]), /--room is required/);
  });

  test("requires --title and --prompt only without --spec", () => {
    const args = parseGenerateArgs(["--room", "living-room", "--spec", "batch.json"]);
    assert.equal(args.spec, "batch.json");
    assert.equal(args.single, undefined);
    assert.throws(() => parseGenerateArgs(["--room", "living-room"]), /--title is required/);
  });

  // `--concurrency 0` used to run zero jobs, print "0/10 completed in 0s", exit
  // 1 with no error text, and leave ten rows stuck on `generating`.
  test("refuses a concurrency that would silently no-op the batch", () => {
    // `=` form for the negative: parseArgs rejects a bare `--concurrency -2` on
    // its own, before this validation ever sees it.
    for (const bad of ["0", "=-2", "abc", "2.5", ""]) {
      const flag = bad.startsWith("=") ? [`--concurrency${bad}`] : ["--concurrency", bad];
      assert.throws(
        () => parseGenerateArgs([...base, ...flag]),
        /--concurrency must be a/,
        `expected --concurrency ${JSON.stringify(bad)} to be refused`,
      );
    }
    assert.equal(parseGenerateArgs([...base, "--concurrency", "3"]).concurrency, 3);
  });

  test("refuses a non-numeric --seed", () => {
    assert.throws(() => parseGenerateArgs([...base, "--seed", "abc"]), /--seed must be a number/);
    assert.equal(parseGenerateArgs([...base, "--seed", "99"]).single?.seed, 99);
  });
});

describe("coerceSpecs", () => {
  test("accepts an array or a {generations} envelope", () => {
    const entry = { title: "A", prompt: "p" };
    assert.deepEqual(coerceSpecs([entry]), [entry]);
    assert.deepEqual(coerceSpecs({ generations: [entry] }), [entry]);
  });

  test("keeps the optional fields the runner reads", () => {
    const [spec] = coerceSpecs([
      {
        title: "A",
        prompt: "p",
        reasoning: "why",
        reference: "generated/lr-003.png",
        seed: 12,
        resolution: "4K",
        aspectRatio: "16:9",
      },
    ]);
    assert.deepEqual(spec, {
      title: "A",
      prompt: "p",
      reasoning: "why",
      reference: "generated/lr-003.png",
      aspectRatio: "16:9",
      seed: 12,
      resolution: "4K",
    });
  });

  // `title: undefined` is dropped by JSON.stringify, so the row lands in
  // data.json with a different key set from every other generation.
  test("refuses an entry with no usable title or prompt, naming the index", () => {
    assert.throws(
      () => coerceSpecs([{ title: "A", prompt: "p" }, { prompt: "p" }]),
      /--spec entry 1: "title" must be a non-empty string/,
    );
    assert.throws(() => coerceSpecs([{ title: "  ", prompt: "p" }]), /entry 0: "title"/);
    assert.throws(() => coerceSpecs([{ title: "A" }]), /entry 0: "prompt"/);
    assert.throws(() => coerceSpecs([{ title: 7, prompt: "p" }]), /entry 0: "title"/);
  });

  test("refuses a seed that is not a finite number", () => {
    for (const bad of ["12", null, Number.NaN, Infinity, {}]) {
      assert.throws(
        () => coerceSpecs([{ title: "A", prompt: "p", seed: bad }]),
        /entry 0: "seed" must be a finite number/,
        `expected seed ${JSON.stringify(bad)} to be refused`,
      );
    }
  });

  test("refuses a resolution the graph cannot use", () => {
    assert.throws(() => coerceSpecs([{ title: "A", prompt: "p", resolution: "8K" }]), /entry 0: "resolution"/);
  });

  test("refuses a document that holds no entries", () => {
    for (const bad of [[], {}, { generations: [] }, null, "nope", 3]) {
      assert.throws(() => coerceSpecs(bad), /--spec must be a JSON array/);
    }
    assert.throws(() => coerceSpecs([null]), /--spec entry 0 must be an object/);
    assert.throws(() => coerceSpecs([["A", "p"]]), /--spec entry 0 must be an object/);
  });
});

// ---- runPool ----------------------------------------------------------------

describe("runPool", () => {
  test("runs every task and fills every slot", async () => {
    const tasks = Array.from({ length: 7 }, (_, i) => async () => i);
    const results = await runPool(tasks, 3);
    assert.equal(results.length, 7);
    assert.equal(results.filter((r) => r !== undefined).length, 7, "a sparse result array hides failures");
    assert.deepEqual(
      results.map((r) => (r.ok ? r.value : null)),
      [0, 1, 2, 3, 4, 5, 6],
    );
  });

  test("keeps at most `limit` in flight", async () => {
    let live = 0;
    let peak = 0;
    const tasks = Array.from({ length: 8 }, () => async () => {
      peak = Math.max(peak, ++live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return 1;
    });
    await runPool(tasks, 2);
    assert.equal(peak, 2);
  });

  test("one failing task does not abort the batch", async () => {
    const tasks = [
      async () => "a",
      async () => {
        throw new Error("boom");
      },
      async () => "c",
    ];
    const results = await runPool(tasks, 2);
    assert.deepEqual(
      results.map((r) => r.ok),
      [true, false, true],
    );
    const failure = results[1];
    assert.equal(failure.ok, false);
    assert.match(failure.ok ? "" : failure.error.message, /boom/);
  });

  // Math.min(NaN, n) is NaN, Array.from({length: NaN}) is empty, and
  // Promise.all([]) resolves at once — so a bad limit used to report success
  // having run nothing at all.
  test("refuses a limit that would spawn no workers, without running anything", async () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Infinity, "4", undefined]) {
      let ran = 0;
      const tasks = [
        async () => {
          ran++;
          return 1;
        },
      ];
      await assert.rejects(
        runPool(tasks, /** @type {any} */ (bad)),
        /--concurrency must be a positive whole number/,
        `expected limit ${JSON.stringify(bad)} to be refused`,
      );
      assert.equal(ran, 0, `limit ${JSON.stringify(bad)} must not silently skip the batch`);
    }
  });
});

// ---- media names + project containment --------------------------------------

describe("assertMediaName", () => {
  test("accepts a slug", () => {
    for (const good of ["forest", "lr-transform", "a_b-1", "A1"]) {
      assert.equal(assertMediaName(good), good);
    }
  });

  // `--name ../../evil` resolved to generated/video/../../evil.mp4, wrote the
  // file outside the project, and then stored an absolute path in data.json.
  test("refuses anything that is really a path", () => {
    for (const bad of ["../../evil", "evil/../x", "a/b", "..", ".", "", "-lead", "with space", "nul\0byte"]) {
      assert.throws(() => assertMediaName(bad), /--name must start with/, `expected ${JSON.stringify(bad)} to be refused`);
    }
  });
});

describe("resolveInProject", () => {
  /** @returns {import("../../src/config.js").Config} */
  const config = () => loadConfig({ project: dir, apiKey: "unused" });

  test("resolves a project-relative path", () => {
    assert.equal(resolveInProject(config(), "generated/video/lr.mp4"), join(dir, "generated/video/lr.mp4"));
  });

  test("accepts an absolute path inside the project", () => {
    const inside = join(dir, "generated/lr-001.png");
    assert.equal(resolveInProject(config(), inside), inside);
  });

  test("refuses anything that escapes the project", () => {
    const escapes = [
      "../evil",
      "generated/video/../../../evil.mp4",
      "generated/video/../../../../etc/passwd",
      resolve(dir, "../outside.png"),
      "/etc/passwd",
      "link/../../etc/passwd",
    ];
    for (const bad of escapes) {
      assert.throws(
        () => resolveInProject(config(), bad),
        /resolves outside the project/,
        `expected ${JSON.stringify(bad)} to be refused`,
      );
    }
  });

  test("refuses a NUL byte and an empty path", () => {
    assert.throws(() => resolveInProject(config(), "generated/\0.png"), /NUL byte/);
    assert.throws(() => resolveInProject(config(), ""), /non-empty string/);
  });

  test("relativeToProject is the inverse for contained paths", () => {
    assert.equal(relativeToProject(config(), join(dir, "generated/video/lr.mp4")), "generated/video/lr.mp4");
    assert.throws(() => relativeToProject(config(), "../evil.mp4"), /resolves outside the project/);
  });

  // The path helpers have to be importable without the SDK, or nothing that
  // merely reads data.json (this file, `status`, backfill) can use them.
  test("config.js does not import the SDK", async () => {
    const source = await readFile(new URL("../../src/config.js", import.meta.url), "utf-8");
    assert.doesNotMatch(source, /^\s*import[^\n]*["']@comfyorg\/sdk["']/m);
  });
});

// ---- generateImages guard ---------------------------------------------------

describe("generateImages", () => {
  test("rejects a bad concurrency before it writes any `generating` rows", async () => {
    const dataPath = await writeProject({
      rooms: [{ id: "living-room", name: "Living Room", generations: [] }],
    });
    const store = await Store.open(dataPath);
    const config = loadConfig({ project: dir, apiKey: "unused" });

    await assert.rejects(
      generateImages({
        config,
        // Never reached: the guard runs before anything touches the client.
        client: /** @type {any} */ ({}),
        store,
        roomId: "living-room",
        specs: [{ title: "A", prompt: "p" }],
        concurrency: Number("abc"),
        log: () => {},
      }),
      /--concurrency must be a positive whole number/,
    );

    assert.equal(store.data.rooms[0].generations.length, 0);
    assert.equal(JSON.parse(await readFile(dataPath, "utf-8")).rooms[0].generations.length, 0);
  });
});

// ---- backfill-media ---------------------------------------------------------

/**
 * @param {object} [options]
 * @param {Record<string, unknown>} [options.media]
 * @param {Array<Record<string, unknown>>} [options.rooms]
 * @param {string[]} [options.video]
 * @param {string[]} [options.audio]
 * @returns {Promise<string>} path to data.json
 */
async function writeProject({ media, rooms, video = [], audio = [] } = {}) {
  await mkdir(join(dir, "generated", "video"), { recursive: true });
  await mkdir(join(dir, "generated", "audio"), { recursive: true });
  for (const name of video) await writeFile(join(dir, "generated", "video", name), "v");
  for (const name of audio) await writeFile(join(dir, "generated", "audio", name), "a");

  const dataPath = join(dir, "data.json");
  await writeFile(
    dataPath,
    JSON.stringify(
      {
        lastUpdated: "2026-04-09T18:45:00.000Z",
        rooms: rooms ?? [
          { id: "living-room", name: "Living Room", generations: [{ id: "lr-001" }] },
          { id: "bedroom", name: "Bedroom", generations: [{ id: "br-001" }] },
        ],
        ...(media ? { media } : {}),
      },
      null,
      2,
    ),
  );
  return dataPath;
}

/** @param {string} dataPath @param {boolean} dryRun */
async function backfill(dataPath, dryRun = false) {
  const config = loadConfig({ project: dir, apiKey: "unused" });
  const store = await Store.open(config.dataPath);
  /** @type {string[]} */
  const lines = [];
  const plan = await backfillMedia({ config, store, dryRun, log: (m) => lines.push(m) });
  return { plan, lines, store, onDisk: JSON.parse(await readFile(dataPath, "utf-8")) };
}

describe("backfill-media", () => {
  test("infers kind and room from the filename", async () => {
    const dataPath = await writeProject({
      video: ["lr-transform.mp4", "lr-day.mp4", "br.mp4"],
      audio: ["forest.mp3"],
    });
    const { onDisk } = await backfill(dataPath);

    assert.deepEqual(
      onDisk.media.video.map((/** @type {any} */ e) => [e.name, e.kind, e.room]),
      [
        ["br", "ambient", "bedroom"],
        ["lr-day", "ambient", "living-room"],
        ["lr-transform", "transform", "living-room"],
      ],
    );
    assert.deepEqual(onDisk.media.audio.map((/** @type {any} */ e) => [e.name, e.kind]), [["forest", "audio"]]);
    assert.equal(onDisk.media.video[0].file, "generated/video/br.mp4");
    // An empty prompt keeps the key set identical to a CLI-written entry.
    assert.equal(onDisk.media.video[0].prompt, "");
  });

  test("says what it inferred, and why", async () => {
    const dataPath = await writeProject({ video: ["lr-transform.mp4"], audio: ["ocean.mp3"] });
    const { lines } = await backfill(dataPath, true);
    assert.match(lines.join("\n"), /lr-transform\.mp4.*kind transform \(name ends -transform\); room living-room \(prefix lr\)/);
    assert.match(lines.join("\n"), /ocean\.mp3.*kind audio \(audio file\); room unset \(prefix ocean matches no room\)/);
  });

  test("leaves room unset rather than guessing when the prefix is ambiguous", async () => {
    const dataPath = await writeProject({
      // Both derive the prefix "lr", so a filename starting `lr-` names neither.
      rooms: [
        { id: "living-room", name: "Living Room", generations: [] },
        { id: "lounge-room", name: "Lounge Room", generations: [] },
      ],
      video: ["lr-day.mp4"],
    });
    const { onDisk, plan } = await backfill(dataPath);
    assert.equal("room" in onDisk.media.video[0], false);
    assert.match(plan.additions[0].detail, /prefix lr is ambiguous/);
  });

  test("--dry-run changes nothing", async () => {
    const dataPath = await writeProject({ video: ["lr-day.mp4"], audio: ["forest.mp3"] });
    const before = await readFile(dataPath, "utf-8");

    const { plan, lines, store } = await backfill(dataPath, true);
    assert.equal(plan.additions.length, 2);
    assert.equal(store.data.media, undefined);
    assert.equal(await readFile(dataPath, "utf-8"), before, "data.json must be byte-identical");
    assert.match(lines.join("\n"), /--dry-run: nothing written/);
  });

  test("is idempotent", async () => {
    const dataPath = await writeProject({ video: ["lr-day.mp4", "br.mp4"], audio: ["forest.mp3"] });
    const first = await backfill(dataPath);
    assert.equal(first.plan.additions.length, 3);

    const second = await backfill(dataPath);
    assert.equal(second.plan.additions.length, 0);
    assert.deepEqual(second.plan.registered.sort(), [
      "generated/audio/forest.mp3",
      "generated/video/br.mp4",
      "generated/video/lr-day.mp4",
    ]);
    assert.equal(second.onDisk.media.video.length, 2);
    assert.equal(second.onDisk.media.audio.length, 1);
  });

  test("never touches an entry that already exists", async () => {
    const dataPath = await writeProject({
      video: ["lr-day.mp4", "br.mp4"],
      media: {
        video: [
          {
            name: "lr-day",
            kind: "ambient",
            file: "generated/video/lr-day.mp4",
            prompt: "the real prompt someone wrote",
            room: "kitchen-bar",
            duration: 5,
            jobId: "job-1",
            timestamp: "2026-04-01T00:00:00.000Z",
          },
        ],
        audio: [],
      },
    });
    const { onDisk, plan } = await backfill(dataPath);

    assert.equal(plan.additions.length, 1);
    const kept = onDisk.media.video.find((/** @type {any} */ e) => e.name === "lr-day");
    assert.equal(kept.prompt, "the real prompt someone wrote");
    assert.equal(kept.room, "kitchen-bar", "an inferred room must not overwrite a recorded one");
    assert.equal(kept.jobId, "job-1");
    assert.equal(onDisk.media.video.length, 2);
  });

  // addMedia keys on name within a bucket, so registering the second of these
  // would delete the first one's entry.
  test("refuses to register a file whose name is already taken in that bucket", async () => {
    const dataPath = await writeProject({ video: ["br.mp4", "br.mov"] });
    const { plan, onDisk } = await backfill(dataPath);

    assert.equal(plan.additions.length, 1);
    assert.equal(plan.additions[0].file, "generated/video/br.mov");
    assert.equal(plan.conflicts.length, 1);
    assert.equal(plan.conflicts[0].file, "generated/video/br.mp4");
    assert.match(plan.conflicts[0].detail, /already belongs to generated\/video\/br\.mov/);
    assert.equal(onDisk.media.video.length, 1);
  });

  test("a video and an audio file may share a name", async () => {
    const dataPath = await writeProject({ video: ["forest.mp4"], audio: ["forest.mp3"] });
    const { plan, onDisk } = await backfill(dataPath);
    assert.equal(plan.additions.length, 2);
    assert.equal(plan.conflicts.length, 0);
    assert.equal(onDisk.media.video[0].name, "forest");
    assert.equal(onDisk.media.audio[0].name, "forest");
  });

  test("ignores dotfiles and anything that is not media", async () => {
    const dataPath = await writeProject({ video: [".DS_Store", "notes.txt", "lr-day.mp4"], audio: [".keep"] });
    const { plan } = await backfill(dataPath);
    assert.deepEqual(
      plan.additions.map((a) => a.file),
      ["generated/video/lr-day.mp4"],
    );
  });

  // The file was produced whenever it was produced; stamping the backfill run's
  // clock on it would sort an old video as the newest thing in the project.
  test("timestamps from the file's mtime", async () => {
    const dataPath = await writeProject({ video: ["lr-day.mp4"] });
    const when = new Date("2026-02-03T04:05:06.000Z");
    await utimes(join(dir, "generated", "video", "lr-day.mp4"), when, when);

    const { onDisk } = await backfill(dataPath);
    assert.equal(onDisk.media.video[0].timestamp, when.toISOString());
  });

  test("a project with no generated directories is not an error", async () => {
    const dataPath = join(dir, "data.json");
    await writeFile(dataPath, JSON.stringify({ lastUpdated: "", rooms: [] }));
    const config = loadConfig({ project: dir, apiKey: "unused" });
    const plan = await planBackfill(config, await Store.open(dataPath));
    assert.deepEqual(plan, { additions: [], conflicts: [], registered: [] });
  });
});

describe("the command surface", () => {
  const source = readFileSync(fileURLToPath(new URL("../../src/cli.js", import.meta.url)), "utf-8");

  // `designer studio` was silently lost once, when a concurrent edit to cli.js
  // overwrote it and nothing checked. Asserted against the source rather than by
  // running each command, because some of them (studio) are servers that never
  // exit — a dispatch test that spawns them hangs forever.
  const COMMANDS = ["generate", "video", "audio", "studio", "feedback", "backfill-media", "portfolio", "status"];

  test("every command is listed in the help and wired into the dispatcher", () => {
    for (const command of COMMANDS) {
      assert.ok(source.includes(`case "${command}":`), `"${command}" is not in the dispatcher`);
      assert.match(source, new RegExp(`^\\s{2}${command}\\s`, "m"), `"${command}" is not listed in the help`);
    }
  });
});
