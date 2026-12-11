import { describe, expect, it } from "vitest";
import { runPipeline } from "../../src/lib/compact/pipeline";
import { randomAdversarialCases, randomCases } from "./corpus";
import { oracleBinary, rustOracle } from "./oracle";

/**
 * Layer 3 — randomised differential fuzz against the Rust oracle.
 *
 * This layer needs the Rust binary (`cargo build -p mm-cli --bin mm`), so it
 * is excluded from `pnpm test` and run explicitly:
 *
 *   npx vitest run --config vitest.expensive.config.ts
 *
 * It is the layer that finds divergences nobody thought of. Its findings must
 * be folded into `golden-cases.json` before the Rust crate is deleted — after
 * that the oracle is gone and this file has nothing to compare against.
 */
const ORACLE = oracleBinary();

describe("pipeline/fuzz.exhaustive.ts", () => {
  it.skipIf(!ORACLE)("1000 random streams match the Rust oracle", () => {
    const cases = [...randomCases(500, 11), ...randomAdversarialCases(500, 12)];

    const diffs: string[] = [];
    for (const c of cases) {
      const rust = rustOracle(ORACLE!, c.request);
      const ts = runPipeline(c.request);
      if (JSON.stringify(rust) !== JSON.stringify(ts)) {
        diffs.push(
          `${c.name}\n  request: ${JSON.stringify(c.request)}\n  rust: ${JSON.stringify(rust)}\n  ts:   ${JSON.stringify(ts)}`,
        );
      }
    }

    expect(diffs).toEqual([]);
  });

  it.skipIf(!!ORACLE)(
    "skipped: the Rust oracle is not built (cargo build -p mm-cli --bin mm)",
    () => {
      expect(true).toBe(true);
    },
  );
});
