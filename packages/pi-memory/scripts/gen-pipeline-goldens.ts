/**
 * Golden generator — runs the Rust oracle over the committed corpus and
 * writes the expected responses.
 *
 *   cargo build -p mm-cli --bin mm
 *   pnpm --filter @mammothb/pi-memory gen:goldens
 *
 * The Rust binary is the reference implementation of the compact pipeline.
 * Once the goldens are committed, `pnpm test` replays them without needing a
 * Rust toolchain — see `test/pipeline/golden.test.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { GoldenCase } from "../test/pipeline/corpus.js";
import { oracleBinary, repoRoot, rustOracle } from "../test/pipeline/oracle.js";

const binary = oracleBinary();
if (!binary) {
  console.error(
    "oracle binary not found (cargo build -p mm-cli --bin mm, or set MM_BIN)",
  );
  process.exit(2);
}

const root = repoRoot();
const CASES = resolve(
  root,
  "packages/pi-memory/test/pipeline/golden-cases.json",
);
const OUT = resolve(
  root,
  "packages/pi-memory/test/pipeline/golden-expected.json",
);

const cases = JSON.parse(readFileSync(CASES, "utf8")) as GoldenCase[];

const expected = cases.map((c) => ({
  name: c.name,
  expected: rustOracle(binary, c.request),
}));

writeFileSync(OUT, `${JSON.stringify(expected, null, 2)}\n`);
console.log(`wrote ${expected.length} goldens to ${OUT}`);
