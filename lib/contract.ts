import { z } from "zod";

// FROZEN CONTRACT — do not edit after the initial commit.
//
// Structured-outputs-safe: no numeric min/max, tuple, or array-length
// constraints. The SDK strips those from the schema sent to the model and
// re-validates client-side, which would turn a slightly-off model response
// into a hard parse failure at demo time. Ranges and the 6-change cap are
// enforced by clampDiff instead.

// All coordinates normalized 0–1000.
export const BoxSchema = z.object({
  ymin: z.number(),
  xmin: z.number(),
  ymax: z.number(),
  xmax: z.number(),
});

export const SceneChangeSchema = z.object({
  id: z.string(),
  kind: z.enum(["moved", "added", "missing"]),
  label: z.string(),
  // moved: both boxes. missing: beforeBox only. added: afterBox only.
  // nullable (always present) rather than optional — more reliable for the model.
  beforeBox: BoxSchema.nullable(),
  afterBox: BoxSchema.nullable(),
  confidence: z.number(),
  // e.g. "Move the blue mug back to the upper-right corner."
  instruction: z.string(),
});

export const SceneDiffSchema = z.object({
  summary: z.string(),
  changes: z.array(SceneChangeSchema),
});

export type Box = z.infer<typeof BoxSchema>;
export type SceneChange = z.infer<typeof SceneChangeSchema>;
export type SceneDiff = z.infer<typeof SceneDiffSchema>;

// Defensive normalization — never let a slightly-off model response crash the demo.
export function clampDiff(diff: SceneDiff): SceneDiff {
  const clampCoord = (n: number) => Math.min(1000, Math.max(0, n));
  const clampBox = (b: Box | null): Box | null =>
    b && {
      ymin: clampCoord(b.ymin),
      xmin: clampCoord(b.xmin),
      ymax: clampCoord(b.ymax),
      xmax: clampCoord(b.xmax),
    };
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
