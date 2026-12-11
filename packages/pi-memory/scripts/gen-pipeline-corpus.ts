/**
 * Corpus generator for the compact pipeline.
 *
 * Produces `test/pipeline/golden-cases.json`: a deterministic set of
 * `PiRequest` payloads that covers every behavioural branch of the pipeline.
 *
 * The same corpus is the input for the differential harness
 * (`scripts/diff-vs-rust.ts`) and for the golden generator
 * (`scripts/gen-pipeline-goldens.ts`).
 *
 *   npx jiti packages/pi-memory/scripts/gen-pipeline-corpus.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildCorpus } from "../test/pipeline/corpus";

const outPath = resolve(
  process.cwd(),
  "packages/pi-memory/test/pipeline/golden-cases.json",
);

const corpus = buildCorpus();
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(corpus, null, 2)}\n`);
console.log(`wrote ${corpus.length} cases to ${outPath}`);
