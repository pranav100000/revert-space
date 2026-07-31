"use client";

import type { Box, SceneChange, SceneDiff } from "@/lib/contract";

// Bounding boxes arrive normalized 0-1000; percentage positioning scales them
// to whatever size the stage renders at (stage and capture are both 16:9).
const pct = (n: number) => `${n / 10}%`;

const KIND_COLOR: Record<SceneChange["kind"], string> = {
  moved: "var(--color-git-amber)",
  added: "var(--color-git-green)",
  missing: "var(--color-git-red)",
};

const KIND_GLYPH: Record<SceneChange["kind"], string> = {
  moved: "~",
  added: "+",
  missing: "-",
};

function BoxOutline({
  box,
  change,
  variant,
  withLabel,
}: {
  box: Box;
  change: SceneChange;
  variant: "before" | "after";
  withLabel: boolean;
}) {
  const color = KIND_COLOR[change.kind];
  const dotted = variant === "before";
  return (
    <div
      className="absolute"
      style={{
        top: pct(box.ymin),
        left: pct(box.xmin),
        width: pct(box.xmax - box.xmin),
        height: pct(box.ymax - box.ymin),
        border: `2px ${dotted ? "dashed" : "solid"} ${color}`,
        opacity: dotted ? 0.65 : 1,
        boxShadow: dotted ? "none" : `0 0 0 1px #070b09, 0 0 14px ${color}55`,
        background: dotted ? "transparent" : `${color}14`,
      }}
    >
      {withLabel && (
        <span
          className="absolute -top-px left-0 -translate-y-full whitespace-nowrap px-1.5 py-0.5 font-mono text-[11px] font-medium leading-tight"
          style={{ background: color, color: "#070b09" }}
        >
          {KIND_GLYPH[change.kind]} {change.label}
        </span>
      )}
    </div>
  );
}

interface SceneOverlayProps {
  diff: SceneDiff | null;
  /** Draw the diff boxes (reveal mode). */
  showBoxes: boolean;
  /** Restore mode: only dotted before-boxes as put-it-back targets. */
  restoreMode: boolean;
  /** Committed baseline image, rendered as a translucent ghost when set. */
  ghostSrc: string | null;
  /** 0-100 */
  ghostOpacity: number;
}

/** Absolutely-positioned layer over the video: diff boxes + baseline ghost. */
export default function SceneOverlay({
  diff,
  showBoxes,
  restoreMode,
  ghostSrc,
  ghostOpacity,
}: SceneOverlayProps) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {ghostSrc && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={ghostSrc}
          alt="committed baseline ghost"
          className="absolute inset-0 h-full w-full object-cover"
          style={{ opacity: ghostOpacity / 100 }}
        />
      )}

      {diff && showBoxes && !restoreMode && (
        <>
          {diff.changes.map((c) => (
            <span key={c.id}>
              {c.beforeBox && (
                <BoxOutline
                  box={c.beforeBox}
                  change={c}
                  variant="before"
                  withLabel={!c.afterBox}
                />
              )}
              {c.afterBox && (
                <BoxOutline box={c.afterBox} change={c} variant="after" withLabel />
              )}
            </span>
          ))}
        </>
      )}

      {diff && restoreMode && (
        <>
          {diff.changes.map(
            (c) =>
              c.beforeBox && (
                <BoxOutline
                  key={c.id}
                  box={c.beforeBox}
                  change={c}
                  variant="before"
                  withLabel
                />
              ),
          )}
        </>
      )}
    </div>
  );
}
