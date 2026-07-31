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

// Comparison resolution — downscaling via drawImage averages ~50 source
// pixels per target pixel, which is the denoiser.
const SAMPLE_WIDTH = 160;
const SAMPLE_HEIGHT = 90;

// Per-pixel brightness diffs below this (out of 255) are treated as sensor
// noise / lighting flicker and ignored.
const NOISE_THRESHOLD = 12;

// Mean diff at which similarity bottoms out at 0. Tune live: lower = more
// sensitive meter, higher = more forgiving.
const MAX_MEAN_DIFF = 40;

// Decoded-baseline cache, keyed by the data URL string — this function runs
// every ~600ms with the same baseline, so decode + downsample it once.
let cachedBaselineKey: string | null = null;
let cachedBaselineBrightness: Float32Array | null = null;

function makeCanvas(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_WIDTH;
  canvas.height = SAMPLE_HEIGHT;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("similarity: could not acquire 2d canvas context");
  return [canvas, ctx];
}

// Downscale a drawable source and return per-pixel brightness (0-255).
function toBrightness(
  source: HTMLImageElement | HTMLVideoElement,
): Float32Array {
  const [, ctx] = makeCanvas();
  ctx.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const { data } = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  const out = new Float32Array(SAMPLE_WIDTH * SAMPLE_HEIGHT);
  for (let i = 0; i < out.length; i++) {
    const p = i * 4;
    out[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  return out;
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

async function getBaselineBrightness(
  baselineDataUrl: string,
): Promise<Float32Array> {
  if (cachedBaselineKey === baselineDataUrl && cachedBaselineBrightness) {
    return cachedBaselineBrightness;
  }
  const img = await loadImage(baselineDataUrl);
  const brightness = toBrightness(img);
  cachedBaselineKey = baselineDataUrl;
  cachedBaselineBrightness = brightness;
  return brightness;
}

// Compares the committed baseline to the current video frame, returning a
// stable 0-100 similarity score for a fixed-camera desk scene.
export async function compareFrameToBaseline(
  baselineDataUrl: string,
  video: HTMLVideoElement,
): Promise<number> {
  // Video not producing frames yet — no meaningful comparison possible.
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return 0;
  }

  const baseline = await getBaselineBrightness(baselineDataUrl);
  const current = toBrightness(video);

  let total = 0;
  for (let i = 0; i < baseline.length; i++) {
    const diff = Math.abs(baseline[i] - current[i]);
    if (diff >= NOISE_THRESHOLD) total += diff;
  }
  const meanDiff = total / baseline.length;

  const similarity = 100 - (meanDiff / MAX_MEAN_DIFF) * 100;
  return Math.min(100, Math.max(0, similarity));
}
