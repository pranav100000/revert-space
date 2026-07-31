// Prompt-iteration CLI for the vision backend. Run with:
//   set -a; . ./.env.local; set +a; npx tsx scripts/test-diff.ts <before.jpg> <after.jpg>
import fs from "node:fs";
import { analyzeScene } from "../lib/analyze";

async function main() {
  const [beforePath, afterPath] = process.argv.slice(2);
  if (!beforePath || !afterPath) {
    console.error("Usage: npx tsx scripts/test-diff.ts <before.jpg> <after.jpg>");
    process.exit(1);
  }
  const before = fs.readFileSync(beforePath).toString("base64");
  const after = fs.readFileSync(afterPath).toString("base64");
  const start = Date.now();
  const diff = await analyzeScene(before, after);
  console.log(`OK in ${((Date.now() - start) / 1000).toFixed(1)}s — ${diff.changes.length} changes`);
  console.log(diff.summary);
  for (const c of diff.changes) {
    console.log(`  [${c.kind}] ${c.label} (${c.confidence}) — ${c.instruction}`);
  }
  console.log(JSON.stringify(diff, null, 2));
}

main().catch((e) => {
  console.error("TEST-DIFF FAILED:", e?.message ?? e);
  process.exit(1);
});
