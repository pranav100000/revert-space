"use client";

/** Calibrated-similarity threshold (0-100) at which the space counts as restored. */
export const RESTORE_THRESHOLD = 92;

interface RestoreMeterProps {
  /** Calibrated 0-100 score, or null before the first reading. */
  score: number | null;
  /** similarity.ts threw (stub not integrated yet / decoding) — show calibrating. */
  calibrating: boolean;
}

/** Big restore-progress meter with the "working tree clean" payoff state. */
export default function RestoreMeter({ score, calibrating }: RestoreMeterProps) {
  const restored = score !== null && score >= RESTORE_THRESHOLD;
  const shown = score === null ? 0 : Math.round(score);

  return (
    <div
      className={`border px-5 py-5 transition-colors duration-300 ${
        restored
          ? "rv-restored-pulse border-git-green bg-git-green/10"
          : "border-edge bg-panel"
      }`}
    >
      <p className="font-mono text-[13px] text-faint">$ revert restore --verify</p>

      <div className="mt-3 flex items-end justify-between gap-4">
        <span
          className={`font-mono text-[64px] font-bold leading-none tracking-tight tabular-nums ${
            restored ? "text-git-green" : "text-fg"
          }`}
        >
          {calibrating && score === null ? "--" : shown}
          <span className="text-[28px] text-dim">%</span>
        </span>
        <span className="pb-1 text-right font-mono text-[11px] leading-tight text-dim">
          match vs HEAD
          <br />
          threshold {RESTORE_THRESHOLD}%
        </span>
      </div>

      {/* progress bar with threshold tick */}
      <div className="relative mt-4 h-2.5 w-full overflow-hidden rounded-sm bg-edge">
        <div
          className={`h-full transition-[width] duration-500 ease-out ${
            restored ? "bg-git-green" : "bg-git-green-dim"
          }`}
          style={{ width: `${shown}%` }}
        />
        <div
          className="absolute top-0 h-full w-px bg-fg/50"
          style={{ left: `${RESTORE_THRESHOLD}%` }}
        />
      </div>

      <div className="mt-4 font-mono text-[13px] leading-snug">
        {restored ? (
          <p className="font-semibold text-git-green">
            Space restored ✓ — working tree clean
          </p>
        ) : calibrating && score === null ? (
          <p className="rv-cursor text-git-amber">calibrating</p>
        ) : (
          <p className="text-dim">
            put objects back where the ghost shows them
            {calibrating ? " · recalibrating…" : ""}
          </p>
        )}
      </div>
    </div>
  );
}
