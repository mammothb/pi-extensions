import type { CorpusDoc } from "./corpus";
import { docIdFor } from "./entries";
import {
  type AliasTable,
  expandAliases,
  lexicalVariants,
  parseQueryDocument,
} from "./query";
import {
  buildSignals,
  filterNegated,
  fuse,
  type RankContext,
  type Signal,
} from "./rank";

/** One entry of the bench corpus. */
export interface BenchCorpusEntry {
  /** A stable logical id — the fixture refers to entries by this, not by docId. */
  id: string;
  text: string;
  kind?: "long_term" | "daily";
  date?: string;
}

/** One evaluation question. */
export interface BenchQuery {
  id: string;
  /** The query text, as the agent would write it. */
  query: string;
  /** What kind of lookup this is — `exact`, `paraphrased`, `tag`, `date`, `cross-day`. */
  type: string;
  /** The logical ids that should be found. */
  expected: string[];
}

/** The fixture: a corpus and the questions asked about it. */
export interface BenchFixture {
  corpus: BenchCorpusEntry[];
  queries: BenchQuery[];
}

/** The metrics of one configuration over the whole fixture. */
export interface BenchMetrics {
  queries: number;
  /** Mean precision at k. */
  precisionAtK: number;
  /** Mean recall at k. */
  recall: number;
  /** Mean reciprocal rank of the first relevant hit. */
  mrr: number;
  /**
   * Mean average precision — the mean of the precision at each relevant
   * hit's rank. It scores the whole ordering, where MRR only looks at the
   * first hit.
   */
  map: number;
  /** Mean F1 of precision@k and recall. */
  f1: number;
}

/** One configuration's result. */
export interface BenchConfiguration {
  name: string;
  /** The signals that were active. */
  signals: string[];
  metrics: BenchMetrics;
  /** Per-question detail. */
  perQuery: BenchQueryResult[];
}

export interface BenchQueryResult {
  id: string;
  type: string;
  expected: string[];
  /** The expected entries that were found, in ranked order. */
  found: string[];
  /** Where each expected entry ranked (0 when it was not found). */
  expectedRanks: Array<{ id: string; rank: number }>;
  /** The rank (1-based) of the first expected entry, or 0 when there was none. */
  firstHitRank: number;
  precision: number;
  recall: number;
  mrr: number;
  map: number;
  f1: number;
}

export interface BenchReport {
  /** How many hits the precision is measured over. */
  k: number;
  /** The configurations, one per signal combination. */
  configurations: BenchConfiguration[];
  /** The configuration that is the headline number. */
  baseline: BenchConfiguration;
}

/** The metrics of a single query. */
export interface QueryMetrics {
  precision: number;
  recall: number;
  mrr: number;
  /** Average precision — the mean precision at each relevant hit's rank. */
  map: number;
  f1: number;
}

/**
 * Score one query against its ranked results.
 *
 * `precision` and `recall` are both measured **at k**:
 * `|relevant ∩ top-k| / k` and `|relevant ∩ top-k| / |relevant|`. The strict
 * precision punishes a ranking that buries the answer, and the recall says
 * how much of the answer set the cut kept. `mrr` uses the rank of the
 * *first* relevant hit anywhere in the list, and `map` scores the whole
 * ordering — it is the metric that sees a signal that reorders results
 * without changing which documents are in the top k.
 */
export function scoreQuery(
  expected: string[],
  ranked: string[],
  k: number,
): QueryMetrics {
  const relevant = new Set(expected);
  const top = ranked.slice(0, k);

  let hits = 0;
  for (const id of top) {
    if (relevant.has(id)) {
      hits++;
    }
  }

  const precision = hits / k;
  const recall = relevant.size === 0 ? 0 : hits / relevant.size;
  const firstIndex = ranked.findIndex((id) => relevant.has(id));
  const mrr = firstIndex >= 0 ? 1 / (firstIndex + 1) : 0;

  // Average precision: at each relevant hit, how much of the ranking so far
  // was relevant. This is what sees a signal that reorders the results
  // without changing which documents are in the top k.
  let apSum = 0;
  let seen = 0;
  for (let i = 0; i < ranked.length; i++) {
    if (!relevant.has(ranked[i] as string)) {
      continue;
    }
    seen++;
    apSum += seen / (i + 1);
  }
  const map = relevant.size === 0 ? 0 : apSum / relevant.size;

  const f1 =
    precision + recall === 0
      ? 0
      : (2 * precision * recall) / (precision + recall);

  return { precision, recall, mrr, map, f1 };
}

const mean = (values: number[]): number =>
  values.length === 0
    ? 0
    : values.reduce((sum, v) => sum + v, 0) / values.length;

/** Build the corpus documents of a fixture. */
export function buildBenchCorpus(fixture: BenchFixture): CorpusDoc[] {
  return fixture.corpus.map((entry) => ({
    docId: docIdFor(entry.text),
    id: entry.id,
    kind: entry.kind ?? "long_term",
    date: entry.date ?? "2026-06-01",
    text: entry.text,
    tags: [...entry.text.matchAll(/(?:^|\s)#([A-Za-z][\w-]*)/g)].map((match) =>
      (match[1] ?? "").toLowerCase(),
    ),
    links: [...entry.text.matchAll(/\[\[([^\]]+)\]\]/g)].map((match) =>
      (match[1] ?? "").trim().toLowerCase(),
    ),
    source: `bench:${entry.id}`,
    line: 1,
    createdAt: null,
  }));
}

/** The document ids of the fixture entries, keyed by their logical id. */
export function docIdsByLogicalId(fixture: BenchFixture): Map<string, string> {
  return new Map(
    fixture.corpus.map((entry) => [entry.id, docIdFor(entry.text)]),
  );
}

/** Rank one query against a corpus, through the real search path. */
export function rankQuery(
  documents: CorpusDoc[],
  query: string,
  options: {
    signals?: Signal[];
    weights?: Record<string, number>;
    aliases?: AliasTable;
    now?: Date;
  } = {},
): string[] {
  const aliases = options.aliases ?? {};
  const parsed = parseQueryDocument(query);
  const corpusTags = new Set(documents.flatMap((doc) => doc.tags));
  const corpusLinks = new Set(documents.flatMap((doc) => doc.links));
  const variants = lexicalVariants(parsed, corpusTags, corpusLinks).map(
    (terms) => expandAliases(terms, aliases),
  );

  const ctx: RankContext = {
    documents,
    query: parsed,
    variants,
    aliases,
    now: options.now ?? new Date(),
  };

  const signals = options.signals ?? buildSignals(options.weights ?? {}, ctx);
  // The same filter the search tool applies — the benchmark must score the
  // results the agent would actually get.
  return filterNegated(fuse(signals, ctx), parsed).map(
    (result) => result.doc.id,
  );
}

/** One configuration: a name, the signal weights, and the active signals. */
export interface BenchConfig {
  name: string;
  weights: Record<string, number>;
}

export interface BenchOptions {
  /** How many hits the precision is measured over. Default: 5. */
  k?: number;
  /** The weights of the full (hybrid) configuration. */
  weights?: Record<string, number>;
  /** The synonym table applied to the queries. */
  aliases?: AliasTable;
  /** The configuration the baseline numbers are taken from. Default: "hybrid". */
  baseline?: string;
}

/** The weights of the full (hybrid) configuration — the bench default. */
export const DEFAULT_WEIGHTS: Record<string, number> = {
  bm25: 1.0,
  tags: 1.4,
  links: 1.4,
  recency: 1.1,
  kind: 1.2,
  hyde: 0.9,
};

/**
 * The configurations to measure.
 *
 * The list is derived from the signal names, so a signal added to the ranker
 * shows up as its own row without the harness changing.
 */
export function benchConfigurations(
  weights: Record<string, number>,
): BenchConfig[] {
  const configs: BenchConfig[] = [
    { name: "keyword", weights: { bm25: weights.bm25 ?? 1 } },
    { name: "hybrid", weights: { ...weights } },
  ];
  for (const signal of Object.keys(weights)) {
    if (signal === "bm25") {
      continue;
    }
    const without = { ...weights };
    without[signal] = 0;
    configs.push({ name: `hybrid -${signal}`, weights: without });
  }
  return configs;
}

/**
 * Run the bench over a fixture.
 *
 * The report has one row per configuration — the full hybrid ranking, plain
 * keyword search, and the hybrid ranking with each signal taken away — so a
 * signal that does not earn its keep is visible.
 */
export function runBench(
  fixture: BenchFixture,
  options: BenchOptions = {},
): BenchReport {
  const k = options.k ?? 5;
  const weights = options.weights ?? DEFAULT_WEIGHTS;
  const aliases = options.aliases ?? {};
  const documents = buildBenchCorpus(fixture);

  const configurations: BenchConfiguration[] = [];

  for (const config of benchConfigurations(weights)) {
    const perQuery: BenchQueryResult[] = [];

    for (const query of fixture.queries) {
      const ranked = rankQuery(documents, query.query, {
        weights: config.weights,
        aliases,
      });
      const metrics = scoreQuery(query.expected, ranked, k);
      const relevant = new Set(query.expected);
      const firstIndex = ranked.findIndex((id) => relevant.has(id));
      perQuery.push({
        id: query.id,
        type: query.type,
        expected: query.expected,
        found: ranked.filter((id) => relevant.has(id)),
        expectedRanks: query.expected.map((id) => ({
          id,
          rank: ranked.indexOf(id) + 1,
        })),
        firstHitRank: firstIndex >= 0 ? firstIndex + 1 : 0,
        ...metrics,
      });
    }

    configurations.push({
      name: config.name,
      signals: Object.entries(config.weights)
        .filter(([, weight]) => weight > 0)
        .map(([name]) => name),
      metrics: {
        queries: perQuery.length,
        precisionAtK: mean(perQuery.map((q) => q.precision)),
        recall: mean(perQuery.map((q) => q.recall)),
        mrr: mean(perQuery.map((q) => q.mrr)),
        map: mean(perQuery.map((q) => q.map)),
        f1: mean(perQuery.map((q) => q.f1)),
      },
      perQuery,
    });
  }

  const baselineName = options.baseline ?? "hybrid";
  const baseline =
    configurations.find((config) => config.name === baselineName) ??
    configurations[0];
  if (!baseline) {
    throw new Error("the bench fixture produced no configurations");
  }

  return { k, configurations, baseline };
}

/** The report as a table. */
export function formatBenchReport(report: BenchReport): string {
  const rows = report.configurations.map((config) => ({
    configuration: config.name,
    signals: config.signals.join(", "),
    "P@k": config.metrics.precisionAtK.toFixed(3),
    recall: config.metrics.recall.toFixed(3),
    MRR: config.metrics.mrr.toFixed(3),
    MAP: config.metrics.map.toFixed(3),
    F1: config.metrics.f1.toFixed(3),
  }));

  const columns = Object.keys(rows[0] ?? {});
  const widths = columns.map((column) =>
    Math.max(
      column.length,
      ...rows.map((row) => (row[column as keyof typeof row] ?? "").length),
    ),
  );
  const line = (values: string[]): string =>
    values.map((value, i) => value.padEnd(widths[i] ?? 0)).join("  ");

  const out = [
    line(columns),
    line(widths.map((w) => "-".repeat(w))),
    ...rows.map((row) =>
      line(columns.map((column) => row[column as keyof typeof row] ?? "")),
    ),
  ];
  return out.join("\n");
}
