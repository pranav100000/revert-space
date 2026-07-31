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
// Robustness design:
// - Each frame is mean-centered before comparison, cancelling the webcam's
//   auto-exposure/auto-white-balance drift (a global brightness shift would
//   otherwise push every pixel over the noise threshold and tank the score
//   even for an identical scene).
// - The score is the FRACTION of pixels that changed, not summed diff
//   magnitude — magnitude over-punishes high-contrast edges under sub-pixel
//   camera jitter; a moved object shows up as a coherent changed region
//   either way.

// Comparison resolution — downscaling via drawImage averages ~50 source
// pixels per target pixel, which is the denoiser.
const SAMPLE_WIDTH = 160;
const SAMPLE_HEIGHT = 90;

// Per-pixel brightness diffs below this (out of 255, after mean-centering)
// are treated as sensor noise / lighting flicker and ignored.
const NOISE_THRESHOLD = 18;

// Fraction of changed pixels at which similarity bottoms out at 0.
// One object on a desk occupies roughly 2-6% of the frame; three changes
// ~10-20%. Tune live: lower = more sensitive meter, higher = more forgiving.
const MAX_CHANGED_FRACTION = 0.2;

// Decoded-baseline cache, keyed by the data URL string — this function runs
// every ~600ms with the same baseline, so decode + downsample it once.
let cachedBaselineKey: string | null = null;
let cachedBaseline: { brightness: Float32Array; mean: number } | null = null;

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
// stable 0-100 similarity score for a fixed-camera desk scene.
export async function compareFrameToBaseline(
  baselineDataUrl: string,
  video: HTMLVideoElement,
): Promise<number> {
  // Video not producing frames yet — no meaningful comparison possible.
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return 0;
  }

  const baseline = await getBaseline(baselineDataUrl);
  const current = toBrightness(video);

  // Mean-center both frames so a global exposure/white-balance shift
  // contributes nothing; only structural differences count.
  let changed = 0;
  const n = baseline.brightness.length;
  for (let i = 0; i < n; i++) {
    const diff = Math.abs(
      (baseline.brightness[i] - baseline.mean) -
        (current.brightness[i] - current.mean),
    );
    if (diff >= NOISE_THRESHOLD) changed++;
  }
  const changedFraction = changed / n;

  const similarity = 100 - (changedFraction / MAX_CHANGED_FRACTION) * 100;
  return Math.min(100, Math.max(0, similarity));
}
