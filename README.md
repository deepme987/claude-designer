# Claude Designer

**A Comfy Vibe — a side project built on Comfy Cloud. Not an official Comfy
product, and not maintained by Comfy Org.**

Photograph a room. Get it redesigned eight different ways, on your own Comfy
account. Keep what works, refine it, move to the next room.

It runs on your own Comfy account and spends your own credits. Everything stays
on your machine. Rough edges are part of it — and questions about this app are
not Comfy's to answer.

```bash
npm install
npm start          # http://127.0.0.1:4400
```

Connect a Comfy API key, name a project, drag in photos. That's the whole setup.

## How it works

```
your photo  →  eight design directions, composed against THAT room
            →  each rendered on Comfy Cloud, landing as they finish
            →  keep / pass / note
            →  refine a favourite: "swap the rug for jute"  →  same room, one change
```

Every prompt carries the room's own constraints — same walls, windows, floor,
built-ins, camera angle — plus anything you said stays ("the standing desk") and
anything you never want to see ("leather"). A redesign that invents a different
room is worthless, so those rules are not optional and not per-prompt.

Refining starts from the design you picked rather than from your photo, which is
what keeps everything you already approved.

### Your key stays on the server

The browser never sees a Comfy key and never talks to Comfy. The SDK runs
server-side. The key is held in memory, never written to disk by the app, and
never sent back to the browser — put it in `.env` if you want it to survive a
restart.

The server binds to 127.0.0.1 and refuses any request whose `Host` header says
otherwise, because binding alone does not stop a web page from pointing a
hostname it controls at your loopback address.

### Where things live

Projects go in `~/.claude-designer/projects/<project>/`, one `project.json` plus
the photos you uploaded and the designs that came back. Nothing else touches
those files, so there is no format to learn and nothing to keep in sync.

## The CLI

The app is the product; the CLI is what it grew out of, and it is still there for
driving a design session from Claude Code — batch generation, video, audio, and a
read-only review surface over a project directory.

```bash
designer app          # the product
designer studio       # review a CLI-created project directory
designer --help       # everything else
```

## Requirements


- Node.js 22+
- A [Comfy Cloud](https://cloud.comfy.org) account with an active subscription —
  without one, Comfy answers `402 Subscription required to queue workflows` and
  nothing can render
- [Claude Code](https://claude.ai/code), only for the CLI workflow
- Photos of your current space (phone photos work great)

Optional: the ComfyUI Cloud MCP server, for node/template discovery during a
session. Generation itself does not need it — that runs through the `designer`
CLI in this repo.

## Getting Started

### Step 1: Set Up Your Project

```bash
mkdir -p my-home/original
cp -r claude-designer/CLAUDE.md my-home/
cp -r claude-designer/templates/ my-home/templates/
cp -r claude-designer/.claude my-home/.claude   # the /portfolio skill

# Install the generation CLI (once)
cd claude-designer && npm install && cd ..

# Your Comfy Cloud key, beside data.json
echo 'COMFY_API_KEY=comfyui-...' > my-home/.env
```

### Step 2: Take Photos

Photograph every room you want to redesign. Phone photos are perfect. Name them clearly:

```
my-home/original/
├── living-room.jpg
├── bedroom.jpg
├── kitchen.jpg
├── bathroom.jpg
└── (any other rooms)
```

**Tips for good photos:**
- Stand in the doorway and capture the whole room
- Include windows — the natural light matters
- Don't clean up first — Claude needs to see the real state
- Take one photo per room (you can add more angles later)

### Step 3: Start Claude

```bash
cd my-home
claude
```

Then just say:

> "I want to redesign my apartment. Here are photos of each room in the original/ folder. Help me figure out a design direction."

**That's it.** Claude will take it from here:

1. Look at every photo and catalog what's in each room
2. Ask you targeted questions about your lifestyle, preferences, and constraints
3. Start the review app at http://127.0.0.1:4321
4. Generate 10+ diverse design options for your main room
5. Ask for your reactions and iterate
6. Expand to other rooms once the direction is clear
7. Create a shopping guide with everything you need to buy
8. Build a cinematic portfolio page you can share (use `/portfolio` to trigger this)

### Step 4: Deploy (Optional)

When the portfolio is ready:

```bash
# Claude will create a deploy-ready folder
# Push to GitHub, connect to Vercel, done
```

## How It Works

```
You: photos + "redesign my place"
  ↓
Claude: catalogs space, asks lifestyle questions
  ↓
Claude: generates 10 diverse design directions
  ↓
You: "I like this one" / "too dark" / "more plants"
  ↓
Claude: refines, generates 5 more options
  ↓
(repeat 3-4 rounds)
  ↓
Claude: locks final design, creates shopping guide
  ↓
Claude: /portfolio → cinematic showcase with videos + audio
  ↓
Deploy to Vercel → share with friends
```

## What Claude Needs From You

| When | What to Share |
|------|--------------|
| **Start** | Photos of your rooms. That's it. |
| **Round 1** | Answer Claude's questions about lifestyle, style, budget |
| **Each round** | Honest reactions: "love it", "hate it", "more like this but less X" |
| **Final** | Confirm the locked design before portfolio generation |

You don't need to know what style you want. You don't need design vocabulary. Just react honestly to what you see. Claude figures out the pattern.

## The review app

```bash
designer studio          # http://127.0.0.1:4321
```

Two things worth knowing about how it treats your data.

**It never writes `data.json`.** That file belongs to Claude and the `designer`
CLI, whose store loads it whole and writes it back whole — two writers would mean
last-writer-wins on the entire document, and a batch of ten saves about thirty
times. Studio keeps your reactions in `reactions.json` beside it, which it owns
alone. Nothing you click can cost you a generation.

**It shows you what is actually there.** Media is discovered on disk rather than
read from a manifest, so a video that has not been generated renders nothing
instead of a poster image pretending to be one.

It binds to `127.0.0.1` only. It serves files from your project directory and has
no authentication; it is not something to expose on a network.

## The Stack

- **Claude Code** — orchestration and design reasoning
- **`designer` CLI** — generation, built on the [Comfy TypeScript SDK](https://github.com/Comfy-Org/comfy-typescript-sdk)
- **Comfy Cloud** — Nano Banana 2 (images), Kling 3.0 (video), ElevenLabs (sound)
- **Preact via an import map** — the app is real ES modules with no bundler and
  no build step; `node --test` and Playwright cover it

## The `designer` CLI

Claude drives this during a session; you rarely type it yourself. It exists so that
generating a design is one command instead of a hand-assembled workflow JSON and a
poll loop.

```bash
designer generate --room living-room --spec round1.json   # a whole round, in parallel
designer video --kind transform --name living --from original/living.JPG --to generated/lr-final.png --prompt "..."
designer audio --name forest --prompt "Peaceful forest ambiance" --duration 20
designer feedback --id lr-003 --text "Too dark, love the rug"
designer status
```

What the SDK buys over calling the API by hand:

| | Before | Now |
|---|---|---|
| A round of 10 designs | 10 × (upload → submit → poll → fetch), serial | one `--spec` call, parallel |
| Reference photo uploads | one per generation | one per batch (content-hash dedup) |
| Image resolution | 512×384 preview | native ~2390×1792 |
| Video/audio download | `curl /api/view` with a hand-passed key | same output handle as images |
| data.json | hand-edited between jobs | written atomically as each job lands |
| A failed job | can wedge the batch | recorded as `failed`, batch continues |

Run `designer --help` for the full surface. After editing anything:

```bash
npm run check     # typecheck + unit tests + end-to-end
```

The JS is type-checked through JSDoc, so there is no build step anywhere.

## License

MIT
