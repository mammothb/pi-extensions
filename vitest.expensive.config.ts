import { defineConfig } from "vitest/config";

/**
 * Standalone config for the expensive test layers. These are excluded from
 * `pnpm test` by file naming (`.expensive.ts`, `.exhaustive.ts`).
 *
 *   packages/pi-eval    — timeout tests (~60s)
 *
 * Run:
 *   npx vitest run --config vitest.expensive.config.ts
 */
export default defineConfig({
  test: {
    include: ["packages/pi-eval/**/*.expensive.ts"],
    coverage: { enabled: false },
    testTimeout: 300_000,
  },
});
