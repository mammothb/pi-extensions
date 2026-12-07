import { bm25Rank, type SearchDocument, safeRegex } from "../search/bm25";
import type { CorpusDoc } from "./corpus";
import {
  type AliasTable,
  expandAliases,
  type ParsedQuery,
  termPattern,
} from "./query";

/** One ranked document from a signal. */
export interface RankedHit {
  docId: string;
  score: number;
}

/**
 * A signal: one ranked list over the corpus.
 *
 * Signals are **data**, not code paths — the ranker is a list of them and RRF
 * fuses their lists. Adding a signal is adding one entry; the fusion code
 * does not change.
 *
 * A signal never talks to a model: it returns `{ docId, score }` and nothing
 * else. That is what keeps the ranker model-free (proposal §5.4 rule 5) while
 * leaving a future vector signal possible.
 */
export interface Signal {
  /** The name shown in the explain output. */
  name: string;
  /** The RRF weight of this signal. */
  weight: number;
  /**
   * A promotion signal (recency, kind) ranks every document and only
   * re-orders the ones another signal matched — it never selects a document
   * on its own.
   */
  promotion?: boolean;
  rank(ctx: RankContext): RankedHit[];
}

/** Everything a signal may look at. */
export interface RankContext {
  documents: CorpusDoc[];
  query: ParsedQuery;
  /** The lexical variants of the query, already alias-expanded. */
  variants: string[][];
  /** The synonym table. */
  aliases: AliasTable;
  /** "Now" — for recency decay. */
  now: Date;
}

/** One signal's contribution to one document. */
export interface SignalContribution {
  signal: string;
  weight: number;
  /** 1-based rank of the document in that signal's list. */
  rank: number;
  /** The signal's own score for the document. */
  score: number;
  /** What the signal added to the fused score. */
  contribution: number;
}

/** A fused result. */
export interface RankedDocument {
  doc: CorpusDoc;
  score: number;
  /** Per-signal contributions, in the order the signals ran. */
  explain: SignalContribution[];
}

/** The RRF constant — the standard value qmd uses. */
export const RRF_K = 60;

/** Bonus for the top-ranked document of a signal, and for ranks 2-3. */
const TOP_RANK_BONUS = 0.05;
const NEAR_TOP_BONUS = 0.02;

const rankBonus = (rank: number): number => {
  if (rank === 1) {
    return TOP_RANK_BONUS;
  }
  if (rank <= 3) {
    return NEAR_TOP_BONUS;
  }
  return 0;
};

/**
 * The weight of a signal.
 *
 * A variant signal (`bm25.stop`) inherits the weight of its base signal
 * (`bm25`) unless the configuration names it explicitly.
 */
export function weightOf(
  weights: Record<string, number>,
  name: string,
): number {
  if (name in weights) {
    return weights[name] ?? 0;
  }
  const base = name.split(".")[0] ?? name;
  return weights[base] ?? 0;
}

const toDocuments = (docs: CorpusDoc[]): SearchDocument[] =>
  docs.map((doc) => ({ id: doc.docId, text: doc.text }));

/**
 * The BM25 signal — one per lexical variant of the query.
 *
 * The terms are plain words; the matcher wraps them into word-boundary
 * patterns, so "ci" does not hit "decision".
 */
const bm25Signal = (name: string, weight: number, terms: string[]): Signal => ({
  name,
  weight,
  rank(ctx) {
    if (terms.length === 0) {
      return [];
    }
    const documents = toDocuments(ctx.documents);
    const ranked = bm25Rank(
      documents,
      terms.map((term) => termPattern(term)),
    );
    return ranked.map((hit) => ({ docId: hit.item.id, score: hit.score }));
  },
});

/** Exact-match signal over `#tags`. */
const tagsSignal = (weight: number): Signal => ({
  name: "tags",
  weight,
  rank(ctx) {
    const wanted = new Set(
      ctx.variants.flat().map((term) => term.toLowerCase()),
    );
    if (wanted.size === 0) {
      return [];
    }
    const hits: RankedHit[] = [];
    for (const doc of ctx.documents) {
      const matched = doc.tags.filter((tag) => wanted.has(tag)).length;
      if (matched > 0) {
        hits.push({ docId: doc.docId, score: matched });
      }
    }
    return hits.sort((a, b) => b.score - a.score);
  },
});

/** Exact-match signal over `[[links]]`. */
const linksSignal = (weight: number): Signal => ({
  name: "links",
  weight,
  rank(ctx) {
    const wanted = new Set(
      ctx.variants.flat().map((term) => term.toLowerCase()),
    );
    if (wanted.size === 0) {
      return [];
    }
    const hits: RankedHit[] = [];
    for (const doc of ctx.documents) {
      const matched = doc.links.filter((link) => wanted.has(link)).length;
      if (matched > 0) {
        hits.push({ docId: doc.docId, score: matched });
      }
    }
    return hits.sort((a, b) => b.score - a.score);
  },
});

/** Recency: newer first, daily entries decaying over 30 days. */
const recencySignal = (weight: number): Signal => ({
  name: "recency",
  weight,
  promotion: true,
  rank(ctx) {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const hits = ctx.documents.map((doc) => {
      const created = doc.createdAt ? Date.parse(doc.createdAt) : NaN;
      const ageDays = Number.isNaN(created)
        ? 3650
        : Math.max(0, (ctx.now.getTime() - created) / DAY_MS);
      // A daily entry decays over 30 days; curated memory barely decays.
      const decay = doc.kind === "daily" ? Math.max(0, 1 - ageDays / 30) : 1;
      return { docId: doc.docId, score: decay };
    });
    return hits.sort((a, b) => b.score - a.score);
  },
});

/** Kind promotion: curated long-term memory outranks the daily log. */
const kindSignal = (weight: number): Signal => ({
  name: "kind",
  weight,
  promotion: true,
  rank(ctx) {
    const hits = ctx.documents.map((doc) => ({
      docId: doc.docId,
      score: doc.kind === "long_term" ? 1 : 0.6,
    }));
    return hits.sort((a, b) => b.score - a.score);
  },
});

/**
 * Build the signal list.
 *
 * The list is driven by the configuration weights: `search.signals.<name>`.
 * A weight of 0 disables the signal. The lexical variants of an implicit
 * query become separate `bm25.*` signals so that RRF can fuse them.
 */
export function buildSignals(
  weights: Record<string, number>,
  ctx: RankContext,
): Signal[] {
  const signals: Signal[] = [];

  ctx.variants.forEach((terms, index) => {
    const name = index === 0 ? "bm25" : `bm25.v${index}`;
    const weight = weightOf(weights, name);
    if (weight <= 0 || terms.length === 0) {
      return;
    }
    signals.push(bm25Signal(name, weight, terms));
  });

  const hydeTerms = ctx.query.hyde
    ? expandAliases(ctx.query.hydeTerms, ctx.aliases)
    : [];
  const hydeWeight = weightOf(weights, "hyde");
  if (hydeWeight > 0 && hydeTerms.length > 0) {
    signals.push(bm25Signal("hyde", hydeWeight, hydeTerms));
  }

  const tagsWeight = weightOf(weights, "tags");
  if (tagsWeight > 0) {
    signals.push(tagsSignal(tagsWeight));
  }

  const linksWeight = weightOf(weights, "links");
  if (linksWeight > 0) {
    signals.push(linksSignal(linksWeight));
  }

  const recencyWeight = weightOf(weights, "recency");
  if (recencyWeight > 0) {
    signals.push(recencySignal(recencyWeight));
  }

  const kindWeight = weightOf(weights, "kind");
  if (kindWeight > 0) {
    signals.push(kindSignal(kindWeight));
  }

  return signals;
}

/**
 * Fuse the signals with RRF.
 *
 * `score = Σ weight / (k + rank)` over the signals, plus a small bonus for
 * the top of each list. Documents that only appear in promotion signals are
 * dropped — they matched nothing.
 */
/**
 * Drop the documents that match a negated term.
 *
 * `lex: decision -oauth` means "decision, but not oauth". The exclusion is a
 * filter over the document *text*, not over the ranking, so it is applied
 * after the fusion — and it lives here so the search tool and the benchmark
 * cannot drift apart.
 */
export function filterNegated(
  results: RankedDocument[],
  query: ParsedQuery,
): RankedDocument[] {
  if (query.negated.length === 0) {
    return results;
  }
  return results.filter(
    (result) =>
      !query.negated.some((term) =>
        safeRegex(termPattern(term)).test(result.doc.text),
      ),
  );
}

export function fuse(signals: Signal[], ctx: RankContext): RankedDocument[] {
  const totals = new Map<string, number>();
  const traces = new Map<string, SignalContribution[]>();
  const matched = new Set<string>();

  for (const signal of signals) {
    const hits = signal.rank(ctx);
    // One hit per identity. The store can hold the same body twice — a
    // curated memory and a daily note, or the same note twice — and both
    // copies share the docId (it is a hash of the text). The second copy
    // would add another contribution to the same total and push the entry
    // up the ranking for no reason.
    const seen = new Set<string>();
    hits.forEach((hit, index) => {
      if (seen.has(hit.docId)) {
        return;
      }
      seen.add(hit.docId);
      const rank = index + 1;
      const contribution = signal.weight / (RRF_K + rank) + rankBonus(rank);
      totals.set(hit.docId, (totals.get(hit.docId) ?? 0) + contribution);
      const list = traces.get(hit.docId) ?? [];
      list.push({
        signal: signal.name,
        weight: signal.weight,
        rank,
        score: hit.score,
        contribution,
      });
      traces.set(hit.docId, list);
      if (!signal.promotion) {
        matched.add(hit.docId);
      }
    });
  }

  const results: RankedDocument[] = [];
  const emitted = new Set<string>();
  for (const doc of ctx.documents) {
    // One result per identity: the same docId twice in a page of hits is
    // noise, and the agent would fetch the same entry twice.
    if (!matched.has(doc.docId) || emitted.has(doc.docId)) {
      continue;
    }
    emitted.add(doc.docId);
    results.push({
      doc,
      score: totals.get(doc.docId) ?? 0,
      explain: traces.get(doc.docId) ?? [],
    });
  }

  return results.sort((a, b) => b.score - a.score);
}
