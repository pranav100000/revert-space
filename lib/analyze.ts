// Vision backend: compares two frames of the same fixed-camera scene and
// returns a validated, clamped SceneDiff. Reference implementation smoke-tested
// in scripts/smoke.ts.
import { GoogleGenAI, Type } from "@google/genai";
import { SceneDiffSchema, clampDiff, type SceneDiff } from "./contract";

const MODEL = "gemini-3.5-flash";

const PROMPT = `
The first image is BEFORE and the second is AFTER.
Compare the same desk viewed from a fixed camera.

Identify only prominent objects that were: moved, added, or missing.
Ignore lighting, shadows, people, hands, screens, and tiny differences.
Treat touching or attached parts (for example a charm attached to keys)
as one single object with one bounding box, not separate changes.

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

const RESPONSE_SCHEMA = {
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

export async function analyzeScene(
  beforeBase64: string,
  afterBase64: string,
  mediaType = "image/jpeg",
): Promise<SceneDiff> {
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
