import { type FileHandle, open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import {
  bm25Rank,
  filterStopwords,
  looksLikeRegex,
  type SearchDocument,
  safeRegex,
  snippetRegex,
} from "../search/bm25";
import type { SessionArchiveEntry } from "./archive";
import { type LoadedMessages, loadAllMessages } from "./load-messages";
import type { RenderedEntry } from "./render-entries";
import { fullText, lineSnippet } from "./search-entries";

/** One hit from the session archive. */
export interface ArchiveHit {
  /** Index of the hit in the result set. */
  index: number;
  /** The session the hit came from. */
  session: SessionArchiveEntry;
  /** The rendered message. */
  entry: RenderedEntry;
  /** The BM25 score. */
  score: number;
  /** How many query terms matched. */
  matchCount: number;
  /** Context around the first match. */
  snippet?: string;
}

export interface ArchiveSearchOptions {
  /** Wall-clock budget for the scan, in milliseconds. */
  budgetMs?: number;
}

/**
 * The result of an archive search.
 *
 * `complete` is false when the scan ran out of budget before it had looked
 * at every session: the hits are then a subset of what the archive holds,
 * and the caller must say so rather than present them as the whole answer.
 */
export interface ArchiveSearchResult {
  hits: ArchiveHit[];
  /** True when every selected session was scanned. */
  complete: boolean;
}

interface ArchiveDocument extends SearchDocument {
  session: SessionArchiveEntry;
  entry: RenderedEntry;
  source: string;
}

/**
 * Wall-clock budget for one archive scan.
 *
 * The archive holds every session on the machine — hundreds of megabytes —
 * so a scan has to be bounded. Exceeding it is reported, not hidden.
 */
const DEFAULT_BUDGET_MS = 5000;

/**
 * The budget of one archive search.
 *
 * One deadline covers the whole search — the candidate scan, the parsing of
 * the candidates, the ranking and the snippets. A budget that only covered
 * the scan would still let a search run for minutes over a large archive.
 */
interface Budget {
  deadline: number;
  /** True once the deadline has passed. */
  spent: boolean;
}

const startBudget = (budgetMs: number): Budget => ({
  deadline: Date.now() + budgetMs,
  spent: false,
});

/**
 * Whether there is budget left.
 *
 * It flips the budget to "spent" once the deadline passes, so every later
 * phase sees the same answer.
 */
const hasBudget = (budget: Budget): boolean => {
  if (budget.spent) {
    return false;
  }
  if (Date.now() >= budget.deadline) {
    budget.spent = true;
    return false;
  }
  return true;
};

/** The number of characters carried between chunks, so a term split across a
 *  chunk boundary is still found. */
const CARRY = 512;

/** The characters that mean something in a pattern. */
const REGEX_META = new Set([
  ".",
  "^",
  "$",
  "*",
  "+",
  "?",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  "|",
  "\\",
]);

/**
 * The literal every match of a pattern must contain — or null.
 *
 * The candidate filter is a fast substring scan, but the matcher behind it
 * treats a term as a pattern: "colou?r" matches "color", and a literal scan
 * for "colou?r" would reject every session that holds a hit.
 *
 * So the filter uses the text the pattern *requires*: the longest run of
 * literal characters that no match can do without. Conservative on purpose —
 * it may return a short string, or none at all, but it must never return
 * something a matching text does not contain.
 */
export function requiredLiteral(pattern: string): string | null {
  // An alternation can match without any particular run of literal text.
  if (pattern.includes("|")) {
    return null;
  }

  const runs: Array<{ text: string; after: string }> = [];
  let text = "";
  let depth = 0;

  const flush = (after: string): void => {
    if (text) {
      runs.push({ text, after });
    }
    text = "";
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? "";
    if (ch === "\\") {
      // The escaped character belongs to the escape, not to a literal run.
      flush(ch);
      i++;
      continue;
    }
    if (ch === "[") {
      // A character class is a set of alternatives, not text: "a-z" is not
      // required, "a" is.
      flush(ch);
      while (i + 1 < pattern.length) {
        i++;
        if (pattern[i] === "\\") {
          i++;
          continue;
        }
        if (pattern[i] === "]") {
          break;
        }
      }
      continue;
    }
    if (ch === "{") {
      // A quantifier: "{2,3}" counts repetitions, it is not text.
      flush(ch);
      while (i + 1 < pattern.length) {
        i++;
        if (pattern[i] === "}") {
          break;
        }
      }
      continue;
    }
    if (ch === "(") {
      flush(ch);
      depth++;
      continue;
    }
    if (ch === ")") {
      flush(ch);
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (REGEX_META.has(ch)) {
      flush(ch);
      continue;
    }
    if (depth > 0) {
      // Inside a group: the group may be optional, so nothing in it is
      // required.
      continue;
    }
    text += ch;
  }
  flush("");

  let best: string | null = null;
  for (const run of runs) {
    // A quantifier applies to the run *before* it, so a run that follows one
    // is still required — only a trailing quantifier makes a character of
    // this run optional.
    let candidate = run.text;
    // A trailing quantifier makes the last character optional.
    if (run.after === "?" || run.after === "*" || run.after === "{") {
      candidate = candidate.slice(0, -1);
    }
    if (candidate.length === 0) {
      continue;
    }
    if (!best || candidate.length > best.length) {
      best = candidate;
    }
  }
  return best;
}

const CHUNK_SIZE = 1 << 20;

/** Load every message of every selected session as one corpus. */
const buildDocuments = (
  sessions: SessionArchiveEntry[],
  full: boolean,
  budget: Budget,
): ArchiveDocument[] => {
  const documents: ArchiveDocument[] = [];
  for (const session of sessions) {
    if (!hasBudget(budget)) {
      // Parsing a session is the expensive part: stop when the budget is
      // gone, and report the result as partial.
      break;
    }
    let loaded: LoadedMessages;
    try {
      loaded = loadAllMessages(session.path, full);
    } catch {
      continue; // an unreadable or truncated session must not break the search
    }
    const { rendered, rawMessages } = loaded;
    for (let i = 0; i < rendered.length; i++) {
      const entry = rendered[i];
      if (!entry) {
        continue;
      }
      const msg = rawMessages[i];
      const text = msg ? fullText(msg) : entry.summary;
      documents.push({
        id: String(documents.length),
        text: `${entry.role} ${text} ${entry.files?.join(" ") ?? ""}`,
        session,
        entry,
        source: text,
      });
    }
  }
  return documents;
};

/**
 * The files that could contain a hit.
 *
 * The archive is far too large to parse, so the files are scanned as raw text
 * first — a case-insensitive substring test, which is a safe superset of the
 * word-boundary match the ranker uses. Only the files that survive are
 * parsed.
 */
async function selectCandidates(
  sessions: SessionArchiveEntry[],
  filters: (string | null)[],
  budget: Budget,
): Promise<SessionArchiveEntry[]> {
  if (filters.length === 0) {
    return [];
  }
  // A null filter means "no literal is required": every session qualifies,
  // and the file does not have to be scanned at all.
  const needles = filters
    .filter((filter): filter is string => filter !== null)
    .map((filter) => filter.toLowerCase());
  const openFilter = needles.length !== filters.length;
  const candidates: SessionArchiveEntry[] = [];

  for (const session of sessions) {
    // At the deadline the budget is spent: the scan stops and says so.
    if (!hasBudget(budget)) {
      break;
    }
    if (openFilter) {
      candidates.push(session);
      continue;
    }
    let handle: FileHandle;
    try {
      handle = await open(session.path, "r");
    } catch {
      continue;
    }
    try {
      const buffer = Buffer.alloc(CHUNK_SIZE);
      // The decoder keeps a character that straddles a chunk boundary, so
      // the text is always valid UTF-8 — the query terms are Unicode, and a
      // latin1 decode would make "café" look like "cafÃ©" and never match.
      const decoder = new StringDecoder("utf8");
      let position = 0;
      let carry = "";
      let found = false;
      while (!found) {
        if (!hasBudget(budget)) {
          // The session was only half read: it may hold a hit we did not
          // see, so the budget is spent and the result is partial.
          break;
        }
        const { bytesRead } = await handle.read(
          buffer,
          0,
          buffer.length,
          position,
        );
        if (bytesRead === 0) {
          break;
        }
        position += bytesRead;
        const text =
          carry + decoder.write(buffer.subarray(0, bytesRead)).toLowerCase();
        if (needles.some((needle) => text.includes(needle))) {
          found = true;
        }
        carry = text.slice(-CARRY);
      }
      if (found) {
        candidates.push(session);
      }
    } catch {
      // an unreadable session is skipped
    } finally {
      await handle.close().catch(() => {});
    }
  }

  return candidates;
}

const rank = (
  documents: ArchiveDocument[],
  terms: string[],
  budget: Budget,
): ArchiveHit[] => {
  const ranked = bm25Rank(documents, terms, {
    checkBudget: () => hasBudget(budget),
  });
  const snipRe = snippetRegex(terms);
  const hits: ArchiveHit[] = [];
  ranked.forEach((scored, index) => {
    if (!hasBudget(budget)) {
      // The snippets are the last expensive step; stop when the budget is
      // gone rather than run past it.
      return;
    }
    hits.push({
      index,
      session: scored.item.session,
      entry: scored.item.entry,
      score: scored.score,
      matchCount: scored.matchCount,
      snippet: lineSnippet(scored.item.source, snipRe),
    });
  });
  return hits;
};

/**
 * Search the session archive.
 *
 * The whole selection is one corpus, so the IDF is global — a term that is
 * rare across every session scores higher than one that is common in one of
 * them.
 */
export async function searchArchive(
  sessions: SessionArchiveEntry[],
  query: string,
  options: ArchiveSearchOptions = {},
): Promise<ArchiveSearchResult> {
  const rawQuery = query.trim();
  if (!rawQuery || sessions.length === 0) {
    return { hits: [], complete: true };
  }

  const budget = startBudget(options.budgetMs ?? DEFAULT_BUDGET_MS);

  // A query that looks like a single pattern is treated as one — but if it
  // matches nothing the term search below still runs, so a mode guess never
  // silently loses results.
  if (looksLikeRegex(rawQuery)) {
    const candidates = await selectCandidates(
      sessions,
      [requiredLiteral(rawQuery)],
      budget,
    );
    const hits = rank(
      buildDocuments(candidates, false, budget),
      [rawQuery],
      budget,
    );
    if (hits.length > 0) {
      return { hits, complete: !budget.spent };
    }
  }

  const terms = filterStopwords(rawQuery.split(/\s+/));
  const candidates = await selectCandidates(
    sessions,
    terms.map((term) => requiredLiteral(term)),
    budget,
  );
  return {
    hits: rank(buildDocuments(candidates, false, budget), terms, budget),
    complete: !budget.spent,
  };
}

/**
 * The full text of the given archive hits.
 *
 * The expansion works from the hits that were **displayed**, not from a
 * fresh search: the archive changes between the two calls — the active
 * session alone grows with every turn — and a fresh ranking would point the
 * same index at a different message.
 */
export async function expandArchiveHits(
  hits: ArchiveHit[],
  indices: number[],
): Promise<ArchiveHit[]> {
  const wanted = hits.filter((hit) => indices.includes(hit.index));
  if (wanted.length === 0) {
    return [];
  }

  const bySession = new Map<string, ArchiveHit[]>();
  for (const hit of wanted) {
    const list = bySession.get(hit.session.path) ?? [];
    list.push(hit);
    bySession.set(hit.session.path, list);
  }

  const expanded: ArchiveHit[] = [];
  for (const [path, sessionHits] of bySession) {
    const session = sessionHits[0]?.session;
    if (!session) {
      continue;
    }
    let loaded: LoadedMessages;
    try {
      loaded = loadAllMessages(path, true);
    } catch {
      continue;
    }
    for (const hit of sessionHits) {
      const full = loaded.rendered.find((r) => r.index === hit.entry.index);
      expanded.push({
        ...hit,
        entry: full ?? hit.entry,
        snippet: undefined,
      });
    }
  }

  return expanded.sort((a, b) => a.index - b.index);
}

/** Exported for the tests: the term set a query is searched with. */
export const archiveQueryTerms = (query: string): string[] =>
  filterStopwords(query.trim().split(/\s+/));

/** Exported for the tests: does the text match the term pattern? */
export const matchesTerm = (text: string, term: string): boolean =>
  safeRegex(term).test(text);
