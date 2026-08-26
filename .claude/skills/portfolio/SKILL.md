---
name: portfolio
description: Generate a cinematic interior design portfolio — transformation videos, ambient audio, before/after sliders, spacebar slideshow. Run after design is finalized.
argument-hint: "[optional: room to focus on]"
allowed-tools: Read Write Edit Bash Glob Grep Agent
---

# Interior Design Portfolio Generator

Create a cinematic scrollytelling portfolio page showcasing the finalized interior design.

## Pre-Flight

Before generating, verify these exist:
- `data.json` with final designs (generations with `*-final*` in their ID or title)
- Original "before" photos in `original/`
- The local HTTP server running (`python3 -m http.server 8080`)
- The `designer` CLI works — `designer status` should list the rooms

If anything is missing, tell the user what's needed.

## What To Generate

### 1. Transformation Videos

For each room with a final design, one before→after morph:

```bash
designer video --kind transform --name {room}-transform --room {room} \
  --from original/{room}.JPG --to generated/{id}-final.png \
  --duration 10 --resolution 1080p \
  --prompt "Room slowly transforms, [room-specific], magical transformation"
```

And an ambient clip per room — the still design given subtle life:

```bash
designer video --kind ambient --name {room} --room {room} \
  --to generated/{id}-final.png --duration 5 --resolution 1080p \
  --prompt "[subtle movement matching room theme]"
```

Land in `generated/video/{name}.mp4`, recorded under `media.video` in data.json.

### 2. Ambient Audio

One soundscape per distinct theme across rooms:

```bash
designer audio --name {theme} --duration 20 \
  --prompt "Peaceful forest ambiance, birds, wind, distant creek"
```

Lands in `generated/audio/{name}.mp3`, recorded under `media.audio`. Loops
seamlessly by default, which is what the crossfading portfolio player wants —
pass `--no-loop` only for one-shot stings.

### 3. Hero Images

**No upscaling step.** `designer generate` writes the model's native output, which
is ~2390×1792 at `--resolution 2K` — already full-screen hero material. If you want
more, regenerate the final at 4K rather than interpolating:

```bash
designer generate --room living-room --resolution 4K \
  --reference generated/lr-final.png --title "lr-final at 4K" \
  --prompt "[the final design's exact prompt]" --reasoning "4K hero for portfolio"
```

(Older projects may have a `generated/4k/` folder of `sips`-upscaled 512px images
from before the CLI existed. Those are soft — regenerate instead of reusing them.)

### 4. Build portfolio.html

Create a single self-contained HTML file with:

**Hero** (full viewport)
- Transformation video background (autoplay, muted, NO loop)
- On video end: auto-scroll to next section (600ms pause at final frame)
- Fallback: 4K image with CSS zoom animation
- Title, subtitle, scroll indicator

**The Concept**
- Brief narrative about the design theme
- Flow diagram: room-to-room journey with colored nodes

**The Canvas**
- Desaturated grid of "before" photos
- Brief text about the starting point

**The Exploration** (if 20+ designs were generated)
- Horizontal scrolling filmstrip of key iterations
- User's feedback quotes overlaid on each
- CSS scroll-snap

**Room Sections** (one per major room)
- Full-viewport hero with transformation video
- Before/after drag slider (CSS `clip-path` + pointer events)
- Color palette swatches
- Narrative text
- Shopping highlights as cards

**Minor rooms**: side-by-side before/after, brief text

**Complete Journey**: all finals in a row, theme gradient, stats tagline

**Shopping Guide**: accordion sections per room

**Footer**: "Designed with AI using ComfyUI Cloud"

**Technical must-haves:**
- Zero external dependencies
- Georgia serif headings, system sans-serif body
- `IntersectionObserver` for scroll animations + video pause/play
- Before/after: `clip-path: inset()` controlled by drag
- Spacebar = next section, Shift+Space = previous
- Audio: crossfade between room themes, Sound button (starts muted)
- Videos: no loop, reset on re-enter viewport, auto-scroll on end
- Responsive: 768px, 640px, 480px breakpoints
- `loading="lazy"` on all images

### 5. Prepare for Deploy

```bash
mkdir -p portfolio-deploy/original portfolio-deploy/generated/{video,audio}
cp portfolio.html portfolio-deploy/index.html
cp original/* portfolio-deploy/original/
cp generated/*-final*.png portfolio-deploy/generated/
cp generated/video/* portfolio-deploy/generated/video/
cp generated/audio/* portfolio-deploy/generated/audio/
# Copy exploration images used in filmstrip
cd portfolio-deploy && git init && git add -A
git commit -m "Portfolio: [project name]"
```

Full-resolution PNGs are several MB each — check the total before pushing, and
downscale the filmstrip/exploration images (the heroes should stay native).

If `gh` CLI is available: `gh repo create [name] --private --source=. --push`

Tell the user: "Import this repo on Vercel, Framework: Other, Deploy."

## Parallel Execution

Videos are the long pole (a few minutes each). Start them all in the background
first, then build the page while they render:

```bash
for room in living-room bedroom kitchen-bar; do
  designer video --kind transform --name "$room-transform" --room "$room" \
    --from "original/$room.JPG" --to "generated/$room-final.png" \
    --prompt "..." &
done
designer audio --name forest --prompt "..." &
wait
```

Each command owns its own job and writes data.json atomically, so running them
concurrently is safe. Build `portfolio.html` while they run — the markup only
needs the file paths, which are known in advance from `--name`.

## Tone

This is a designer presenting to a client. Not a tech demo.
Let the images speak. Minimal text. Videos are the wow. Sliders are the proof. Shopping guide is the plan.
