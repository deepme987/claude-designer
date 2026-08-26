import { Comfy } from "@comfyorg/sdk";
const KEY = process.env.COMFY_API_KEY;
const client = new Comfy({ apiKey: KEY });

// ElevenLabs: a second, cheaper partner node — does it behave like Gemini?
const wf = client.workflows.fromJson({
  "1": { class_type: "ElevenLabsTextToSoundEffects", inputs: {
      text: "soft rain on a window, gentle", model: "eleven_sfx_v2",
      "model.duration": 5, "model.loop": true, "model.prompt_influence": 0.3,
      output_format: "mp3_44100_192" } },
  "2": { class_type: "SaveAudioAdvanced", inputs: {
      audio: ["1", 0], filename_prefix: "probe", format: "mp3", "format.quality": "320k" } },
});

const job = await client.submit(wf, { apiKey: KEY });
for await (const e of job.events()) {
  if (e.kind === "progress")
    console.log(`progress  value=${e.value} message=${JSON.stringify(e.message)} node=${JSON.stringify(e.currentNode)} step=${e.step}/${e.steps}`);
  else if (e.kind === "log") console.log(`log       [${e.level}] ${e.message}`);
  else if (e.kind === "preview") console.log(`preview   contentType=${JSON.stringify(e.contentType)} bytes=${e.data.length} text=${JSON.stringify(Buffer.from(e.data).toString("utf8").replace(/[\x00-\x1f]/g," ").trim())}`);
  else if (e.kind === "statusChange") { console.log(`status    ${e.status}`); if (["succeeded","failed"].includes(e.status)) break; }
  else console.log(e.kind, JSON.stringify(e).slice(0,120));
}
