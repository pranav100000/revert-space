// Frame-capture helpers: video -> canvas -> JPEG (data URL + raw base64).
// Client-only (uses document/canvas). Fails loudly — no silent fallbacks.

export interface CapturedFrame {
  /** Full data URL, e.g. "data:image/jpeg;base64,..." — for <img> / ghost overlay. */
  dataUrl: string;
  /** Raw base64 payload with the data-URL prefix stripped — for the /api/diff body. */
  base64: string;
}

/** Strip the "data:<mime>;base64," prefix from a data URL. */
export function stripDataUrlPrefix(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) {
    throw new Error("stripDataUrlPrefix: not a data URL");
  }
  return dataUrl.slice(comma + 1);
}

/**
 * Capture the current frame of a playing <video> as a JPEG.
 * Defaults to 960x540 — the size the vision model is prompted with.
 */
export function captureFrame(
  video: HTMLVideoElement,
  width = 960,
  height = 540,
): CapturedFrame {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    throw new Error("captureFrame: video has no frames yet (camera not ready)");
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("captureFrame: 2d canvas context unavailable");
  }
  ctx.drawImage(video, 0, 0, width, height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { dataUrl, base64: stripDataUrlPrefix(dataUrl) };
}
