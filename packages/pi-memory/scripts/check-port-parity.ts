/**
 * Mechanical parity check between the Rust `#[rstest]` inventory and the
 * TypeScript port.
 *
 * Every Rust test function must have a TypeScript `it()` with the same name.
 * The check is textual: a Rust test name is ported when it appears inside a
 * TypeScript `it(...)` / `it.each(...)(...)` title.
 *
 *   npx jiti packages/pi-memory/scripts/check-port-parity.ts
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { repoRoot } from "../test/pipeline/oracle.js";

const ROOT = repoRoot();

/** Rust module → TypeScript test file. */
const MODULES: [string, string][] = [
  ["crates/mm-cli/src/pipeline/normalize.rs", "normalize.test.ts"],
  ["crates/mm-cli/src/pipeline/noise.rs", "noise.test.ts"],
  ["crates/mm-cli/src/pipeline/brief.rs", "brief.test.ts"],
  ["crates/mm-cli/src/pipeline/format.rs", "format.test.ts"],
  ["crates/mm-cli/src/pipeline/merge.rs", "merge.test.ts"],
  ["crates/mm-cli/src/pipeline/stats.rs", "stats.test.ts"],
  ["crates/mm-cli/src/pipeline/sections/goals.rs", "sections-goals.test.ts"],
  ["crates/mm-cli/src/pipeline/sections/files.rs", "sections-files.test.ts"],
  [
    "crates/mm-cli/src/pipeline/sections/commits.rs",
    "sections-commits.test.ts",
  ],
  [
    "crates/mm-cli/src/pipeline/sections/preferences.rs",
    "sections-preferences.test.ts",
  ],
  ["crates/mm-cli/src/pi/parse.rs", "parse.test.ts"],
  ["crates/mm-cli/src/commands/pi.rs", "run-pipeline.test.ts"],
  ["crates/mm-cli/src/pi/request.rs", "run-pipeline.test.ts"],
];

const TEST_DIR = "packages/pi-memory/test/pipeline";

/** Rust `#[rstest] fn name(...)` — the attribute may sit above other attrs. */
const rustTestNames = (source: string): string[] => {
  const lines = source.split("\n");
  const names: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i]?.match(/^\s*(?:pub )?fn ([a-z0-9_]+)\(/);
    if (!match) {
      continue;
    }
    let j = i - 1;
    let isRstest = false;
    while (j >= 0 && /^\s*#\[/.test(lines[j] ?? "")) {
      if (/^\s*#\[rstest\]/.test(lines[j] ?? "")) {
        isRstest = true;
      }
      j--;
    }
    if (isRstest && match[1]) {
      names.push(match[1]);
    }
  }
  return names;
};

/** TypeScript test titles — `it("name"…)` and `it.each(…)( "name"…)`. */
const tsTestNames = (source: string): string[] => {
  const names: string[] = [];
  for (const match of source.matchAll(/[`"']([a-z0-9_]+)(?::[^`"']*)?[`"']/g)) {
    if (match[1]) {
      names.push(match[1]);
    }
  }
  return names;
};

let missing = 0;
let total = 0;

for (const [rustPath, tsPath] of MODULES) {
  const rust = readFileSync(resolve(ROOT, rustPath), "utf8");
  const ts = readFileSync(resolve(ROOT, TEST_DIR, tsPath), "utf8");
  const rustNames = rustTestNames(rust);
  const tsNames = tsTestNames(ts);

  const tsMissing = rustNames.filter((name) => !tsNames.includes(name));

  total += rustNames.length;
  missing += tsMissing.length;

  const status = tsMissing.length === 0 ? "OK  " : "MISS";
  console.log(`${status} ${rustPath} → ${tsPath}: ${rustNames.length} tests`);
  for (const name of tsMissing) {
    console.log(`       missing: ${name}`);
  }
}

console.log(`\n${total} Rust tests, ${missing} missing in the TypeScript port`);
process.exit(missing > 0 ? 1 : 0);
