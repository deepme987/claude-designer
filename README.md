# Claude Designer

AI-powered interior design system using Claude Code + ComfyUI Cloud.

Take photos of your space. Claude does the rest — asks the right questions, generates dozens of design options, drives the conversation through iterations, and delivers a cinematic portfolio you can share.

## What You Get

- **60+ design explorations** across all your rooms
- **Interactive review interface** with before/after comparison
- **Cinematic portfolio page** with transformation videos, ambient audio, and slideshow navigation
- **Shopping guide** with color palettes, prioritized lists, and layout rules
- **One-click Vercel deploy** to share with anyone

## Requirements

- [Claude Code](https://claude.ai/code) (CLI or desktop app)
- Node.js 22+ and a [Comfy Cloud](https://cloud.comfy.org) API key
- Photos of your current space (phone photos work great)
- Python 3 (for local preview server)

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
3. Build a review interface at http://localhost:8080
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

## The Stack

- **Claude Code** — orchestration, design reasoning, HTML/CSS/JS
- **`designer` CLI** — generation, built on the [Comfy TypeScript SDK](https://github.com/Comfy-Org/comfy-typescript-sdk)
- **Comfy Cloud** — Nano Banana 2 (images), Kling 3.0 (video), ElevenLabs (sound)
- **Vanilla HTML/CSS/JS** — the review interface and portfolio have zero dependencies
- **Vercel** — one-click deploy (optional, $0-20/mo)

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

Run `designer --help` for the full surface, and `npm run typecheck` after editing
`src/` — the JS is type-checked via JSDoc, so there's no build step.

## License

MIT
