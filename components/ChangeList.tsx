"use client";

import type { SceneChange, SceneDiff } from "@/lib/contract";

const KIND_META: Record<
  SceneChange["kind"],
  { glyph: string; badge: string; text: string; border: string; bg: string }
> = {
  moved: {
    glyph: "~",
    badge: "MOVED",
    text: "text-git-amber",
    border: "border-l-git-amber",
    bg: "bg-git-amber/8",
  },
  added: {
    glyph: "+",
    badge: "ADDED",
    text: "text-git-green",
    border: "border-l-git-green",
    bg: "bg-git-green/8",
  },
  missing: {
    glyph: "-",
    badge: "MISSING",
    text: "text-git-red",
    border: "border-l-git-red",
    bg: "bg-git-red/8",
  },
};

function ChangeCard({ change }: { change: SceneChange }) {
  const meta = KIND_META[change.kind];
  const confPct = Math.round(change.confidence * 100);
  return (
    <li
      className={`border border-edge ${meta.border} border-l-2 ${meta.bg} px-4 py-3`}
    >
      <div className="flex items-baseline gap-2.5">
        <span className={`font-mono text-base font-bold ${meta.text}`}>
          {meta.glyph}
        </span>
        <span className="text-[15px] font-semibold tracking-tight text-fg">
          {change.label}
        </span>
        <span
          className={`ml-auto border border-current px-1.5 py-px font-mono text-[10px] font-semibold tracking-widest ${meta.text}`}
        >
          {meta.badge}
        </span>
      </div>
      <div className="mt-2 flex items-center gap-2 font-mono text-[11px] text-dim">
        <span>conf</span>
        <span className="h-1 w-16 overflow-hidden rounded-sm bg-edge">
          <span
            className={`block h-full ${meta.text}`}
            style={{ width: `${confPct}%`, background: "currentColor" }}
          />
        </span>
        <span className="text-fg/80">{change.confidence.toFixed(2)}</span>
      </div>
      <p className="mt-2 text-[13px] leading-snug text-dim">
        <span className={`mr-1.5 font-mono ${meta.text}`}>↺</span>
        {change.instruction}
      </p>
    </li>
  );
}

/** Semantic diff cards — one per detected change. */
export default function ChangeList({ diff }: { diff: SceneDiff | null }) {
  if (!diff) {
    return (
      <div className="border border-edge bg-panel px-4 py-6 font-mono text-[13px] text-dim">
        <p className="text-faint">$ revert status</p>
        <p className="mt-2">no diff yet — commit a baseline, change the scene,</p>
        <p>then run reveal to stage changes.</p>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="font-mono text-[13px] text-faint">$ revert status</p>
      <p className="mt-1.5 font-mono text-[13px] leading-snug text-dim">
        {diff.summary}
      </p>
      <p className="mt-2 font-mono text-[13px] text-git-red">
        {diff.changes.length} change{diff.changes.length === 1 ? "" : "s"} not
        staged for restore:
      </p>
      <ul className="rv-scroll mt-2.5 flex min-h-0 flex-col gap-2 overflow-y-auto pr-1">
        {diff.changes.map((c) => (
          <ChangeCard key={c.id} change={c} />
        ))}
      </ul>
    </div>
  );
}
