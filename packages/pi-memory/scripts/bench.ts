/**
 * The query-quality harness.
 *
 * Runs the bench fixture and prints the table: one row per configuration — the
 * full hybrid ranking, plain keyword search, and the hybrid ranking with each
 * signal taken away — so a signal that does not earn its keep is visible.
 *
 * Run it with:
 *
 * ```sh
 * npx jiti packages/pi-memory/scripts/bench.ts
 * ```
 *
 * (`npx tsx packages/pi-memory/scripts/bench.ts` works too. `jiti` is what
 * pi itself uses to load extensions, so it resolves the same extensionless
 * imports the sources use.)
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeAliases } from "../src/lib/memory/aliases";
import {
  type BenchFixture,
  formatBenchReport,
  runBench,
} from "../src/lib/memory/bench";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(here, "../test/fixtures/recall-queries.json");

const raw = JSON.parse(readFileSync(fixturePath, "utf-8")) as BenchFixture & {
  aliases?: Record<string, string[]>;
  baseline?: { k?: number };
};

const aliases = normalizeAliases(raw.aliases ?? {});
const report = runBench(raw, { aliases, k: raw.baseline?.k ?? 5 });

console.log(`\nbench — ${raw.queries.length} queries, k=${report.k}`);
console.log(`aliases: ${Object.keys(aliases).join(", ") || "(none)"}\n`);
console.log(formatBenchReport(report));

console.log("\nper query (baseline) — where the expected entries ranked:");
for (const query of report.baseline.perQuery) {
  const ranks = query.expectedRanks
    .map((r) => `${r.id}#${r.rank || "-"}`)
    .join(" ");
  console.log(
    `  ${query.id.padEnd(22)} ${query.type.padEnd(12)} ` +
      `P=${query.precision.toFixed(2)} R=${query.recall.toFixed(2)} ` +
      `MRR=${query.mrr.toFixed(2)} F1=${query.f1.toFixed(2)}  ${ranks}` +
      (query.found.length < query.expected.length
        ? `  MISSING: ${query.expected.filter((e) => !query.found.includes(e)).join(", ")}`
        : ""),
  );
}

console.log(
  `\nbaseline (${report.baseline.name}): ` +
    `P@${report.k}=${report.baseline.metrics.precisionAtK.toFixed(3)} ` +
    `recall=${report.baseline.metrics.recall.toFixed(3)} ` +
    `mrr=${report.baseline.metrics.mrr.toFixed(3)} ` +
    `f1=${report.baseline.metrics.f1.toFixed(3)}\n`,
);
