import { defineConfig } from "vitest/config";

/**
 * Standalone config for the expensive test layers. These are excluded from
 * `pnpm test` by file naming (`.expensive.ts`, `.exhaustive.ts`).
 *
 *   packages/pi-eval    — timeout tests (~60s)
 *   packages/pi-memory  — differential fuzz against the Rust oracle
 *                         (`cargo build -p mm-cli --bin mm`)
 *
 * Run:
 *   npx vitest run --config vitest.expensive.config.ts
 */
export default defineConfig({
  test: {
    include: [
      "packages/pi-eval/**/*.expensive.ts",
      "packages/pi-memory/**/*.exhaustive.ts",
    ],
    coverage: { enabled: false },
    testTimeout: 300_000,
  },
});
