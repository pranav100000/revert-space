// Smoke test + reference implementation for the vision call.
// Validates: GEMINI_API_KEY, model, structured output, and the frozen contract
// in one call, using the synthetic test pair in public/demo/. Run with:
//   set -a; . ./.env.local; set +a; npx tsx scripts/smoke.ts
import fs from "node:fs";
import { GoogleGenAI, Type } from "@google/genai";
import { SceneDiffSchema, clampDiff } from "../lib/contract";

export const MODEL = "gemini-3.5-flash";

export const PROMPT = `
The first image is BEFORE and the second is AFTER.
Compare the same desk viewed from a fixed camera.

Identify only prominent objects that were: moved, added, or missing.
Ignore lighting, shadows, people, hands, screens, and tiny differences.

Every bounding box is an object {ymin, xmin, ymax, xmax} with each
coordinate normalized from 0 to 1000.
For moved objects, provide beforeBox and afterBox.
For missing objects, provide beforeBox only (afterBox null).
For added objects, provide afterBox only (beforeBox null).

Return at most six high-confidence changes.
Write a concise restoration instruction for each change, such as:
"Move the blue mug back to the upper-right corner."
`.trim();

const BOX = {
  type: Type.OBJECT,
  nullable: true,
  properties: {
    ymin: { type: Type.NUMBER },
    xmin: { type: Type.NUMBER },
    ymax: { type: Type.NUMBER },
    xmax: { type: Type.NUMBER },
  },
  required: ["ymin", "xmin", "ymax", "xmax"],
};

export const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    changes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          kind: { type: Type.STRING, enum: ["moved", "added", "missing"] },
          label: { type: Type.STRING },
          beforeBox: BOX,
          afterBox: BOX,
          confidence: { type: Type.NUMBER },
          instruction: { type: Type.STRING },
        },
        required: ["id", "kind", "label", "beforeBox", "afterBox", "confidence", "instruction"],
      },
    },
  },
  required: ["summary", "changes"],
};

export async function analyzeScene(beforeBase64: string, afterBase64: string, mediaType = "image/jpeg") {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const res = await ai.models.generateContent({
    model: MODEL,
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: mediaType, data: beforeBase64 } },
          { inlineData: { mimeType: mediaType, data: afterBase64 } },
          { text: PROMPT },
        ],
      },
    ],
    config: {
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
    },
  });
  const text = res.text;
  if (!text) throw new Error("Empty model response");
  return clampDiff(SceneDiffSchema.parse(JSON.parse(text)));
}

async function main() {
  const [before, after] = ["public/demo/before.jpg", "public/demo/after.jpg"].map(
    (p) => fs.readFileSync(p).toString("base64"),
  );
  const start = Date.now();
  const diff = await analyzeScene(before, after);
  console.log(`OK in ${((Date.now() - start) / 1000).toFixed(1)}s — ${diff.changes.length} changes`);
  for (const c of diff.changes) console.log(`  [${c.kind}] ${c.label} (${c.confidence}) — ${c.instruction}`);
  console.log(JSON.stringify(diff, null, 2));
}

if (process.argv[1]?.endsWith("smoke.ts")) {
  main().catch((e) => {
    console.error("SMOKE FAILED:", e?.message ?? e);
    process.exit(1);
  });
}
