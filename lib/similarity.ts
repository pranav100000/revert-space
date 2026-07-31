// lib/similarity.ts — local pixel-similarity between the committed baseline
// frame and the live video feed (PRD §8). Pure browser APIs, zero deps,
// zero network. The vision model answers *what changed*; this answers
// *is it back*.
//
// Usage (inside a client component):
//
//   import { calibrateNoise, compareFrameToBaseline } from "@/lib/similarity";
//
//   await calibrateNoise(videoEl);          // when Restore mode starts (~700ms)
//   const raw = await compareFrameToBaseline(baselineDataUrl, videoEl, diff);
//   // raw is 0-100. The frontend calibrates the meter:
//   // display = clamp(((raw - S0) / (100 - S0)) * 100, 0, 100)
//
// How it decides whether a pixel "changed" (the parts that matter):
//
// 1. PER-PIXEL NOISE MODEL (frozen single-Gaussian background, the useful
//    core of OpenCV-style background subtraction without the 8MB WASM).
//    calibrateNoise() samples a short burst of live frames and measures each
//    pixel's own temporal noise; a pixel's change threshold is 3x its own
//    std. Edge/texture pixels that naturally flicker by 25 units get a high
//    bar; flat desk pixels get a low one. This replaces the global
//    threshold, which was always wrong somewhere.
// 2. SPATIAL TOLERANCE: each baseline pixel is compared against the best
//    match in a 3x3 neighborhood of the current frame, so an object put
//    back a centimetre off doesn't light up its entire outline.
// 3. EXPOSURE NORMALIZATION: frames are mean-centered, cancelling webcam
//    auto-exposure/white-balance drift.
// 4. BOX MASKING, PER-CHANGE EQUAL WEIGHTING: with a SceneDiff passed, each
//    change is scored independently over its own (padded) box region and the
//    changes are AVERAGED — every change is worth an equal share of the
//    meter regardless of its on-screen area, so restoring the small keys
//    moves the needle as much as restoring the big notebook.
// 5. LINEAR SCORE: raw = 100 * (1 - changedFraction). Linearity makes the
//    frontend's S0 calibration equal "share of the original disturbance
//    removed" — restoring 1 of 3 changes reads ~33%.

import type { SceneDiff } from "@/lib/contract";

// Comparison resolution — downscaling via drawImage averages ~50 source
// pixels per target pixel, which is the first denoiser.
const SAMPLE_WIDTH = 160;
const SAMPLE_HEIGHT = 90;

// Fallback global soft threshold (brightness units of 255), used only when
// no noise model has been calibrated (e.g. cached replay mode).
const FALLBACK_LOW = 20;

// Soft-threshold ramp width: diffs count 0 at low, 1 at low + RAMP.
const RAMP = 18;

// Per-pixel threshold = max(MIN_FLOOR, NOISE_K * std_i).
// NOISE_K is THE sensitivity knob while the noise model is active: raise it
// for a more forgiving meter, lower it for a stricter one. MIN_FLOOR is the
// floor for very quiet pixels — raise it too if flat areas still register.
const NOISE_K = 4.5;
const MIN_FLOOR = 16;

// Noise-calibration burst: frames sampled and spacing.
const BURST_FRAMES = 8;
const BURST_INTERVAL_MS = 90;

// Spatial tolerance radius in sample pixels (1 => 3x3 neighborhood; each
// sample pixel is ~6 source pixels, so radius 1 forgives ~1cm placement).
const SHIFT_RADIUS = 1;

// Padding around each bounding box when masking, in 0-1000 normalized units.
const BOX_PAD = 40;

// --- caches / module state --------------------------------------------------

let cachedBaselineKey: string | null = null;
let cachedBaseline: { brightness: Float32Array; mean: number } | null = null;

let cachedMaskKey: SceneDiff | null = null;
let cachedMasks: { union: Uint8Array; perChange: Uint8Array[] } | null = null;

// Per-pixel change thresholds from the last calibrateNoise() run.
let noiseLow: Float32Array | null = null;

function makeCanvas(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_WIDTH;
  canvas.height = SAMPLE_HEIGHT;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("similarity: could not acquire 2d canvas context");
  return [canvas, ctx];
}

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

// Rasterize each change's (padded) box regions onto the sample grid. Returns
// the union mask (which pixels need a diff computed at all) plus one mask per
// change that has at least one box. Null if no change has boxes.
function getMasks(
  diff: SceneDiff,
): { union: Uint8Array; perChange: Uint8Array[] } | null {
  if (cachedMaskKey === diff && cachedMasks) return cachedMasks;
  const union = new Uint8Array(SAMPLE_WIDTH * SAMPLE_HEIGHT);
  const perChange: Uint8Array[] = [];
  for (const change of diff.changes) {
    let any = false;
    const mask = new Uint8Array(SAMPLE_WIDTH * SAMPLE_HEIGHT);
    for (const box of [change.beforeBox, change.afterBox]) {
      if (!box) continue;
      any = true;
      const x0 = Math.max(0, Math.floor(((box.xmin - BOX_PAD) / 1000) * SAMPLE_WIDTH));
      const x1 = Math.min(SAMPLE_WIDTH - 1, Math.ceil(((box.xmax + BOX_PAD) / 1000) * SAMPLE_WIDTH));
      const y0 = Math.max(0, Math.floor(((box.ymin - BOX_PAD) / 1000) * SAMPLE_HEIGHT));
      const y1 = Math.min(SAMPLE_HEIGHT - 1, Math.ceil(((box.ymax + BOX_PAD) / 1000) * SAMPLE_HEIGHT));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * SAMPLE_WIDTH + x;
          mask[i] = 1;
          union[i] = 1;
        }
      }
    }
    if (any) perChange.push(mask);
  }
  if (perChange.length === 0) return null;
  cachedMaskKey = diff;
  cachedMasks = { union, perChange };
  return cachedMasks;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Sample a short burst of live frames and build the per-pixel noise model.
// Call when Restore mode starts, BEFORE the first compareFrameToBaseline —
// the model changes the score scale, so S0 must be recorded after this.
// Throws if the video isn't producing frames; callers may ignore the error
// (comparison falls back to the global threshold).
export async function calibrateNoise(video: HTMLVideoElement): Promise<void> {
  noiseLow = null;
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error("similarity: video not ready for noise calibration");
  }
  const frames: Float32Array[] = [];
  for (let f = 0; f < BURST_FRAMES; f++) {
    const { brightness, mean } = toBrightness(video);
    // Mean-center each frame so exposure drift during the burst doesn't
    // masquerade as per-pixel noise.
    const centered = new Float32Array(brightness.length);
    for (let i = 0; i < brightness.length; i++) centered[i] = brightness[i] - mean;
    frames.push(centered);
    if (f < BURST_FRAMES - 1) await delay(BURST_INTERVAL_MS);
  }
  const n = frames[0].length;
  const low = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (const fr of frames) sum += fr[i];
    const mean = sum / frames.length;
    let varSum = 0;
    for (const fr of frames) {
      const d = fr[i] - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / frames.length);
    low[i] = Math.max(MIN_FLOOR, NOISE_K * std);
  }
  noiseLow = low;
}

// Compares the committed baseline to the current video frame, returning a
// 0-100 score linear in changed area (100 = identical). When a SceneDiff is
// provided, only pixels inside its (padded) box union are compared.
export async function compareFrameToBaseline(
  baselineDataUrl: string,
  video: HTMLVideoElement,
  diff?: SceneDiff | null,
): Promise<number> {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return 0;
  }

  const baseline = await getBaseline(baselineDataUrl);
  const current = toBrightness(video);
  const masks = diff ? getMasks(diff) : null;
  const scope = masks ? masks.union : null;

  // Pass 1: per-pixel change weight (0..1) for every pixel in scope.
  const weight = new Float32Array(SAMPLE_WIDTH * SAMPLE_HEIGHT);
  for (let y = 0; y < SAMPLE_HEIGHT; y++) {
    for (let x = 0; x < SAMPLE_WIDTH; x++) {
      const i = y * SAMPLE_WIDTH + x;
      if (scope && !scope[i]) continue;
      const base = baseline.brightness[i] - baseline.mean;
      // Spatial tolerance: best match within a small neighborhood, so a
      // slightly-off replacement doesn't light up the object's outline.
      let best = Infinity;
      const y0 = Math.max(0, y - SHIFT_RADIUS);
      const y1 = Math.min(SAMPLE_HEIGHT - 1, y + SHIFT_RADIUS);
      const x0 = Math.max(0, x - SHIFT_RADIUS);
      const x1 = Math.min(SAMPLE_WIDTH - 1, x + SHIFT_RADIUS);
      for (let ny = y0; ny <= y1; ny++) {
        for (let nx = x0; nx <= x1; nx++) {
          const cur = current.brightness[ny * SAMPLE_WIDTH + nx] - current.mean;
          const d = Math.abs(base - cur);
          if (d < best) best = d;
        }
      }
      const low = noiseLow ? noiseLow[i] : FALLBACK_LOW;
      if (best > low) {
        weight[i] = Math.min(1, (best - low) / RAMP);
      }
    }
  }

  // Pass 2: aggregate. With a diff, each change's box region is scored
  // independently and the changes are averaged — equal meter share per
  // change regardless of its area. Without one, whole-frame fraction.
  let changedFraction: number;
  let perChangeDebug = "";
  if (masks) {
    let sumFractions = 0;
    const parts: string[] = [];
    for (const mask of masks.perChange) {
      let changed = 0;
      let counted = 0;
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        counted++;
        changed += weight[i];
      }
      const f = counted === 0 ? 0 : changed / counted;
      sumFractions += f;
      parts.push(`${(f * 100).toFixed(0)}%`);
    }
    changedFraction = sumFractions / masks.perChange.length;
    perChangeDebug = ` perChange=[${parts.join(", ")}]`;
  } else {
    let changed = 0;
    const n = weight.length;
    for (let i = 0; i < n; i++) changed += weight[i];
    changedFraction = changed / n;
  }

  const raw = 100 * (1 - changedFraction);
  if (process.env.NODE_ENV !== "production") {
    console.debug(
      `[similarity] scope=${masks ? "boxes" : "frame"} noise=${noiseLow ? "model" : "global"} changed=${(changedFraction * 100).toFixed(1)}%${perChangeDebug} raw=${raw.toFixed(1)}`,
    );
  }
  return Math.min(100, Math.max(0, raw));
}
