"use client";

import Image from "next/image";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { SceneDiffSchema, type SceneDiff } from "@/lib/contract";
import { MOCK_DIFF, MOCK_BEFORE_URL, MOCK_AFTER_URL } from "@/lib/mock-diff";
import { calibrateNoise, compareFrameToBaseline } from "@/lib/similarity";
import { captureFrame, type CapturedFrame } from "@/lib/capture";
import CameraStage, { type CameraStatus } from "@/components/CameraStage";
import SceneOverlay from "@/components/SceneOverlay";
import ChangeList from "@/components/ChangeList";
import RestoreMeter, { RESTORE_THRESHOLD } from "@/components/RestoreMeter";

const LAST_GOOD_KEY = "revert:last-good";
const SIMILARITY_POLL_MS = 600;

interface Baseline extends CapturedFrame {
  shortHash: string;
  at: string;
}

/** Cached replay source (Shift+D): images shown in place of the live feed. */
interface ReplaySource {
  beforeUrl: string;
  afterUrl: string;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function makeShortHash(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 7);
}

function timeNow(): string {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

/** Real call to the vision route. Errors are surfaced, never swallowed. */
async function analyzeScene(
  beforeBase64: string,
  afterBase64: string,
): Promise<SceneDiff> {
  const res = await fetch("/api/diff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ beforeBase64, afterBase64, mediaType: "image/jpeg" }),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const errMsg =
      body !== null &&
      typeof body === "object" &&
      typeof (body as { error?: unknown }).error === "string"
        ? ((body as { error: string }).error)
        : `HTTP ${res.status} from /api/diff`;
    throw new Error(errMsg);
  }
  if (body === null) {
    throw new Error("/api/diff returned 200 with a non-JSON body");
  }
  return SceneDiffSchema.parse(body);
}

type StepState = "locked" | "ready" | "running" | "done" | "engaged";

function StepButton({
  index,
  cmd,
  label,
  hint,
  state,
  onClick,
  extra,
}: {
  index: string;
  cmd: string;
  label: string;
  hint: string;
  state: StepState;
  onClick: () => void;
  extra?: ReactNode;
}) {
  const disabled = state === "locked" || state === "running";
  const frame =
    state === "ready"
      ? "rv-step-active border-git-green/70 bg-panel2 hover:bg-git-green/10"
      : state === "engaged"
        ? "border-git-green bg-git-green/12 hover:bg-git-green/18"
        : state === "done"
          ? "border-edge bg-panel hover:bg-panel2"
          : state === "running"
            ? "border-git-amber/60 bg-panel"
            : "border-edge bg-panel opacity-45";
  const status =
    state === "done" ? (
      <span className="font-mono text-lg text-git-green">✓</span>
    ) : state === "running" ? (
      <span className="rv-cursor font-mono text-[11px] text-git-amber" />
    ) : state === "engaged" ? (
      <span className="font-mono text-[10px] font-semibold tracking-widest text-git-green">
        LIVE
      </span>
    ) : state === "ready" ? (
      <span className="font-mono text-lg text-git-green">▸</span>
    ) : (
      <span className="font-mono text-sm text-faint">·</span>
    );
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`group flex w-full items-center gap-3.5 border px-4 py-3 text-left transition-colors ${frame} ${
        disabled ? "cursor-not-allowed" : "cursor-pointer"
      }`}
    >
      <span className="font-mono text-[11px] text-faint">{index}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-[11px] text-dim">
          {cmd}
        </span>
        <span className="mt-0.5 block text-[15px] font-semibold tracking-tight text-fg">
          {label}
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-dim">{hint}</span>
      </span>
      {extra}
      <span className="w-6 text-center">{status}</span>
    </button>
  );
}

export default function RevertDemo() {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [camera, setCamera] = useState<CameraStatus>({ ready: false, error: null });
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  const [diff, setDiff] = useState<SceneDiff | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanElapsed, setScanElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [replay, setReplay] = useState<ReplaySource | null>(null);
  const [restoreOn, setRestoreOn] = useState(false);
  const [ghostOpacity, setGhostOpacity] = useState(45);

  // similarity meter
  const [rawScore, setRawScore] = useState<number | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const s0Ref = useRef<number | null>(null);

  const onCameraStatus = useCallback((s: CameraStatus) => setCamera(s), []);

  const ghostSrc: string | null = replay ? replay.beforeUrl : (baseline?.dataUrl ?? null);

  // --- actions -------------------------------------------------------------

  const handleCommit = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      const frame = captureFrame(video);
      setBaseline({ ...frame, shortHash: makeShortHash(), at: timeNow() });
      setDiff(null);
      setReplay(null);
      setRestoreOn(false);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const handleReveal = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !baseline) return;
    setError(null);
    setRestoreOn(false);
    setReplay(null);
    let after: CapturedFrame;
    try {
      after = captureFrame(video);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setScanning(true);
    setDiff(null);
    try {
      const result = await analyzeScene(baseline.base64, after.base64);
      setDiff(result);
      try {
        localStorage.setItem(
          LAST_GOOD_KEY,
          JSON.stringify({
            diff: result,
            beforeDataUrl: baseline.dataUrl,
            afterDataUrl: after.dataUrl,
          }),
        );
      } catch (storageErr) {
        console.error("revert: failed to cache last-good result", storageErr);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  }, [baseline]);

  const handleRestoreToggle = useCallback(() => {
    setRestoreOn((on) => !on);
  }, []);

  // --- Shift+D: cached replay (localStorage -> mock) -----------------------

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.shiftKey && e.code === "KeyD")) return;
      e.preventDefault();
      let payload: { diff: SceneDiff; beforeUrl: string; afterUrl: string } | null =
        null;
      const raw = localStorage.getItem(LAST_GOOD_KEY);
      if (raw !== null) {
        try {
          const parsed = JSON.parse(raw) as {
            diff?: unknown;
            beforeDataUrl?: unknown;
            afterDataUrl?: unknown;
          };
          if (
            typeof parsed.beforeDataUrl !== "string" ||
            typeof parsed.afterDataUrl !== "string"
          ) {
            throw new Error("cached image data missing");
          }
          payload = {
            diff: SceneDiffSchema.parse(parsed.diff),
            beforeUrl: parsed.beforeDataUrl,
            afterUrl: parsed.afterDataUrl,
          };
        } catch (parseErr) {
          console.error(
            "revert: corrupt revert:last-good cache — falling back to mock diff",
            parseErr,
          );
        }
      }
      if (!payload) {
        payload = {
          diff: MOCK_DIFF,
          beforeUrl: MOCK_BEFORE_URL,
          afterUrl: MOCK_AFTER_URL,
        };
      }
      setDiff(payload.diff);
      setReplay({ beforeUrl: payload.beforeUrl, afterUrl: payload.afterUrl });
      setScanning(false);
      setRestoreOn(false);
      setError(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // --- similarity polling while Restore mode is on -------------------------

  useEffect(() => {
    if (!restoreOn || !ghostSrc) return;
    let cancelled = false;
    let inFlight = false;
    let noiseReady = false;
    s0Ref.current = null;
    setRawScore(null);
    setCalibrating(true);

    // Per-pixel noise calibration burst (~700ms). The noise model changes
    // the score scale, so S0 must not be recorded until it's done (or has
    // failed — comparison then falls back to the global threshold).
    const video0 = videoRef.current;
    (video0 ? calibrateNoise(video0) : Promise.resolve())
      .catch((e) => console.debug("revert: noise calibration skipped:", e))
      .finally(() => {
        noiseReady = true;
      });

    const id = setInterval(() => {
      if (!noiseReady) return;
      if (cancelled || inFlight) return;
      const video = videoRef.current;
      if (!video) return;
      inFlight = true;
      compareFrameToBaseline(ghostSrc, video, diff)
        .then((raw) => {
          if (cancelled) return;
          if (s0Ref.current === null) {
            // Calibration floor: meter starts near 0 however disturbed the
            // scene is. Cap below 100 so the divisor never hits zero.
            s0Ref.current = Math.min(raw, 99);
          }
          setRawScore(raw);
          setCalibrating(false);
        })
        .catch(() => {
          // similarity.ts is a stub until the similarity agent lands.
          if (!cancelled) setCalibrating(true);
        })
        .finally(() => {
          inFlight = false;
        });
    }, SIMILARITY_POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // diff in deps: a new diff changes the mask and the raw scale, so the
    // effect restarts and S0 re-calibrates against the new scope.
  }, [restoreOn, ghostSrc, diff]);

  const s0 = s0Ref.current;
  const calibratedScore =
    rawScore === null || s0 === null
      ? null
      : clamp(((rawScore - s0) / (100 - s0)) * 100, 0, 100);
  const restored =
    calibratedScore !== null && calibratedScore >= RESTORE_THRESHOLD;

  // --- scanning elapsed ticker ---------------------------------------------

  useEffect(() => {
    if (!scanning) return;
    const t0 = Date.now();
    setScanElapsed(0);
    const id = setInterval(() => setScanElapsed((Date.now() - t0) / 1000), 250);
    return () => clearInterval(id);
  }, [scanning]);

  // --- derived UI state ----------------------------------------------------

  const hasBaselineSource = baseline !== null || replay !== null;
  const canCommit = camera.ready && !scanning;
  const canReveal = camera.ready && baseline !== null && !scanning;
  const canRestore = diff !== null && hasBaselineSource && camera.ready && !scanning;

  const step1: StepState = !canCommit
    ? "locked"
    : hasBaselineSource
      ? "done"
      : "ready";
  const step2: StepState = scanning
    ? "running"
    : !canReveal
      ? "locked"
      : diff !== null && replay === null
        ? "done"
        : "ready";
  const step3: StepState = restoreOn ? "engaged" : canRestore ? "ready" : "locked";

  let statusLine: ReactNode;
  if (scanning) {
    statusLine = (
      <span className="rv-cursor text-git-amber">
        diffing working tree against HEAD… vision model in flight · t+
        {scanElapsed.toFixed(0)}s
      </span>
    );
  } else if (restoreOn) {
    statusLine = restored ? (
      <span className="font-semibold text-git-green">
        Space restored ✓ — working tree clean
      </span>
    ) : (
      <span className="text-git-amber">
        restore in progress — match{" "}
        {calibratedScore === null ? "--" : Math.round(calibratedScore)}% (threshold{" "}
        {RESTORE_THRESHOLD}%)
      </span>
    );
  } else if (error) {
    statusLine = <span className="text-git-red">error: {error}</span>;
  } else if (diff) {
    statusLine = (
      <span className="text-git-red">
        {diff.changes.length} change{diff.changes.length === 1 ? "" : "s"} detected
        — not staged for restore{replay ? " · cached replay" : ""}
      </span>
    );
  } else if (baseline) {
    statusLine = (
      <span className="text-git-green">
        [reality {baseline.shortHash}] baseline committed @ {baseline.at} — now
        change the scene, then reveal
      </span>
    );
  } else if (camera.error) {
    statusLine = <span className="text-git-red">fatal: {camera.error}</span>;
  } else {
    statusLine = (
      <span className="rv-cursor text-dim">
        On branch reality — no commits yet. Arrange the desk and commit the space
      </span>
    );
  }

  return (
    <div className="flex min-h-screen flex-1 flex-col">
      {/* header */}
      <header className="border-b border-edge bg-panel/80">
        <div className="mx-auto flex h-14 max-w-[1420px] items-center gap-4 px-6">
          <Image
            src="/logo-lockup.png"
            alt="revert-space"
            width={488}
            height={160}
            priority
            className="h-9 w-auto"
          />
          <span className="hidden font-mono text-[11px] tracking-wide text-dim md:block">
            version control for physical spaces
          </span>
          <span className="ml-auto font-mono text-[12px] text-dim">
            HEAD →{" "}
            {baseline ? (
              <span className="text-git-green">
                {baseline.shortHash} <span className="text-dim">@ {baseline.at}</span>
              </span>
            ) : replay ? (
              <span className="text-git-amber">cached-replay</span>
            ) : (
              <span className="text-faint">(unborn)</span>
            )}
          </span>
          <span className="hidden border border-edge px-2 py-1 font-mono text-[10px] tracking-widest text-faint lg:block">
            SHIFT+D · REPLAY LAST DIFF
          </span>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-[1420px] flex-1 grid-cols-1 gap-5 px-6 py-5 lg:grid-cols-[minmax(0,1fr)_392px]">
        {/* stage column */}
        <section className="flex min-w-0 flex-col">
          <div className="relative aspect-video w-full overflow-hidden border border-edge2 bg-panel shadow-[0_0_60px_rgba(63,185,80,0.06)]">
            <CameraStage
              videoRef={videoRef}
              onStatus={onCameraStatus}
              hidden={replay !== null}
            />

            {replay && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={replay.beforeUrl}
                alt="committed baseline (cached replay)"
                className="absolute inset-0 h-full w-full object-cover"
              />
            )}

            <SceneOverlay
              diff={diff}
              showBoxes={diff !== null && !scanning}
              restoreMode={restoreOn}
              ghostSrc={restoreOn ? ghostSrc : null}
              ghostOpacity={ghostOpacity}
            />

            {/* corner brackets */}
            <div className="pointer-events-none absolute inset-3 opacity-60">
              <span className="absolute left-0 top-0 h-4 w-4 border-l-2 border-t-2 border-edge2" />
              <span className="absolute right-0 top-0 h-4 w-4 border-r-2 border-t-2 border-edge2" />
              <span className="absolute bottom-0 left-0 h-4 w-4 border-b-2 border-l-2 border-edge2" />
              <span className="absolute bottom-0 right-0 h-4 w-4 border-b-2 border-r-2 border-edge2" />
            </div>

            {/* stage chips */}
            <div className="pointer-events-none absolute left-4 top-4 flex gap-2 font-mono text-[10px] font-semibold tracking-widest">
              {replay ? (
                <span className="bg-git-amber px-2 py-1 text-ink">CACHED REPLAY</span>
              ) : (
                <span className="bg-ink/70 px-2 py-1 text-git-green">● LIVE</span>
              )}
              {restoreOn && (
                <span
                  className={`px-2 py-1 text-ink ${restored ? "bg-git-green" : "bg-git-amber"}`}
                >
                  {restored ? "CLEAN" : "RESTORING"}
                </span>
              )}
            </div>

            {/* scanning overlay */}
            {scanning && (
              <div className="absolute inset-0 overflow-hidden bg-ink/45">
                <div className="rv-sweep" />
                <div className="absolute inset-x-0 bottom-6 flex justify-center">
                  <span className="rv-cursor bg-ink/85 px-4 py-2 font-mono text-[13px] text-git-green">
                    analyzing scene · semantic diff · t+{scanElapsed.toFixed(1)}s
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* git-style status line */}
          <div className="mt-3 border border-edge bg-panel px-4 py-2.5 font-mono text-[13px]">
            <span className="mr-2 text-faint">$</span>
            {statusLine}
          </div>
        </section>

        {/* control column */}
        <aside className="flex min-h-0 min-w-0 flex-col gap-3">
          <StepButton
            index="01"
            cmd="$ revert commit -m 'baseline'"
            label="Commit Space"
            hint="capture the current desk as HEAD"
            state={step1}
            onClick={handleCommit}
            extra={
              baseline ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={baseline.dataUrl}
                  alt="committed baseline thumbnail"
                  className="h-10 w-[71px] border border-edge2 object-cover"
                />
              ) : undefined
            }
          />
          <StepButton
            index="02"
            cmd="$ revert diff HEAD"
            label="Reveal Changes"
            hint="semantic diff via vision model (~8s)"
            state={step2}
            onClick={() => void handleReveal()}
          />
          <StepButton
            index="03"
            cmd="$ revert restore --guided"
            label={restoreOn ? "Exit Restore" : "Restore"}
            hint="baseline ghost + live match meter"
            state={step3}
            onClick={handleRestoreToggle}
          />

          {error && (
            <div className="border border-git-red/60 bg-git-red/10 px-4 py-3 font-mono text-[12px] leading-snug">
              <p className="font-semibold text-git-red">error: {error}</p>
              <p className="mt-1 text-dim">
                fix the issue and hit Reveal again · shift+D replays the last good
                diff
              </p>
            </div>
          )}

          {restoreOn && (
            <>
              <RestoreMeter score={calibratedScore} calibrating={calibrating} />
              <label className="flex items-center gap-3 border border-edge bg-panel px-4 py-2.5 font-mono text-[11px] text-dim">
                <span className="whitespace-nowrap">ghost opacity</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={ghostOpacity}
                  onChange={(e) => setGhostOpacity(Number(e.target.value))}
                  className="rv-range w-full"
                />
                <span className="w-9 text-right tabular-nums text-fg/80">
                  {ghostOpacity}%
                </span>
              </label>
            </>
          )}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden border border-edge bg-panel/60 p-4">
            <ChangeList diff={diff} />
          </div>
        </aside>
      </main>
    </div>
  );
}
