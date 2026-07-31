# Revert — PRD (v2, hybrid)

**One-liner:** Git for physical spaces. Commit a desk, change it, get a semantic diff, restore it, verify it.

**Pitch (rehearse verbatim):**
> "Software has version control, but physical spaces don't. We built Revert. I commit this desk, change it, and Revert gives me a semantic diff — not just changed pixels. It knows what moved, what disappeared, and what was added. Restore mode then guides me back and verifies that the physical space matches the committed state."

**Time budget:** 90 minutes. The product is the demo. Anything that doesn't appear in the 3-minute demo doesn't get built.

---

## 1. The payoff moment

A judge moves a mug. The system says **"Mug moved"** with a bounding box. The judge puts it back. The meter climbs to 100% and the screen says:

> **Space restored ✓ — working tree clean**

---

## 2. Demo flow

1. Fixed webcam shows a desk.
2. Click **Commit Space** → current frame captured as baseline.
3. Change three visually distinct objects: remove keys, move a mug, add a notebook.
4. Click **Reveal Changes** → second frame captured, both sent to `/api/diff`.
5. UI shows: **Keys missing / Mug moved / Notebook added**, with bounding boxes over the video.
6. Click **Restore** → baseline appears as a translucent ghost over the live feed.
7. As objects are returned, a local similarity meter rises (no API calls).
8. At threshold: **Space restored ✓ — working tree clean**.

---

## 3. Scope

### In
- One committed baseline, one diff, one restore cycle
- Bounding-box overlays (normalized 0–1000 coordinates)
- Local pixel-similarity restore meter
- Cached-response fallback (Shift+D)

### Out — do not build, do not discuss
Continuous tracking · object embeddings · last-seen replay · chat · multiple saved spaces · accounts/auth · mobile · AR/WebXR · segmentation models · training · database · separate backend server · deployment · agent-generated restoration plans.

---

## 4. Stack

**Next.js App Router + TypeScript + Tailwind. One process — the API route lives in the same app as the UI. No CORS, no proxy, no separate server.**

| Layer | Choice |
|---|---|
| App | Next.js App Router, TypeScript, Tailwind |
| Camera | `getUserMedia()` → `<video>` + `<canvas>` frame capture (localhost, no HTTPS needed) |
| API | Single route: `app/api/diff/route.ts` |
| Vision | `gemini-3.5-flash` via `@google/genai` — see §5 |
| Structured output | Gemini `responseSchema` JSON mode, validated with the shared Zod contract (`SceneDiffSchema.parse` → `clampDiff`) |
| Restore verification | Local pixel math in the browser — zero API calls |
| Storage / auth / deploy | None. `ANTHROPIC_API_KEY` in `.env.local`. Runs on localhost. |

Images sent to the model: JPEG, ~960×540, raw base64 (client strips the data-URL prefix).

### File layout

```
app/
  page.tsx                # thin server wrapper
  api/diff/route.ts       # Claude before/after analysis
components/
  RevertDemo.tsx          # client orchestration
  CameraStage.tsx         # webcam + capture
  SceneOverlay.tsx        # boxes + baseline ghost
  ChangeList.tsx          # semantic diff cards
  RestoreMeter.tsx        # similarity + success moment
lib/
  contract.ts             # frozen Zod schema + clampDiff
  similarity.ts           # local pixel comparison
  capture.ts              # video→canvas→base64 helpers
  mock-diff.ts            # hand-written known-good SceneDiff (fallback seed)
scripts/
  test-diff.ts            # CLI prompt-iteration harness
public/demo/
  before.jpg  after.jpg   # captured test pair
```

---

## 5. Model policy

**`gemini-3.5-flash`** — decided by the PRD's own rule ("use whichever API key works"): the Anthropic and OpenAI accounts both have zero API credits; the Gemini key works. Conveniently this was the original plan's first choice — Gemini's image API natively returns bounding boxes normalized 0–1000, matching the contract exactly. Smoke-tested on the synthetic pair: 3/3 changes, boxes accurate to ~3/1000, 8.2s at default settings.

Structured output: `responseMimeType: "application/json"` + `responseSchema` (see `scripts/smoke.ts`), then re-validated with `SceneDiffSchema.parse` and `clampDiff` — the Zod contract stays the single source of truth. If latency needs trimming during the reliability window, try `gemini-3.6-flash` or a thinking-budget cap.

---

## 6. Frozen contract — commit before spawning agents, never edit after

`lib/contract.ts`. **Written to be structured-outputs-safe.** The API does not support numeric `min`/`max`, tuple, or array-length constraints in output schemas — the SDK strips them from what's sent to the model, then re-validates them client-side, which converts a slightly-out-of-range model response into a hard parse failure at demo time. So: no range constraints in the schema, boxes are **objects, not tuples** (fully supported, self-documenting for the model), and limits are enforced by `clampDiff` in code.

```ts
import { z } from "zod";

// All coordinates normalized 0–1000. Enforced by clampDiff, NOT the schema.
export const BoxSchema = z.object({
  ymin: z.number(), xmin: z.number(), ymax: z.number(), xmax: z.number(),
});

export const SceneChangeSchema = z.object({
  id: z.string(),
  kind: z.enum(["moved", "added", "missing"]),
  label: z.string(),
  beforeBox: BoxSchema.nullable(), // moved: both. missing: beforeBox only. added: afterBox only.
  afterBox: BoxSchema.nullable(),  // nullable (always present) — more reliable than optional
  confidence: z.number(),
  instruction: z.string(),         // "Move the blue mug back to the upper-right corner."
});

export const SceneDiffSchema = z.object({
  summary: z.string(),
  changes: z.array(SceneChangeSchema), // max 6 via prompt + clampDiff, not schema
});

export type Box = z.infer<typeof BoxSchema>;
export type SceneChange = z.infer<typeof SceneChangeSchema>;
export type SceneDiff = z.infer<typeof SceneDiffSchema>;

// Defensive normalization — never let a slightly-off model response crash the demo.
export function clampDiff(diff: SceneDiff): SceneDiff {
  const clampBox = (b: Box | null) =>
    b && ({
      ymin: Math.min(1000, Math.max(0, b.ymin)),
      xmin: Math.min(1000, Math.max(0, b.xmin)),
      ymax: Math.min(1000, Math.max(0, b.ymax)),
      xmax: Math.min(1000, Math.max(0, b.xmax)),
    });
  return {
    summary: diff.summary,
    changes: diff.changes.slice(0, 6).map((c) => ({
      ...c,
      beforeBox: clampBox(c.beforeBox),
      afterBox: clampBox(c.afterBox),
      confidence: Math.min(1, Math.max(0, c.confidence)),
    })),
  };
}
```

### HTTP API

```
POST /api/diff
  body:    { beforeBase64: string, afterBase64: string, mediaType?: string }
  200:     SceneDiff (clamped)
  4xx/5xx: { error: string }    // never crash; always return JSON
```

---

## 7. API route (reference implementation for Agent B)

**The reference implementation is `scripts/smoke.ts`** — a working, smoke-tested `analyzeScene(beforeBase64, afterBase64, mediaType)` using `@google/genai` with `responseSchema` structured output, validated by `SceneDiffSchema.parse` + `clampDiff`. The route (`app/api/diff/route.ts`) is a thin wrapper: parse `{ beforeBase64, afterBase64, mediaType }` from the request body, 400 if either image is missing, call the shared `analyzeScene`, return the clamped `SceneDiff`; on any failure log and return `{ error: string }` JSON — never crash, never return HTML. Factor `analyzeScene` so the route and the CLI harness share it.

---

## 8. Restore verification (local, no model calls)

1. Downscale baseline and live frame to ~160×90.
2. Convert each pixel to brightness.
3. Mean absolute pixel difference, ignoring diffs below a small noise threshold.
4. Map to a 0–100% similarity score.
5. **Meter calibration (frontend, not similarity.ts):** when Restore mode starts, record the current raw score as `S0`; render the meter as `(raw − S0) / (100 − S0) × 100`, clamped to 0–100. The meter then starts near 0 and climbs to 100 regardless of how disturbed the scene was.
6. Above a configurable threshold on the *calibrated* value (start ~92%, tune live): restored state.

No OpenCV — `drawImage` + `getImageData` is the entire toolkit. Downscaling via `drawImage` averages ~50 source pixels per target pixel, which is the denoiser; the per-pixel threshold absorbs lighting flicker. The model answers *what changed*; this answers *is it back*.

---

## 9. Fallback ladder

1. **Live camera + live API** (primary).
2. **Saved before/after images (`public/demo/`) + live API** (camera fails).
3. **Saved images + cached response** (network/model fails).

Mechanics — wired from minute one, not at minute 80:
- `lib/mock-diff.ts` ships a hand-written, plausible `SceneDiff` matching `public/demo/before.jpg` / `after.jpg`.
- On every successful `/api/diff` response, the frontend stores `{ diff, beforeDataUrl, afterDataUrl }` in `localStorage` — the cache updates itself all session with zero server code.
- **Shift+D** loads the localStorage cache (falling back to `mock-diff.ts` + the demo images) and renders it exactly as if it were a live result. Don't announce it unless the live path fails.

---

## 10. Ownership & parallelization

**Two main agents plus one small isolated agent. You are the integrator — not a fourth feature agent.**

| Owner | Responsibility | Files owned |
|---|---|---|
| **You** | Scaffold, contract, prompt tuning, demo environment, integration | `lib/contract.ts`, `lib/mock-diff.ts`, final assembly |
| **Agent A** | Complete visual experience (all React) | `app/page.tsx`, `components/*`, `lib/capture.ts`, styling |
| **Agent B** | Claude API + prompt evaluation harness | `app/api/diff/route.ts`, `scripts/test-diff.ts` |
| **Agent C** (optional) | Pure similarity math — no React, no API | `lib/similarity.ts` only |

Hard rules:
- Nobody edits `lib/contract.ts` after the initial commit.
- Agent C exposes exactly one function and touches no DOM components:
  `compareFrameToBaseline(baselineDataUrl: string, video: HTMLVideoElement): Promise<number>`
- Agent A stubs that function (return a slider-driven fake) until integration.
- Agents build against `lib/mock-diff.ts`, run `tsc`, commit, and report the commit hash + integration notes. You cherry-pick into main.

Worktrees (after the contract commit):

```bash
git worktree add ../revert-ui -b agent/ui
git worktree add ../revert-vision -b agent/vision
git worktree add ../revert-similarity -b agent/similarity   # if running Agent C
```

---

## 11. Agent prompts (paste-ready)

### Agent A — complete visual experience

```
Build the React frontend for a hackathon demo called Revert (Next.js App
Router, TypeScript, Tailwind — already scaffolded).

You own: app/page.tsx, components/*, lib/capture.ts, styling.
Do not modify app/api/, lib/contract.ts, lib/similarity.ts, lib/mock-diff.ts.

Requirements:
1. Webcam preview via getUserMedia in CameraStage.
2. "Commit Space" captures the current frame (~960x540 JPEG) via lib/capture.ts
   helpers you write (video -> canvas -> base64 + data URL).
3. "Reveal Changes" captures a second frame and POSTs
   { beforeBase64, afterBase64, mediaType } to /api/diff. Show a brief
   scanning animation while waiting. Start against lib/mock-diff.ts, then
   switch to the real fetch behind a single analyzeScene() function.
4. Render SceneDiff: three polished change cards (moved/added/missing) in
   ChangeList, and bounding boxes over the video in SceneOverlay — beforeBox
   dotted, afterBox solid red/orange, scaling {ymin,xmin,ymax,xmax} 0-1000
   coordinates to the rendered element size.
5. Restore Mode: SceneOverlay renders the committed baseline as a translucent
   ghost (adjustable opacity) over the live feed; RestoreMeter shows a large
   0-100% score with a green "Space restored ✓ — working tree clean" state
   above a configurable threshold. Drive the score from
   compareFrameToBaseline(baselineDataUrl, video) imported from
   lib/similarity.ts — stub it locally (do NOT implement pixel math) until
   integration. Calibrate the meter: record the raw score S0 when Restore
   mode starts and display (raw - S0) / (100 - S0) * 100, clamped 0-100,
   so the meter starts near 0 and climbs to 100.
6. On every successful /api/diff response, store
   { diff, beforeDataUrl, afterDataUrl } in localStorage.
7. Shift+D loads the localStorage cache, falling back to lib/mock-diff.ts +
   public/demo images, and renders it exactly as a live result.
8. Make the flow obvious and visually impressive at 1440x900.

Use the frozen types from lib/contract.ts. No auth, routing, database, or
unrelated features. Run tsc and the Next.js build, commit, and report the
commit hash + integration notes.
```

### Agent B — Claude API + prompt evaluation

```
Implement the vision backend for Revert.

You own only: app/api/diff/route.ts and scripts/test-diff.ts.
Do not modify components/, lib/ (import from lib/contract.ts only).

1. Implement POST /api/diff per PRD.md §7: gemini-3.5-flash via @google/genai,
   starting from the working analyzeScene() in scripts/smoke.ts (responseSchema
   structured output + SceneDiffSchema.parse + clampDiff). On any failure
   return { error: string } JSON with an appropriate status — never crash,
   never return HTML.
2. Write scripts/test-diff.ts: a CLI harness
   (npx tsx scripts/test-diff.ts public/demo/before.jpg public/demo/after.jpg)
   that reads two image files, calls the same analysis function the route
   uses, and pretty-prints the SceneDiff. This is the prompt-iteration tool —
   factor the model call so the route and the script share it.
3. Keep it extremely small. No persistence, queues, logging infra, or
   abstractions beyond the shared analysis function.

Run tsc, commit, and report the commit hash + one example CLI invocation
with its output.
```

### Agent C (optional) — similarity utility

```
Implement lib/similarity.ts for Revert. You own only that file. No React,
no API calls, no other files.

Export exactly:
  compareFrameToBaseline(baselineDataUrl: string, video: HTMLVideoElement): Promise<number>

Behavior: draw both the baseline image and the current video frame into
small offscreen canvases (~160x90), convert pixels to brightness, compute
mean absolute difference ignoring per-pixel diffs below a small noise
threshold, and return a stable 0-100 similarity score suitable for a
fixed-camera desk scene. Zero dependencies.

Include a short usage example in a comment. Run tsc, commit, and report
the commit hash.
```

---

## 12. Schedule

| Time | Activity |
|---|---|
| **0–8** | You, serially: `create-next-app`, install `@anthropic-ai/sdk` + `zod`, create `lib/contract.ts` + `lib/mock-diff.ts`, put two test images in `public/demo/`, confirm the app boots and the API key works with one image call, commit, spawn agents. No fonts. |
| **8–40** | Agents build. You do NOT write a subsystem. Instead: tape the camera down, choose three distinctive objects, fix lighting, capture the real `public/demo/` pair, and iterate the prompt via `scripts/test-diff.ts` (or the console) until output is consistent. **Decide here whether Sonnet holds or you flip to Opus.** Prompt evaluation > UI features. |
| **40–55** | Integrate. Order: API route → similarity → frontend. Swap Agent A's mock for the real endpoint. Only target: camera → commit → change → analyze → display. No polish until that works. |
| **55–70** | Reliability. Run the exact demo sequence (mug moved, keys removed, notebook added) at least five times. Tune image size, prompt, boxes, similarity threshold, lighting, camera angle. Do not improvise object choices during judging. |
| **70–80** | Polish the payoff only: scanning animation, box styling, three change cards, big restore %, green success state. |
| **80–90** | Verify all three fallback layers, then stop coding. Rehearse the pitch twice. Perform the demo. |

---

## 13. Demo environment checklist

- Fixed camera, taped down; flat desk; strong stable lighting
- Objects with different colors and silhouettes; no overlap
- Only 2–3 changes per run; no one between the light and the desk
- Rehearsed at 1440×900 on the actual demo machine

---

## 14. Definition of done

- [ ] Commit → change 3 objects → Reveal shows 3 correct labeled changes with boxes
- [ ] Restore mode: ghost visible, meter rises as objects return, hits "working tree clean"
- [ ] Shift+D renders a full result with the network unplugged
- [ ] Pitch rehearsed twice, demo performed once end-to-end without touching code
