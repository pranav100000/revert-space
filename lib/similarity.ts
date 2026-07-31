// lib/similarity.ts — local pixel-similarity between the committed baseline
// frame and the live video feed (PRD §8). Pure browser APIs, zero deps,
// zero network. The vision model answers *what changed*; this answers
// *is it back*.
//
// Usage (inside a client component, polled every ~600ms):
//
//   import { compareFrameToBaseline } from "@/lib/similarity";
//
//   const raw = await compareFrameToBaseline(baselineDataUrl, videoEl);
//   // raw is 0-100. The frontend calibrates the meter:
//   // display = clamp(((raw - S0) / (100 - S0)) * 100, 0, 100)
//   // where S0 is the raw score recorded when Restore mode started.
//
// Box masking: pass the SceneDiff as the optional third argument and the
// score is computed ONLY over the union of its beforeBox/afterBox regions
// (padded slightly) — pixels outside the known-changed regions can't wobble
// the meter. Without a diff, the whole frame is compared.
//
// Scoring model — raw is LINEAR in changed area: raw = 100 * (1 - fraction).
// That linearity matters: it makes the frontend's S0 calibration equal
// 1 - fraction/fraction0 — i.e. "share of the original disturbance removed" —
// so restoring 1 of 3 equal objects reads ~33%. Any nonlinear scaling (a
// saturation cap, a magnitude sum) breaks that proportionality: a cap pins
// raw at 0 while several objects are displaced, and the meter plays dead
// until the tail end, then lurches.
//
// Robustness:
// - Frames are mean-centered, cancelling webcam auto-exposure drift.
// - Per-pixel change is a SOFT threshold (0→1 ramp between SOFT_LOW and
//   SOFT_HIGH) instead of a binary cutoff, so pixels hovering near the
//   threshold don't flicker the score frame to frame.

import type { SceneDiff } from "@/lib/contract";

// Comparison resolution — downscaling via drawImage averages ~50 source
// pixels per target pixel, which is the denoiser.
const SAMPLE_WIDTH = 160;
const SAMPLE_HEIGHT = 90;

// Soft threshold ramp (brightness units of 255, after mean-centering):
// diffs <= SOFT_LOW count 0 (noise), diffs >= SOFT_HIGH count 1 (changed),
// linear in between. Raise SOFT_LOW if the restored desk won't reach the
// success threshold; lower it if displaced objects barely register.
// SOFT_LOW is THE sensitivity knob: raise it for a more forgiving meter
// (restored desk scores higher), lower it for a stricter one.
const SOFT_LOW = 20;
const SOFT_HIGH = 38;

// Padding around each bounding box when masking, in 0-1000 normalized units.
// Covers slightly-off replacement positions and object shadows.
const BOX_PAD = 40;

// Decoded-baseline cache, keyed by the data URL string — this function runs
// every ~600ms with the same baseline, so decode + downsample it once.
let cachedBaselineKey: string | null = null;
let cachedBaseline: { brightness: Float32Array; mean: number } | null = null;

// Rasterized box-union mask cache, keyed by the SceneDiff object reference.
let cachedMaskKey: SceneDiff | null = null;
let cachedMask: Uint8Array | null = null;

// Rasterize the union of all beforeBox/afterBox regions (0-1000 normalized,
// padded by BOX_PAD) onto the sample grid. Returns null if the diff has no
// boxes — callers fall back to whole-frame comparison.
function getMask(diff: SceneDiff): Uint8Array | null {
  if (cachedMaskKey === diff && cachedMask) return cachedMask;
  const mask = new Uint8Array(SAMPLE_WIDTH * SAMPLE_HEIGHT);
  let any = false;
  for (const change of diff.changes) {
    for (const box of [change.beforeBox, change.afterBox]) {
      if (!box) continue;
      any = true;
      const x0 = Math.max(0, Math.floor(((box.xmin - BOX_PAD) / 1000) * SAMPLE_WIDTH));
      const x1 = Math.min(SAMPLE_WIDTH - 1, Math.ceil(((box.xmax + BOX_PAD) / 1000) * SAMPLE_WIDTH));
      const y0 = Math.max(0, Math.floor(((box.ymin - BOX_PAD) / 1000) * SAMPLE_HEIGHT));
      const y1 = Math.min(SAMPLE_HEIGHT - 1, Math.ceil(((box.ymax + BOX_PAD) / 1000) * SAMPLE_HEIGHT));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) mask[y * SAMPLE_WIDTH + x] = 1;
      }
    }
  }
  if (!any) return null;
  cachedMaskKey = diff;
  cachedMask = mask;
  return mask;
}

function makeCanvas(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_WIDTH;
  canvas.height = SAMPLE_HEIGHT;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("similarity: could not acquire 2d canvas context");
  return [canvas, ctx];
}

// Downscale a drawable source and return per-pixel brightness (0-255) plus
// the frame's mean brightness (used to cancel exposure drift).
function toBrightness(source: HTMLImageElement | HTMLVideoElement): {
  brightness: Float32Array;
  mean: number;
} {
  const [, ctx] = makeCanvas();
  ctx.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const { data } = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const out = new Float32Array(SAMPLE_WIDTH * SAMPLE_HEIGHT);
  let sum = 0;
  for (let i = 0; i < out.length; i++) {
    const p = i * 4;
    const b = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    out[i] = b;
    sum += b;
  }
  return { brightness: out, mean: sum / out.length };
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error("similarity: failed to decode baseline data URL"));
    img.src = dataUrl;
  });
}

async function getBaseline(
  baselineDataUrl: string,
): Promise<{ brightness: Float32Array; mean: number }> {
  if (cachedBaselineKey === baselineDataUrl && cachedBaseline) {
    return cachedBaseline;
  }
  const img = await loadImage(baselineDataUrl);
  cachedBaseline = toBrightness(img);
  cachedBaselineKey = baselineDataUrl;
  return cachedBaseline;
}

// Compares the committed baseline to the current video frame, returning a
// 0-100 score linear in changed area (100 = identical). When a SceneDiff is
// provided, only pixels inside its (padded) box union are compared.
export async function compareFrameToBaseline(
  baselineDataUrl: string,
  video: HTMLVideoElement,
  diff?: SceneDiff | null,
): Promise<number> {
  // Video not producing frames yet — no meaningful comparison possible.
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return 0;
  }

  const baseline = await getBaseline(baselineDataUrl);
  const current = toBrightness(video);
  const mask = diff ? getMask(diff) : null;

  // Mean-center both frames so a global exposure/white-balance shift
  // contributes nothing; only structural differences count.
  let changed = 0;
  let counted = 0;
  const n = baseline.brightness.length;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    counted++;
    const d = Math.abs(
      (baseline.brightness[i] - baseline.mean) -
        (current.brightness[i] - current.mean),
    );
    // Soft threshold: 0 below SOFT_LOW, 1 above SOFT_HIGH, linear ramp between.
    if (d > SOFT_LOW) {
      changed += Math.min(1, (d - SOFT_LOW) / (SOFT_HIGH - SOFT_LOW));
    }
  }
  if (counted === 0) return 0;
  const changedFraction = changed / counted;

  const raw = 100 * (1 - changedFraction);
  if (process.env.NODE_ENV !== "production") {
    console.debug(
      `[similarity] scope=${mask ? "boxes" : "frame"} counted=${counted} changed=${(changedFraction * 100).toFixed(1)}% raw=${raw.toFixed(1)}`,
    );
  }
  return Math.min(100, Math.max(0, raw));
}
