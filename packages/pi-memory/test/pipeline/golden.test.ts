import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runPipeline } from "../../src/lib/compact/pipeline";
import type { SummaryResponse } from "../../src/lib/compact/summary-contract";

/**
 * Layer 2 — golden replay through the public pipeline.
 *
 * `golden-expected.json` was produced by the Rust oracle (`mm pi`, the
 * binary this TypeScript pipeline replaced). The goldens are the frozen
 * contract: they keep the port honest long after the Rust crate is gone, and
 * they need nothing but Node to run.
 *
 * Regenerate with:
 *   cargo build -p mm-cli --bin mm
 *   pnpm --filter @mammothb/pi-memory gen:goldens
 */

interface GoldenCase {
  name: string;
  request: {
    messages: unknown[];
    previousSummary?: string;
  };
}

interface Golden {
  name: string;
  expected: SummaryResponse;
}

const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(resolve(__dirname, file), "utf8")) as T;

const cases = readJson<GoldenCase[]>("golden-cases.json");
const goldens = readJson<Golden[]>("golden-expected.json");

describe("pipeline/golden.test.ts", () => {
  it("has a golden for every case", () => {
    expect(goldens).toHaveLength(cases.length);
    expect(goldens.map((g) => g.name)).toEqual(cases.map((c) => c.name));
  });

  for (const golden of goldens) {
    it(golden.name, () => {
      const testCase = cases.find((c) => c.name === golden.name);
      expect(testCase).toBeDefined();
      expect(runPipeline(testCase!.request)).toEqual(golden.expected);
    });
  }
});
