# SDK probes

Evidence for [`../SDK-FEEDBACK.md`](../SDK-FEEDBACK.md). Each script isolates one
behaviour of `@comfyorg/sdk` against Comfy Cloud. They submit real jobs and spend
real credits.

```bash
cd .. && npm install
COMFY_API_KEY=comfyui-… node probes/probe-errors.mjs
```

| Script | Probes | Findings |
|---|---|---|
| `probe-errors.mjs` | 7 failure modes: bad key, missing file, unknown node, UI-format graph, flat dynamic combo, invalid enum, unwired input | 2 |
| `probe-live.mjs` | `events()` stream, `getDownloadUrl()`, `cancel()`, abort during `run()` | 1, 4 |
| `probe-abort.mjs` | decodes a `preview` payload; polls server state after a local abort | 1, 4 |
| `probe-progress.mjs` | full event dump incl. `progress.message` on a second partner node | 5 |

The reference photo paths point at the sample project; change `REF` to any local
image. Findings 3 and 6 (missing endpoints) were plain `curl` against
`cloud.comfy.org` plus a read of the SDK's `spec/openapi.yaml`.
