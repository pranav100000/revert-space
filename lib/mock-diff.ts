import type { SceneDiff } from "@/lib/contract";

// Hand-written known-good SceneDiff matching public/demo/before.jpg and
// public/demo/after.jpg. This is fallback layer 3 (Shift+D) and the mock
// the frontend builds against before integration.
export const MOCK_DIFF: SceneDiff = {
  summary:
    "Three changes detected: the orange mug moved, the keys were removed, and a blue notebook was added.",
  changes: [
    {
      id: "change-1",
      kind: "moved",
      label: "Orange mug",
      beforeBox: { ymin: 222, xmin: 448, ymax: 407, xmax: 552 },
      afterBox: { ymin: 556, xmin: 104, ymax: 741, xmax: 208 },
      confidence: 0.97,
      instruction: "Move the orange mug back to the upper-middle area of the desk.",
    },
    {
      id: "change-2",
      kind: "missing",
      label: "Keys",
      beforeBox: { ymin: 481, xmin: 167, ymax: 556, xmax: 313 },
      afterBox: null,
      confidence: 0.95,
      instruction: "Put the keys back on the center-left area of the desk.",
    },
    {
      id: "change-3",
      kind: "added",
      label: "Blue notebook",
      beforeBox: null,
      afterBox: { ymin: 463, xmin: 396, ymax: 778, xmax: 604 },
      confidence: 0.96,
      instruction: "Remove the blue notebook from the center of the desk.",
    },
  ],
};

// Demo image paths served from public/ — used with MOCK_DIFF by the Shift+D fallback.
export const MOCK_BEFORE_URL = "/demo/before.jpg";
export const MOCK_AFTER_URL = "/demo/after.jpg";
