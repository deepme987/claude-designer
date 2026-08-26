/**
 * API-format workflow graphs, one builder per thing we generate.
 *
 * These used to live as JSON templates in CLAUDE.md, copied and hand-edited per
 * generation. Here they are functions with named arguments, so a typo in a node
 * field is a local failure instead of a job that runs for 40 seconds and then
 * errors server-side.
 *
 * Node choices track the live Comfy Cloud catalog as of 2026-07:
 * `GeminiNanoBanana2` and `SaveAudio` are both deprecated and are NOT used here
 * — the current nodes are `GeminiNanoBanana2V2` and `SaveAudioAdvanced`.
 *
 * A note on dynamic combos: several current nodes (`model` on Nano Banana 2,
 * `format` on Save Audio, `storyboards` on Kling) select a variant and then take
 * that variant's settings as dotted sub-fields — `model.resolution`, not
 * `resolution`. Sending them flat fails with `required_input_missing`.
 *
 * Image inputs are left as `null` placeholders and filled by the caller with
 * `workflow.setInput(nodeId, field, asset)`; the SDK substitutes a `core/ASSET`
 * reference at submit time.
 */

/** Node ids are fixed per graph so callers know which node to pull outputs from. */
export const NODES = {
  image: { load: "1", generate: "2", save: "3" },
  transform: { loadFirst: "1", loadLast: "2", generate: "3", save: "4" },
  ambient: { load: "1", generate: "2", save: "3" },
  audio: { generate: "1", save: "2" },
};

const NANO_BANANA_MODEL = "Nano Banana 2 (Gemini 3.1 Flash Image)";
const KLING_MODEL = "kling-v3-omni";

/**
 * Nano Banana 2 image edit, driven by one reference photo.
 *
 * @param {object} options
 * @param {string} options.prompt
 * @param {number} options.seed
 * @param {string} [options.filenamePrefix]
 * @param {"1K"|"2K"|"4K"} [options.resolution]
 * @param {string} [options.aspectRatio] `auto` matches the reference photo.
 * @param {"MINIMAL"|"HIGH"} [options.thinkingLevel]
 * @returns {Record<string, unknown>}
 */
export function imageGraph({
  prompt,
  seed,
  filenamePrefix = "design",
  resolution = "2K",
  aspectRatio = "auto",
  thinkingLevel = "HIGH",
}) {
  const n = NODES.image;
  return {
    [n.load]: { class_type: "LoadImage", inputs: { image: null } },
    [n.generate]: {
      class_type: "GeminiNanoBanana2V2",
      inputs: {
        prompt,
        model: NANO_BANANA_MODEL,
        "model.aspect_ratio": aspectRatio,
        "model.resolution": resolution,
        "model.thinking_level": thinkingLevel,
        "model.images.image_1": [n.load, 0],
        seed,
        response_modalities: "IMAGE",
      },
    },
    [n.save]: {
      class_type: "SaveImage",
      inputs: { images: [n.generate, 0], filename_prefix: filenamePrefix },
    },
  };
}

/**
 * Kling first-last-frame video: the before photo morphs into the final design.
 *
 * @param {object} options
 * @param {string} options.prompt
 * @param {number} options.seed
 * @param {number} [options.duration] Seconds, 3-15.
 * @param {"4k"|"1080p"|"720p"} [options.resolution]
 * @param {string} [options.filenamePrefix]
 * @returns {Record<string, unknown>}
 */
export function transformVideoGraph({
  prompt,
  seed,
  duration = 10,
  resolution = "1080p",
  filenamePrefix = "video/transform",
}) {
  const n = NODES.transform;
  return {
    [n.loadFirst]: { class_type: "LoadImage", inputs: { image: null } },
    [n.loadLast]: { class_type: "LoadImage", inputs: { image: null } },
    [n.generate]: {
      class_type: "KlingOmniProFirstLastFrameNode",
      inputs: {
        model_name: KLING_MODEL,
        prompt,
        duration,
        first_frame: [n.loadFirst, 0],
        end_frame: [n.loadLast, 0],
        resolution,
        storyboards: "disabled",
        generate_audio: false,
        seed,
      },
    },
    [n.save]: {
      class_type: "SaveVideo",
      inputs: {
        video: [n.generate, 0],
        filename_prefix: filenamePrefix,
        format: "mp4",
        codec: "h264",
      },
    },
  };
}

/**
 * Kling image-to-video: a still design given subtle life (drifting light, leaves).
 *
 * @param {object} options
 * @param {string} options.prompt
 * @param {number} options.seed
 * @param {number} [options.duration] Seconds, 3-15.
 * @param {"4k"|"1080p"|"720p"} [options.resolution]
 * @param {"16:9"|"9:16"|"1:1"} [options.aspectRatio]
 * @param {string} [options.filenamePrefix]
 * @returns {Record<string, unknown>}
 */
export function ambientVideoGraph({
  prompt,
  seed,
  duration = 5,
  resolution = "1080p",
  aspectRatio = "16:9",
  filenamePrefix = "video/ambient",
}) {
  const n = NODES.ambient;
  return {
    [n.load]: { class_type: "LoadImage", inputs: { image: null } },
    [n.generate]: {
      class_type: "KlingOmniProImageToVideoNode",
      inputs: {
        model_name: KLING_MODEL,
        prompt,
        aspect_ratio: aspectRatio,
        duration,
        reference_images: [n.load, 0],
        resolution,
        storyboards: "disabled",
        generate_audio: false,
        seed,
      },
    },
    [n.save]: {
      class_type: "SaveVideo",
      inputs: {
        video: [n.generate, 0],
        filename_prefix: filenamePrefix,
        format: "mp4",
        codec: "h264",
      },
    },
  };
}

/**
 * ElevenLabs ambient soundscape, saved as mp3.
 *
 * @param {object} options
 * @param {string} options.prompt
 * @param {number} [options.duration] Seconds, 0.5-30.
 * @param {boolean} [options.loop] Seamless loop — what you want for room ambience.
 * @param {number} [options.promptInfluence] 0-1.
 * @param {string} [options.filenamePrefix]
 * @returns {Record<string, unknown>}
 */
export function audioGraph({
  prompt,
  duration = 20,
  loop = true,
  promptInfluence = 0.3,
  filenamePrefix = "audio/ambient",
}) {
  const n = NODES.audio;
  return {
    [n.generate]: {
      class_type: "ElevenLabsTextToSoundEffects",
      inputs: {
        text: prompt,
        model: "eleven_sfx_v2",
        "model.duration": duration,
        "model.loop": loop,
        "model.prompt_influence": promptInfluence,
        output_format: "mp3_44100_192",
      },
    },
    [n.save]: {
      class_type: "SaveAudioAdvanced",
      inputs: {
        audio: [n.generate, 0],
        filename_prefix: filenamePrefix,
        format: "mp3",
        // `format.quality` advertises the union of the mp3 and opus lists;
        // only V0/128k/320k are actually valid for mp3.
        "format.quality": "320k",
      },
    },
  };
}
