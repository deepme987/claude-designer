---
name: portfolio
description: Generate a cinematic interior design portfolio — transformation videos, ambient audio, before/after sliders, spacebar slideshow. Run after design is finalized.
argument-hint: "[optional: room to focus on]"
allowed-tools: Read Write Edit Bash Glob Grep Agent mcp__comfyui-cloud__upload_file mcp__comfyui-cloud__submit_workflow mcp__comfyui-cloud__get_job_status mcp__comfyui-cloud__get_output
---

# Interior Design Portfolio Generator

Create a cinematic scrollytelling portfolio page showcasing the finalized interior design.

## Pre-Flight

Before generating, verify these exist:
- `data.json` with final designs (generations with `*-final*` in their ID or title)
- Original "before" photos in `original/`
- The local HTTP server running (`python3 -m http.server 8080`)

If anything is missing, tell the user what's needed.

## What To Generate

### 1. Transformation Videos

For each room with a final design, generate a **Kling 3.0 First-Last-Frame** video:

```
Node: KlingOmniProFirstLastFrameNode
First frame: original room photo
Last frame: final design image
Prompt: "Room slowly transforms, [room-specific], magical transformation"
Settings: 1080p, 10 seconds
Save to: generated/video/{room}-transform.mp4
```

Also generate **ambient room videos** using `KlingOmniProImageToVideoNode`:
```
Upload each final design
Prompt: subtle movement matching room theme
Settings: 1080p, 5 seconds
Save to: generated/video/{room}.mp4
```

### 2. Ambient Audio

For each distinct theme across rooms, generate a soundscape:

```
Node: ElevenLabsTextToSoundEffects or StabilityAITextToAudio
Duration: 15-30 seconds
Save to: generated/audio/{theme}.mp3
```

Note: `get_output` only supports images. Download audio/video via:
```bash
curl -L "https://api.comfy.org/api/view?filename=FILENAME&type=output" \
  -H "Authorization: Bearer $API_KEY" -o output.mp4
```

### 3. Upscale Final Images

Design images are typically 512x384. Upscale for full-screen heroes:
```
Use GeminiNanoBanana2 with resolution: "4K"
Or local upscale: sips --resampleWidth 2048 input.png --out output-4k.png
Save to: generated/4k/{id}-4k.png
```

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
mkdir -p portfolio-deploy/original portfolio-deploy/generated/{4k,video,audio}
cp portfolio.html portfolio-deploy/index.html
cp original/* portfolio-deploy/original/
cp generated/*-final*.png generated/4k/* portfolio-deploy/generated/
cp generated/video/* portfolio-deploy/generated/video/
cp generated/audio/* portfolio-deploy/generated/audio/
# Copy exploration images used in filmstrip
cd portfolio-deploy && git init && git add -A
git commit -m "Portfolio: [project name]"
```

If `gh` CLI is available: `gh repo create [name] --private --source=. --push`

Tell the user: "Import this repo on Vercel, Framework: Other, Deploy."

## Parallel Execution

Minimize wait time — run simultaneously:
- **Agent 1**: Upload images + submit video workflows + poll + download
- **Agent 2**: Generate audio clips  
- **Agent 3**: Upscale images to 4K
- **Main thread**: Build portfolio.html

Total: ~10 minutes parallelized vs ~40 minutes sequential.

## Tone

This is a designer presenting to a client. Not a tech demo.
Let the images speak. Minimal text. Videos are the wow. Sliders are the proof. Shopping guide is the plan.
