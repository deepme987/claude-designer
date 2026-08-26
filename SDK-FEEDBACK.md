# Feedback: `@comfyorg/sdk` v0.1.5

Findings from building a real integration against Comfy Cloud, 2026-07-30/31.
Exercised: `submit`/`run`, assets (`fromFile`, dedup, reuse across a batch),
outputs (image/video/audio, `toFile`, `getDownloadUrl`), `events()`, `cancel()`,
`AbortSignal`, and seven deliberate failure modes. Partner (API) nodes only —
Gemini image, Kling video, ElevenLabs audio. No local models or samplers, so
nothing here speaks to the self-hosted sampler path.

Everything below was observed, not inferred; repro scripts listed at the end.

## Summary

| # | Finding | Owner | Severity |
|---|---|---|---|
| 1 | Aborting a wait doesn't cancel the job — it keeps running and billing | SDK | **High** |
| 2 | Node validation errors arrive as an unparsed JSON string inside a message field | SDK | **High** |
| 3 | No node catalog anywhere in API v2 — graph authoring is undiscoverable | Platform | **High** |
| 4 | `preview` events carry status *text* typed as `image/jpeg` | Backend + SDK | Medium |
| 5 | `progress.message` is always null; the useful text goes out as fake previews | Backend | Medium |
| 6 | No job listing — an unrecorded job id is unrecoverable | Platform | Medium |
| 7 | `run()` gives you no handle while the job is in flight, so you can't cancel it | SDK | Medium |
| 8 | `output.sizeBytes` is 0 and `contentType` empty on Cloud outputs | SDK/Backend | Low |
| 9 | No concurrency helper; every integrator writes the same pool | SDK | Low |
| 10 | Parity gaps vs the Python SDK (`Preview.to_pil`, `Job.urls`) | SDK | Low |

---

## 1. Aborting a wait doesn't cancel the job (High, SDK)

**Symptom.** `AbortSignal` and `timeoutMs` stop the client waiting. The job
continues to completion server-side and continues to bill.

**Evidence.** Local abort, then polling real server state from a *fresh* client:

```
wait aborted: DOMException
  +1s  server status: running
  +15s server status: running
  +30s server status: succeeded    ← work never stopped
```

**Why it matters.** The README section is titled "Cancellation and timeouts" and
says abort "stops both the in-flight request _and_ any internal wait". That's
accurate but the natural reading is that the *work* stops. It doesn't — only
`job.cancel()` does. Ctrl-C on a batch of 12 orphans 12 paid generations, and
(with finding 6) they're then unfindable. I had to write a SIGINT handler that
tracks every `Job` and cancels it explicitly; that feels like something the SDK
should own.

**Also.** The abort surfaces a raw `DOMException`, not a typed SDK error —
inconsistent with an otherwise well-typed error surface.

**Suggested fix.** Either (a) an opt-in `cancelOnAbort: true` on `run`/`wait`, or
(b) at minimum a prominent doc callout: *"aborting stops you waiting, not the
job; call `job.cancel()` to stop the work."* Wrapping the abort in a typed
`Aborted` error would round it out.

## 2. Node validation errors arrive as an unparsed JSON string (High, SDK)

**Symptom.** Three genuinely different mistakes are indistinguishable:

| Mistake | Class | `.code` | `.error.node_id` |
|---|---|---|---|
| dynamic-combo field sent flat | `JobFailed` | `node_execution_error` | `null` |
| invalid enum value | `JobFailed` | `node_execution_error` | `null` |
| required image input left unwired | `JobFailed` | `node_execution_error` | `null` |

The actual diagnosis is double-nested — a JSON document embedded as a *string*
inside `.error.message`:

```
"Failed to send prompt request: request returned error status 400:
 {\"error\": {\"type\": \"prompt_outputs_failed_validation\", ...},
  \"node_errors\": {\"2\": {\"errors\": [{\"type\": \"value_not_in_list\",
                                          \"message\": \"Value not in list\", ...}]}}}"
```

**Why it matters.** To learn *which node* and *which field*, I string-parsed a
400 body out of a message field. The information is right there —
`node_errors` is keyed by node id `"2"` — while the typed `class_type` and
`node_id` fields sit `null`. This is the difference between a 10-second fix and
a 5-minute one, and it recurs constantly while authoring a graph. It also costs a
full round trip: validation happens after dispatch, so you wait 10–40s to find
out you typo'd an enum.

**Suggested fix.** Parse `node_errors` in the low layer and raise a typed
`WorkflowValidationFailed` carrying `nodeId`, `classType`, `field`, and `reason`.
This is pure client-side work on a payload you already receive — the single
highest-leverage change on this list.

## 3. No node catalog anywhere in API v2 (High, Platform)

**Symptom.** The complete v2 surface is nine operations:

```
POST   /api/v2/assets              POST /api/v2/jobs
POST   /api/v2/assets/from-hash    GET  /api/v2/jobs/{id}
HEAD   /api/v2/assets/by-hash/{h}  GET  /api/v2/jobs/{id}/events
GET    /api/v2/assets/{id}         POST /api/v2/jobs/{id}/cancel
GET    /api/v2/assets/{id}/content
```

No node catalog, no model list, no templates. I probed directly:

```
404  /api/v2/nodes    404  /api/v2/object_info    404  /api/v2/models
200  /object_info   ← SPA shell HTML, not an API (false positive)
```

**Why it matters.** From the SDK alone you cannot answer "what is this node
called", "what are its inputs", or "is it deprecated". You must already possess a
correct graph. In this port, *every single error I made was a schema error* —
two deprecated nodes, one dotted-vs-flat field convention, one enum whose
advertised option list was the union of two mutually exclusive sets. The MCP
server's `search_nodes`/`get_node` resolved all four; the SDK could not have.

This is a platform gap rather than an SDK bug, but it determines the SDK's
positioning. "Submit a workflow, stream its progress, get your outputs" reads
like the whole job, and for *running a known graph* it is. For *authoring* one it
isn't, and nothing says so.

**Suggested fix.** A read-only `GET /api/v2/nodes` + `GET /api/v2/nodes/{class_type}`
would close it. Short of that, state in the README that graph authoring is out of
scope and point at the MCP server or the UI's export.

## 4 & 5. The event stream mislabels its only useful signal (Medium)

**Symptom.** `Preview` is typed `{ contentType: string, data: Uint8Array }` and
arrives declaring `image/jpeg` — inviting `new Blob([data], {type: contentType})`.
For partner nodes it is not an image:

```
52-65 bytes; first bytes: 00 00 00 03 00 00 00 01 32 53 74 61
JPEG SOI (ffd8)? false
utf8: "…Status: Uploading reference images\nTime elapsed: 2s"
```

It's a human-readable status line behind an 8-byte header. Meanwhile the channel
built for exactly this is empty — across a full job, every `progress` event:

```
progress  value=0  message=null  node=null  step=null/null
progress  value=1  message=null  node=null  step=null/null
```

Reproduced on **two unrelated partner nodes** (Gemini image, ElevenLabs audio),
so it's systemic to the partner path rather than one node misbehaving. On a 43s
Gemini job: 39 events, of which 34 were these pseudo-previews and 3 were
`progress` carrying value 0→1→1 and nothing else.

**Why it matters.** A consumer following the types renders garbage; a consumer
wanting progress finds nothing usable and falls back to a spinner. The genuinely
good information — a phase name plus elapsed time — is only reachable by
decoding a field the type system says is an image. I do this now (regex the text
out, dedupe on the phase) and the resulting UX is good, but only because I went
looking after noticing 52-byte "JPEGs".

Note this affects the Python SDK too, and worse: its `Preview.to_pil()` will
simply fail on these bytes.

**Suggested fix.** Backend: put the status line in `progress.message`, which is
already specified and already plumbed through both SDKs. If the preview channel
must carry it, set an honest `contentType` (`text/plain`) so consumers can
branch. SDK: consider lifting non-image previews into the existing `Log` event
rather than passing the mislabel through.

## 6. No job listing (Medium, Platform)

There is no `GET /api/v2/jobs`. If a client dies between submit and persisting
the returned id, that job is unreachable — you cannot enumerate, search, or
recover its outputs, and it will run to completion and bill. Compounds finding 1:
an interrupted batch leaves jobs that are simultaneously still billing and
unfindable. I now persist `jobId` immediately after submit, but that's a
workaround for a missing endpoint.

## 7. `run()` gives you no handle while the job runs (Medium, SDK)

`run()` returns the `Job` only after it reaches a terminal state. So with `run()`
alone there is no way to call `cancel()` on the thing you're currently waiting
for — the exact moment you need it. I had to drop to `submit()` + `wait()` purely
to obtain the handle, which also meant re-implementing `run()`'s "throw if not
succeeded" logic.

**Suggested fix.** An `onSubmit?: (job: Job) => void` callback on `run()`, or
document `submit()`+`wait()` as the cancellable pattern.

## 8. Output metadata is empty on Cloud (Low)

`output.sizeBytes` is `0` and `output.contentType` is `""` for Cloud outputs
(observed on png, mp4, mp3). You can't preflight a download, show a progress bar,
or branch on type without fetching. `getDownloadUrl()` + a `HEAD` works around it.

## 9. No concurrency helper (Low, SDK)

Neither SDK offers batching or a bounded-concurrency runner, so every integrator
who submits more than one job writes the same pool with the same
"one failure shouldn't kill the batch" semantics. Reasonable to leave out of v1,
but it's the first thing I needed after the quickstart and I'd guess that
generalises. A `client.runAll(workflows, { concurrency })` returning settled
results would cover most of it.

## 10. Parity with the Python SDK (Low)

The README says it mirrors `comfy-sdk`. Mostly true. Deltas noticed:

- Python `Preview` has `to_pil()`; TS hands back raw `Uint8Array`. (Given
  finding 4, TS is accidentally the safer of the two.)
- Python `Job` exposes a `urls` property (self/cancel/events); TS doesn't.
- TS has `assets.get(assetId)` for rehydrating a committed asset; not documented
  on the Python side.
- Python ships sync + async; TS collapses to async. Correct call, well explained.

## Packaging note

Node ≥22, ESM-only, browser explicitly out of scope for v1. Worth flagging that
this rules out submitting from a browser app — for anything with a web review UI
you need a server hop. `getDownloadUrl()` handles the *display* half nicely
(signed, self-authorizing, range-capable — verified an anonymous ranged `GET`
returning 206), so it's specifically submission that's blocked. Is browser
support on the roadmap, or is a server-side hop the intended architecture?

---

## What's genuinely good

Worth saying plainly, because the list above is all problems:

- **Asset dedup** — blake3 + probe + conditional upload, completely invisible.
  One reference photo shared across a batch commits once; re-runs upload nothing.
  This deleted an entire category of bookkeeping and I never had to think about it.
- **Uniform output handling** — png, mp4, and mp3 all download through
  `output.toFile()`. The integration this replaced had a documented
  `curl /api/view` workaround with a hand-passed key because the MCP tool was
  images-only. That's now gone.
- **Protocol-level typed errors** — `Unauthorized`, `InvalidWorkflow`,
  `WorkflowFormatUi` are exactly right: clear, specific, actionable.
- **The UI-format guard** — catching the wrong-Save-button mistake *client-side*,
  before any request, is a genuinely thoughtful touch.
- **`getDownloadUrl()`** — underrated. Signed, self-authorizing, range-capable.
- **`cancel()`** — works and sticks (verified `canceled` 60s later).
- **Injectable `fetch` + `clientInfo`** — testability and attribution both
  considered up front.
- **Honest docs** — the caveats (SSE has no replay cursor, polling stays
  authoritative, `run()` is simpler if you only want the result) are stated
  rather than glossed. Rare and appreciated.

The core shape — `fromJson` → `setInput` → `run` → `getOutputs` → `toFile` — is
right, and the happy path worked on the first attempt from the README alone.

---

## Repro

Scripts in the session scratchpad, runnable with `COMFY_API_KEY` set:

- `probe-errors.mjs` — seven failure modes (findings 2, and the good typed errors)
- `probe-live.mjs` — `events()`, `getDownloadUrl()`, `cancel()`
- `probe-abort.mjs` — preview payload decode + abort-vs-cancel (findings 1, 4)
- `probe-progress.mjs` — `progress.message` on a second partner node (finding 5)

Endpoint probes for finding 3 were plain `curl` against `cloud.comfy.org`;
the v2 surface was read from `spec/openapi.yaml` (`Comfy API v2 2.0.0`).
