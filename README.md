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
- [ComfyUI Cloud MCP server](https://github.com/comfyui-cloud/comfyui-mcp-server) configured
- Photos of your current space (phone photos work great)
- Python 3 (for local preview server)

## Getting Started

### Step 1: Set Up Your Project

```bash
mkdir -p my-home/original
cp -r claude-designer/CLAUDE.md my-home/
cp -r claude-designer/templates/ my-home/templates/
cp claude-designer/skill.md my-home/.claude/skills/portfolio.md  # if using skills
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
- **ComfyUI Cloud** — Nano Banana 2 (images), Kling 3.0 (video), ElevenLabs/Stable Audio (sound)
- **Vanilla HTML/CSS/JS** — zero dependencies
- **Vercel** — one-click deploy (optional, $0-20/mo)

## License

MIT
