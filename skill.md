---
name: portfolio
description: Generate a cinematic portfolio page showcasing the final interior design, with transformation videos, ambient audio, before/after sliders, and spacebar slideshow navigation. Use after the design is finalized.
---

# Portfolio Generation Skill

Generate an immersive cinematic portfolio page that showcases the final interior design as a scrollytelling experience.

## When to Use

Trigger this when:
- The user says "create the portfolio" or "make the showcase"
- All rooms have a locked final design
- The user invokes `/portfolio`

## Pre-Flight Check

Before generating, verify:
1. Each room has a final design image (named `*-final*` in data.json)
2. Original "before" photos exist in `original/`
3. The local HTTP server is running
4. data.json has feedback recorded on final designs

If anything is missing, tell the user what's needed before proceeding.

## Step 1: Generate Transformation Videos

For each room with a final design, generate a Kling 3.0 First-Last-Frame transformation video:

1. Upload the original photo + final design to Comfy Cloud
2. Submit `KlingOmniProFirstLastFrameNode` workflow:
   - First frame: original photo
   - Last frame: final design
   - Prompt: "Room slowly transforms, [room-specific description], magical transformation"
   - Settings: 1080p, 10 seconds
3. Save to `generated/video/{room}-transform.mp4`

Also generate ambient room videos using `KlingOmniProImageToVideoNode`:
- Upload each final design
- Prompt with subtle movement matching the room's theme
- Save to `generated/video/{room}.mp4`

## Step 2: Generate Ambient Audio

For each distinct theme/mood across the rooms, generate an ambient soundscape:

1. Use `ElevenLabsTextToSoundEffects` or `StabilityAITextToAudio`
2. Prompt with the room's atmosphere (e.g., "peaceful forest ambiance with birds and wind")
3. 15-30 second clips, loopable
4. Save to `generated/audio/{theme}.mp3`

Note: MCP `get_output` doesn't support audio/video — download via Comfy Cloud API directly.

## Step 3: Upscale Final Images

The design images are typically 512x384. Upscale for full-screen hero display:

1. Use `GeminiNanoBanana2` with `resolution: "4K"` or local upscaling
2. Save to `generated/4k/{id}-4k.png`

## Step 4: Build portfolio.html

Create a single self-contained HTML file with these sections:

### 4.1 Hero Section (full viewport)
- Background: transformation video of the main room (autoplay, muted, no loop)
- On video end: auto-scroll to next section
- Fallback: 4K static image with subtle CSS zoom
- Title, subtitle, scroll indicator

### 4.2 The Concept
- Brief narrative about the overall design theme
- Visual flow diagram showing room-to-room journey
- Colored nodes for each room's theme

### 4.3 The Canvas
- Grid of desaturated "before" photos
- Brief text about the starting point

### 4.4 The Exploration (optional, if 20+ designs were generated)
- Horizontal scrolling filmstrip of key exploration images
- Overlay user's feedback quotes on each
- Highlight breakthrough moments

### 4.5 Room Sections (one per room)
For major rooms (high priority):
- Full-viewport hero with transformation video
- Before/after drag slider (CSS clip-path)
- Color palette swatches
- Narrative text about the design concept
- Day vs night comparison (if both exist)
- Key shopping items as cards
- Ambient video clip (if generated)

For minor rooms:
- Side-by-side before/after (no slider)
- Brief narrative

### 4.6 The Complete Journey
- All final images in a horizontal row
- Theme gradient bar
- Tagline with stats ("X explorations. Y rooms. 1 story.")

### 4.7 Shopping Guide
- Accordion sections per room
- Before/after images
- Color palettes
- Prioritized item lists

### 4.8 Footer
- "Designed with AI using ComfyUI Cloud"

### Technical Requirements
- Single HTML file, zero dependencies
- Georgia serif headings, system sans-serif body
- CSS custom properties for the theme color system
- `IntersectionObserver` for scroll-triggered animations
- Before/after slider: `clip-path` + pointer/touch drag
- Videos: `<video autoplay muted playsinline>`, no loop, auto-scroll on end
- Audio: crossfade between room themes, user-toggled Sound button
- Spacebar slideshow navigation (space = next, shift+space = prev)
- Responsive breakpoints at 768px, 640px, 480px
- Lazy loading on all images

## Step 5: Prepare for Deployment

1. Create a deploy directory with just the portfolio files:
```
portfolio-deploy/
├── index.html (renamed from portfolio.html)
├── original/ (before photos)
├── generated/
│   ├── (final design images)
│   ├── 4k/ (upscaled versions)
│   ├── video/ (transformation + ambient)
│   └── audio/ (soundscapes)
```

2. Init git repo, create initial commit
3. If `gh` CLI is available, create a private GitHub repo and push
4. Tell the user: "Import this repo on Vercel → Framework: Other → Deploy"

## Parallel Execution Strategy

To minimize wait time, run these in parallel:
- **Background Agent 1**: Upload images + submit all video workflows + poll + download
- **Background Agent 2**: Generate audio clips
- **Main thread**: Build portfolio.html while media generates

Videos typically take 2-5 minutes each. Audio takes 1-2 minutes. The HTML can be built in ~30 seconds. Total time: ~10 minutes if parallelized.

## Tone & Presentation

The portfolio should feel like:
- A high-end interior design firm presenting to a client
- Clean, spacious, elegant typography
- Let the images speak — minimal text
- The videos are the "wow" moments
- The before/after sliders are the "proof"
- The shopping guide is the "action plan"

Don't make it feel like a tech demo. Make it feel like art direction.
