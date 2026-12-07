/**
 * The shared BM25 core.
 *
 * One ranker for two consumers: the session recall (`lib/recall/`) and the
 * durable memory corpus (`lib/memory/`). The regex-safety guard lives here
 * because the core matches query terms as patterns — the JS regex engine
 * backtracks, so a nested unbounded quantifier such as `(a+)+` must never be
 * compiled.
 */

/** A document the ranker can score. */
export interface SearchDocument {
  /** Stable identity — used to map a score back to the source. */
  id: string;
  /** The searchable text. */
  text: string;
}

/** A scored document. */
export interface ScoredDocument<T extends SearchDocument> {
  item: T;
  score: number;
  /** Number of distinct query terms that matched. */
  matchCount: number;
}

export const escapeRegex = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Quantifier starting at `i`, if any. Only unbounded forms (+, *, {n,}) can
 *  drive catastrophic backtracking. */
const quantifierAt = (
  p: string,
  i: number,
): { len: number; unbounded: boolean } => {
  const c = p[i];
  if (c === "+" || c === "*") {
    return { len: 1, unbounded: true };
  }
  if (c === "{") {
    const end = p.indexOf("}", i);
    const body = end === -1 ? "" : p.slice(i + 1, end);
    if (/^\d+(,\d*)$/.test(body)) {
      return { len: end - i + 1, unbounded: body.endsWith(",") };
    }
  }
  return { len: 0, unbounded: false };
};

/** Thrown internally when a nested unbounded quantifier is detected. */
class NestedQuantifierError extends Error {}

/**
 * Detect an unbounded quantifier applied to a group that already contains one,
 * e.g. `(a+)+` or `(\w*)*`. That shape makes the engine explore exponentially
 * many splits on a non-matching input.
 */
const hasNestedQuantifier = (pattern: string): boolean => {
  try {
    return walkPattern(pattern);
  } catch (err) {
    if (err instanceof NestedQuantifierError) {
      return true;
    }
    throw err;
  }
};

/** Walk the pattern string tracking group nesting and quantifiers.
 *  Returns false if no nested unbounded quantifier is found.
 *  Detection is signaled by closeParen throwing NestedQuantifierError,
 *  caught by hasNestedQuantifier above. */
function walkPattern(pattern: string): boolean {
  const groups: boolean[] = [];
  let inClass = false;
  let i = 0;
  while (i < pattern.length) {
    const result = stepPattern(pattern, i, groups, inClass);
    i = result.nextI;
    inClass = result.inClass;
  }
  return false;
}

/**
 * Process one character / token at position `i`.
 * Returns the next position and whether we're inside a character class.
 * Mutates `groups` for group nesting tracking. Throws
 * NestedQuantifierError when a nested unbounded quantifier is detected.
 */
function stepPattern(
  pattern: string,
  i: number,
  groups: boolean[],
  inClass: boolean,
): { nextI: number; inClass: boolean } {
  const c = pattern[i];

  if (c === "\\") {
    return { nextI: i + 2, inClass };
  }

  if (inClass) {
    return { nextI: i + 1, inClass: c !== "]" };
  }

  if (c === "[") {
    return { nextI: i + 1, inClass: true };
  }

  if (c === "(") {
    groups.push(false);
    return { nextI: i + 1, inClass };
  }

  if (c === ")") {
    return { nextI: closeParen(pattern, i, groups), inClass };
  }

  const q = quantifierAt(pattern, i);
  if (q.unbounded && groups.length) {
    groups[groups.length - 1] = true;
    return { nextI: i + q.len, inClass };
  }

  return { nextI: i + 1, inClass };
}

/** Process a closing paren: pop the group's quantifier flag, check whether
 *  it combines with an outer quantifier into a nested unbounded form.
 *  If so, throws NestedQuantifierError to signal detection.
 *  Otherwise propagates the flag to the parent group and returns the
 *  index past the paren and any trailing quantifier. */
function closeParen(pattern: string, i: number, groups: boolean[]): number {
  const inner = groups.pop() ?? false;
  const q = quantifierAt(pattern, i + 1);
  if (inner && q.unbounded) {
    throw new NestedQuantifierError();
  }
  if (groups.length) {
    groups[groups.length - 1] ||= inner || q.unbounded;
  }
  return i + q.len + 1;
}

/**
 * The branches of a group, split on the top-level `|`.
 */
const splitAlternatives = (content: string): string[] => {
  const branches: string[] = [];
  let current = "";
  let depth = 0;
  let inClass = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i] ?? "";
    if (c === "\\") {
      current += content.slice(i, i + 2);
      i++;
      continue;
    }
    if (inClass) {
      current += c;
      if (c === "]") {
        inClass = false;
      }
      continue;
    }
    if (c === "[") {
      inClass = true;
      current += c;
      continue;
    }
    if (c === "(") {
      depth++;
      current += c;
      continue;
    }
    if (c === ")") {
      depth--;
      current += c;
      continue;
    }
    if (c === "|" && depth === 0) {
      branches.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  branches.push(current);
  return branches;
};

/** True when two branches start with the same text. */
const sharesPrefix = (a: string, b: string): boolean => {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return length > 0;
};

/**
 * Detect a quantified group whose alternatives overlap, e.g. `(a|aa)+`.
 *
 * The engine can split the input between the alternatives in exponentially
 * many ways, so a non-matching input takes exponential time. The search
 * budget cannot stop it: the regex runs to completion inside one call, and
 * no deadline is checked while it runs.
 *
 * This is a heuristic, not a proof — regex safety is not decidable in
 * general. It catches the shapes that actually bite: alternatives that
 * share a prefix, and alternatives that can match nothing at all.
 */
const hasAmbiguousQuantifiedAlternation = (pattern: string): boolean => {
  const stack: number[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] ?? "";
    if (c === "\\") {
      i++;
      continue;
    }
    if (inClass) {
      if (c === "]") {
        inClass = false;
      }
      continue;
    }
    if (c === "[") {
      inClass = true;
      continue;
    }
    if (c === "(") {
      stack.push(i);
      continue;
    }
    if (c !== ")") {
      continue;
    }
    const start = stack.pop();
    if (start === undefined) {
      continue;
    }
    // Only an unbounded repetition can blow up.
    if (!quantifierAt(pattern, i + 1).unbounded) {
      continue;
    }
    const branches = splitAlternatives(pattern.slice(start + 1, i));
    if (branches.length < 2) {
      continue;
    }
    // An alternative that matches nothing lets the engine repeat forever.
    if (branches.some((branch) => branch.length === 0)) {
      return true;
    }
    for (let a = 0; a < branches.length; a++) {
      for (let b = a + 1; b < branches.length; b++) {
        const first = branches[a];
        const second = branches[b];
        if (first && second && sharesPrefix(first, second)) {
          return true;
        }
      }
    }
  }
  return false;
};

/** Try to compile as regex; fall back to escaped literal. Patterns that can
 *  blow up — nested unbounded quantifiers, quantified groups with
 *  overlapping alternatives — are treated as literals rather than compiled. */
export const safeRegex = (pattern: string): RegExp => {
  if (
    hasNestedQuantifier(pattern) ||
    hasAmbiguousQuantifiedAlternation(pattern)
  ) {
    return new RegExp(escapeRegex(pattern), "i");
  }
  try {
    return new RegExp(pattern, "i");
  } catch {
    return new RegExp(escapeRegex(pattern), "i");
  }
};

// ── Stopwords for natural language queries ──
export const STOPWORDS = new Set([
  // English
  "the",
  "a",
  "an",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "may",
  "might",
  "can",
  "shall",
  "of",
  "in",
  "to",
  "for",
  "with",
  "on",
  "at",
  "from",
  "by",
  "as",
  "into",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "between",
  "out",
  "off",
  "over",
  "under",
  "again",
  "further",
  "then",
  "once",
  "here",
  "there",
  "when",
  "where",
  "why",
  "how",
  "all",
  "both",
  "each",
  "few",
  "more",
  "most",
  "other",
  "some",
  "such",
  "no",
  "nor",
  "not",
  "only",
  "own",
  "same",
  "so",
  "than",
  "too",
  "very",
  "just",
  "about",
  "it",
  "its",
  "that",
  "this",
  "what",
  "which",
  "who",
  "whom",
  "these",
  "those",
]);

/** Remove stopwords, keep meaningful terms. */
export const filterStopwords = (terms: string[]): string[] => {
  const meaningful = terms.filter(
    (t) => !STOPWORDS.has(t.toLowerCase()) && t.length > 1,
  );
  // If all terms were stopwords, return original (don't lose everything)
  return meaningful.length > 0 ? meaningful : terms;
};

/** Count how many distinct terms match the haystack. */
export const countMatches = (hay: string, terms: string[]): number => {
  let count = 0;
  for (const t of terms) {
    if (safeRegex(t).test(hay)) {
      count++;
    }
  }
  return count;
};

/** Detect if the query looks like a single regex pattern (contains regex metacharacters). */
export const looksLikeRegex = (query: string): boolean =>
  /[|*+?{}()[\]\\^$.]/.test(query);

/**
 * Build a regex for snippet highlighting — matches first available term.
 *
 * The alternatives come from `safeRegex`, so a pattern that would blow up
 * is a plain literal here too: the snippet must never be the place where an
 * unsafe pattern runs.
 */
export const snippetRegex = (terms: string[]): RegExp => {
  const alts = terms.map((t) => safeRegex(t).source);
  if (alts.length === 0) {
    return /(?!)/;
  }
  return new RegExp(alts.join("|"), "i");
};

// ── BM25-lite scoring ──
const BM25_K = 1.2;
const BM25_B = 0.75;

/** Count occurrences of a regex pattern in text. */
const termFreq = (text: string, pattern: RegExp): number => {
  const matches = text.match(new RegExp(pattern.source, "gi"));
  return matches ? matches.length : 0;
};

interface BM25Context {
  n: number; // total docs
  avgDl: number; // average doc length (words)
  df: Map<string, number>; // term -> number of docs containing it
}

/** Precompute IDF and avgDl across all docs. */
const buildBM25Context = (
  docs: string[],
  terms: string[],
  checkBudget: () => boolean,
): BM25Context => {
  const n = docs.length;
  const df = new Map<string, number>();
  let totalLen = 0;

  for (const doc of docs) {
    if (!checkBudget()) {
      // The budget is spent: the statistics are computed over what was
      // read, and the caller reports the result as partial.
      break;
    }
    totalLen += doc.split(/\s+/).length;
    for (const t of terms) {
      if (safeRegex(t).test(doc)) {
        df.set(t, (df.get(t) ?? 0) + 1);
      }
    }
  }

  return { n, avgDl: totalLen / Math.max(n, 1), df };
};

/** BM25 score for a single doc against query terms. */
const bm25Score = (doc: string, terms: string[], ctx: BM25Context): number => {
  const dl = doc.split(/\s+/).length;
  let score = 0;

  for (const t of terms) {
    const tf = termFreq(doc, safeRegex(t));
    if (tf === 0) {
      continue;
    }

    const docFreq = ctx.df.get(t) ?? 0;
    // IDF: log((N - df + 0.5) / (df + 0.5) + 1)
    const idf = Math.log((ctx.n - docFreq + 0.5) / (docFreq + 0.5) + 1);
    // TF saturation with length normalization
    const tfNorm =
      (tf * (BM25_K + 1)) /
      (tf + BM25_K * (1 - BM25_B + (BM25_B * dl) / ctx.avgDl));
    score += idf * tfNorm;
  }

  return score;
};

/**
 * Score documents against query terms, best first.
 *
 * Terms are treated as regular expressions (see {@link safeRegex}). Documents
 * that match no term are dropped. Ties keep their original order.
 */
export function bm25Rank<T extends SearchDocument>(
  documents: T[],
  terms: string[],
  options: { checkBudget?: () => boolean } = {},
): ScoredDocument<T>[] {
  // The budget check returns false to stop early; it may also throw.
  const checkBudget = options.checkBudget ?? (() => true);
  const docs = documents.map((doc) => doc.text);

  const ctx = buildBM25Context(docs, terms, checkBudget);
  const scored: ScoredDocument<T>[] = [];

  for (let i = 0; i < documents.length; i++) {
    if (!checkBudget()) {
      break;
    }
    const doc = documents[i];
    const hay = docs[i];
    if (!doc || !hay) {
      continue;
    }
    const matchCount = countMatches(hay, terms);
    if (matchCount === 0) {
      continue;
    }
    scored.push({
      item: doc,
      score: bm25Score(hay, terms, ctx),
      matchCount,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored;
}
