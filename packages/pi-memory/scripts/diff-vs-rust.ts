// Differential harness: compare the TypeScript compact pipeline against the
// Rust oracle (`mm pi`).
//
//   cargo build -p mm-cli --bin mm
//   npx jiti packages/pi-memory/scripts/diff-vs-rust.ts cases.json
//
// The Rust binary is the reference implementation. This script reports every
// request whose response differs, so divergences are visible before they are
// frozen into `test/pipeline/golden-expected.json`.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runPipeline } from "../src/lib/compact/pipeline/index.js";
import { oracleBinary, repoRoot, rustOracle } from "../test/pipeline/oracle.js";

const casesPath =
  process.argv[2] ??
  resolve(repoRoot(), "packages/pi-memory/test/pipeline/golden-cases.json");

const binary = oracleBinary();
if (!binary) {
  console.error(
    "oracle binary not found (cargo build -p mm-cli --bin mm, or set MM_BIN)",
  );
  process.exit(2);
}

const cases = JSON.parse(readFileSync(resolve(casesPath), "utf8"));

let diffs = 0;
for (const c of cases) {
  const rust = rustOracle(binary, c.request);
  const ts = runPipeline(c.request);
  const same = JSON.stringify(rust) === JSON.stringify(ts);
  console.log(`${same ? "OK  " : "DIFF"} ${c.name}`);
  if (!same) {
    diffs++;
    console.log(`  rust: ${JSON.stringify(rust.summary)}`);
    console.log(`  ts:   ${JSON.stringify(ts.summary)}`);
    if (JSON.stringify(rust.stats) !== JSON.stringify(ts.stats)) {
      console.log(`  rust stats: ${JSON.stringify(rust.stats)}`);
      console.log(`  ts stats:   ${JSON.stringify(ts.stats)}`);
    }
  }
}

console.log(`\n${cases.length} cases, ${diffs} differing`);
process.exit(diffs > 0 ? 1 : 0);
