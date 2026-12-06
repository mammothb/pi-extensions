import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeAliases } from "../src/lib/memory/aliases";
import {
  type BenchFixture,
  benchConfigurations,
  formatBenchReport,
  runBench,
  scoreQuery,
} from "../src/lib/memory/bench";

const here = dirname(fileURLToPath(import.meta.url));
interface BenchFixtureFile extends BenchFixture {
  aliases?: Record<string, string[]>;
  baseline?: {
    recorded?: string;
    k?: number;
    expected?: Record<
      string,
      {
        precisionAtK: number;
        recall: number;
        mrr: number;
        map: number;
        f1: number;
      }
    >;
  };
}

const fixture = JSON.parse(
  readFileSync(join(here, "fixtures/recall-queries.json"), "utf-8"),
) as BenchFixtureFile;

describe("scoreQuery", () => {
  it("scores a perfect ranking", () => {
    // Two expected entries, both in the top 2 of k=5.
    const metrics = scoreQuery(["a", "b"], ["a", "b", "c", "d", "e"], 5);
    expect(metrics.precision).toBeCloseTo(2 / 5);
    expect(metrics.recall).toBe(1);
    expect(metrics.mrr).toBe(1);
    expect(metrics.map).toBe(1);
    expect(metrics.f1).toBeCloseTo((2 * (2 / 5) * 1) / (2 / 5 + 1));
  });

  it("scores a ranking that misses one", () => {
    // One of the two expected entries is missing; the other is first.
    const metrics = scoreQuery(["a", "b"], ["a", "c", "d", "e", "f"], 5);
    expect(metrics.precision).toBeCloseTo(1 / 5);
    expect(metrics.recall).toBeCloseTo(0.5);
    expect(metrics.mrr).toBe(1);
    // AP = (1/1) / 2 — one relevant hit, at rank 1.
    expect(metrics.map).toBeCloseTo(0.5);
  });

  it("scores a ranking that buries the answer", () => {
    const metrics = scoreQuery(["a"], ["x", "y", "z", "a"], 5);
    expect(metrics.precision).toBeCloseTo(1 / 5);
    expect(metrics.recall).toBe(1);
    expect(metrics.mrr).toBeCloseTo(0.25);
    expect(metrics.map).toBeCloseTo(0.25);
  });

  it("scores no hits", () => {
    const metrics = scoreQuery(["a"], ["x", "y"], 5);
    expect(metrics.precision).toBe(0);
    expect(metrics.recall).toBe(0);
    expect(metrics.mrr).toBe(0);
    expect(metrics.map).toBe(0);
    expect(metrics.f1).toBe(0);
  });

  it("measures precision and recall at k", () => {
    // The relevant entry is at rank 5, so a cut of 2 keeps none of it.
    const metrics = scoreQuery(["a"], ["x", "y", "z", "w", "a"], 2);
    expect(metrics.precision).toBe(0);
    expect(metrics.recall).toBe(0);
    // MRR and MAP still see it — they are not cut by k.
    expect(metrics.mrr).toBeCloseTo(0.2);
    expect(metrics.map).toBeCloseTo(0.2);
  });
});

describe("benchConfigurations", () => {
  it("derives one configuration per signal", () => {
    const configs = benchConfigurations({
      bm25: 1,
      tags: 1.4,
      recency: 1.1,
    });
    expect(configs.map((c) => c.name)).toEqual([
      "keyword",
      "hybrid",
      "hybrid -tags",
      "hybrid -recency",
    ]);
  });

  it("drops the signal from the weights", () => {
    const configs = benchConfigurations({ bm25: 1, tags: 1.4 });
    const withoutTags = configs.find((c) => c.name === "hybrid -tags");
    expect(withoutTags?.weights.tags).toBe(0);
  });
});

describe("the bench fixture", () => {
  it("has questions of every kind", () => {
    const types = new Set(fixture.queries.map((q) => q.type));
    for (const type of ["exact", "tag", "paraphrased", "date", "cross-day"]) {
      expect(types.has(type)).toBe(true);
    }
    expect(fixture.queries.length).toBeGreaterThanOrEqual(20);
  });

  it("only expects entries that exist in the corpus", () => {
    const ids = new Set(fixture.corpus.map((entry) => entry.id));
    for (const query of fixture.queries) {
      expect(query.expected.length).toBeGreaterThan(0);
      for (const id of query.expected) {
        expect(ids.has(id)).toBe(true);
      }
    }
  });
});

describe("runBench", () => {
  const report = runBench(fixture, {
    aliases: normalizeAliases(fixture.aliases ?? {}),
    k: 5,
  });

  it("reports every configuration", () => {
    const names = report.configurations.map((c) => c.name);
    expect(names).toContain("keyword");
    expect(names).toContain("hybrid");
    expect(names.some((name) => name.startsWith("hybrid -"))).toBe(true);
  });

  it("finds the expected entry first for every question", () => {
    for (const query of report.baseline.perQuery) {
      expect(
        query.firstHitRank,
        `${query.id}: expected ${query.expected.join(", ")}`,
      ).toBe(1);
    }
  });

  it("keeps the baseline metrics", () => {
    // The recorded baseline — later phases must not regress it.
    const expected = fixture.baseline?.expected?.hybrid;
    expect(expected).toBeTruthy();
    const metrics = report.baseline.metrics;
    expect(metrics.precisionAtK).toBeCloseTo(expected?.precisionAtK ?? 0, 3);
    expect(metrics.recall).toBeCloseTo(expected?.recall ?? 0, 3);
    expect(metrics.mrr).toBeCloseTo(expected?.mrr ?? 0, 3);
    expect(metrics.f1).toBeCloseTo(expected?.f1 ?? 0, 3);
  });

  it("formats a table with a column per metric", () => {
    const table = formatBenchReport(report);
    expect(table).toContain("configuration");
    expect(table).toContain("MAP");
    expect(table).toContain("hybrid");
  });
});
