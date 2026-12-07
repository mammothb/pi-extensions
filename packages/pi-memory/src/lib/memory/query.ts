import { escapeRegex, filterStopwords } from "../search/bm25";

/**
 * A parsed query document.
 *
 * The query is a *document*, not a string — the agent writes the fields:
 *
 * ```
 * intent: Find the auth note, avoid the OAuth migration note
 * lex: auth middleware session refresh -oauth
 * vec: how do we validate and rotate session tokens
 * hyde: The auth middleware validates a JWT and refreshes it with a rotating secret.
 * ```
 *
 * `lex:` is the lexical query, `hyde:` is a hypothetical answer the agent
 * wrote, `intent:` is disambiguation context, and `vec:` is reserved for a
 * future vector backend — with no vector backend it degrades into extra
 * lexical terms rather than being dropped.
 */
export interface ParsedQuery {
  /** The raw query text. */
  raw: string;
  /** Disambiguation context. Parsed and reported, never searched. */
  intent?: string;
  /** The lexical terms, as regex-safe patterns. */
  terms: string[];
  /** Terms that must not match; a document containing one is dropped. */
  negated: string[];
  /** The hypothetical answer passage, when the agent wrote one. */
  hyde?: string;
  /** The passage split into terms. */
  hydeTerms: string[];
  /** Terms from `vec:` — extra lexical terms until a vector backend exists. */
  vec: string[];
  /** True when the agent supplied no fields — the raw query drives the search. */
  implicit: boolean;
}

const FIELDS = ["intent", "lex", "vec", "hyde"] as const;
type Field = (typeof FIELDS)[number];

const FIELD_RE = /^(intent|lex|vec|hyde)\s*:\s*(.*)$/i;

/**
 * The pattern a term is matched with.
 *
 * A term matches a **word it is a prefix of**, never a fragment in the
 * middle of one. That rules out the classic accidents — "ci" inside
 * "decision", "ts" inside "tests", "ai" inside "chain" — while keeping the
 * useful cases: "postgres" finds "postgresql", "session" finds "sessions".
 *
 * A gap that is not a prefix ("data" → "database", "k8s" → "kubernetes") is
 * what the alias table is for.
 */
export const termPattern = (token: string): string =>
  `(?<!\\w)${escapeRegex(token)}\\w*(?!\\w)`;

/**
 * Strip the punctuation that clings to a term.
 *
 * A plain question arrives as "what did we decide about the database?" — the
 * question mark must not become part of the term, or it matches nothing.
 */
const cleanTerm = (token: string): string =>
  token
    .replace(/^[.,;:!?]+/, "")
    .replace(/[.,;:!?]+$/, "")
    .trim();

/**
 * Split a field value into terms.
 *
 * `"exact phrase"` is one term; `-word` negates; everything else is a word.
 * Terms are kept as plain words — the matcher wraps them, so the tag and
 * link signals can compare them literally.
 */
export function parseTerms(value: string): {
  terms: string[];
  negated: string[];
} {
  const terms: string[] = [];
  const negated: string[] = [];
  const pattern = /-?"[^"]*"|-?\S+/g;

  for (const match of value.matchAll(pattern)) {
    let token = match[0];
    let isNegated = false;
    if (token.startsWith("-")) {
      isNegated = true;
      token = token.slice(1);
    }
    token = cleanTerm(token.replace(/^"|"$/g, "").trim());
    if (!token) {
      continue;
    }
    (isNegated ? negated : terms).push(token);
  }

  return { terms, negated };
}

/**
 * Parse a query document.
 *
 * Lines of the form `field: value` set that field. Lines that follow a
 * `hyde:` field continue the passage (a hypothetical answer is prose);
 * any other continuation line adds terms.
 */
export function parseQueryDocument(text: string): ParsedQuery {
  const raw = text ?? "";
  const intent: string[] = [];
  const lex: string[] = [];
  const vec: string[] = [];
  const negated: string[] = [];
  const hyde: string[] = [];
  let sawField = false;
  let lastField: Field | undefined;
  for (const line of raw.split("\n")) {
    const match = FIELD_RE.exec(line.trim());
    if (match) {
      const field = (match[1] ?? "").toLowerCase() as Field;
      const value = (match[2] ?? "").trim();
      sawField = true;
      lastField = field;
      switch (field) {
        case "intent":
          if (value) {
            intent.push(value);
          }
          break;
        case "hyde":
          if (value) {
            hyde.push(value);
          }
          break;
        case "vec": {
          const parsed = parseTerms(value);
          vec.push(...parsed.terms);
          negated.push(...parsed.negated);
          break;
        }
        case "lex": {
          const parsed = parseTerms(value);
          lex.push(...parsed.terms);
          negated.push(...parsed.negated);
          break;
        }
      }
      continue;
    }

    if (!line.trim()) {
      lastField = undefined;
      continue;
    }

    // Continuation line.
    if (lastField === "hyde") {
      hyde.push(line.trim());
    } else if (lastField === "intent") {
      intent.push(line.trim());
    } else {
      const parsed = parseTerms(line.trim());
      lex.push(...parsed.terms);
      negated.push(...parsed.negated);
    }
  }

  const hydeText = hyde.join(" ").trim();
  const hydeTerms = parseTerms(hydeText).terms;

  if (!sawField) {
    // No fields: the whole query is the lexical query.
    const parsed = parseTerms(raw);
    return {
      raw,
      terms: parsed.terms,
      negated: parsed.negated,
      vec: [],
      hydeTerms: [],
      implicit: true,
    };
  }

  return {
    raw,
    intent: intent.length > 0 ? intent.join(" ") : undefined,
    terms: [...lex, ...vec],
    negated,
    hyde: hydeText || undefined,
    hydeTerms,
    vec,
    implicit: false,
  };
}

/**
 * The lexical variants of a query.
 *
 * When the agent wrote explicit fields, the lexical query is exactly what it
 * asked for. When it wrote a plain question, the variants are the raw terms,
 * the stopword-stripped terms, and the terms that are tags or links in the
 * corpus — fused by RRF so no single phrasing dominates.
 */
export function lexicalVariants(
  query: ParsedQuery,
  corpusTags: Set<string>,
  corpusLinks: Set<string>,
): string[][] {
  if (!query.implicit) {
    return query.terms.length > 0 ? [query.terms] : [];
  }

  const raw = query.terms;
  const meaningful = filterStopwords(raw);
  const structured = raw.filter(
    (term) =>
      corpusTags.has(term.toLowerCase()) || corpusLinks.has(term.toLowerCase()),
  );

  const variants: string[][] = [];
  if (raw.length > 0) {
    variants.push(raw);
  }
  if (meaningful.length > 0 && meaningful.join(" ") !== raw.join(" ")) {
    variants.push(meaningful);
  }
  if (structured.length > 0) {
    variants.push(structured);
  }
  return variants;
}

/** The synonym table: `{"postgres": ["postgresql", "pg"]}`. */
export type AliasTable = Record<string, string[]>;

/**
 * Add the alias expansions of the query terms.
 *
 * The table is a static map — no model, no network. A term that is an alias
 * key contributes its values as extra terms.
 */
export function expandAliases(terms: string[], aliases: AliasTable): string[] {
  if (Object.keys(aliases).length === 0) {
    return terms;
  }
  const expanded = [...terms];
  for (const term of terms) {
    const key = term.toLowerCase();
    // Only the table's **own** keys: "constructor", "toString" and friends
    // live on Object.prototype, and reading one would hand back a function
    // where an array of synonyms is expected.
    const values = Object.hasOwn(aliases, key) ? aliases[key] : undefined;
    if (!Array.isArray(values)) {
      continue;
    }
    for (const value of values) {
      const lowered = value.toLowerCase();
      if (!expanded.includes(lowered)) {
        expanded.push(lowered);
      }
    }
  }
  return expanded;
}
