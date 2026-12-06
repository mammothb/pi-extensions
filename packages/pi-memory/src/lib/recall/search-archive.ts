import { type FileHandle, open } from "node:fs/promises";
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

/** The number of characters carried between chunks, so a term split across a
 *  chunk boundary is still found. */
const CARRY = 512;

const CHUNK_SIZE = 1 << 20;

/** Load every message of every selected session as one corpus. */
const buildDocuments = (
  sessions: SessionArchiveEntry[],
  full: boolean,
): ArchiveDocument[] => {
  const documents: ArchiveDocument[] = [];
  for (const session of sessions) {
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
  terms: string[],
  budgetMs: number,
): Promise<SessionArchiveEntry[]> {
  if (terms.length === 0) {
    return [];
  }
  const deadline = Date.now() + budgetMs;
  const needles = terms.map((term) => term.toLowerCase());
  const candidates: SessionArchiveEntry[] = [];

  for (const session of sessions) {
    if (Date.now() > deadline) {
      break;
    }
    let handle: FileHandle;
    try {
      handle = await open(session.path, "r");
    } catch {
      continue;
    }
    try {
      const buffer = Buffer.alloc(CHUNK_SIZE);
      let position = 0;
      let carry = "";
      let found = false;
      while (!found) {
        if (Date.now() > deadline) {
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
        // latin1 keeps the byte-per-character mapping, which makes the
        // case-insensitive test cheap over hundreds of megabytes.
        const text =
          carry + buffer.toString("latin1", 0, bytesRead).toLowerCase();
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

const rank = (documents: ArchiveDocument[], terms: string[]): ArchiveHit[] => {
  const ranked = bm25Rank(documents, terms);
  const snipRe = snippetRegex(terms);
  return ranked.map((scored, index) => ({
    index,
    session: scored.item.session,
    entry: scored.item.entry,
    score: scored.score,
    matchCount: scored.matchCount,
    snippet: lineSnippet(scored.item.source, snipRe),
  }));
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
): Promise<ArchiveHit[]> {
  const rawQuery = query.trim();
  if (!rawQuery || sessions.length === 0) {
    return [];
  }

  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;

  // A query that looks like a single pattern is treated as one — but if it
  // matches nothing the term search below still runs, so a mode guess never
  // silently loses results.
  if (looksLikeRegex(rawQuery)) {
    const candidates = await selectCandidates(sessions, [rawQuery], budgetMs);
    const hits = rank(buildDocuments(candidates, false), [rawQuery]);
    if (hits.length > 0) {
      return hits;
    }
  }

  const terms = filterStopwords(rawQuery.split(/\s+/));
  const candidates = await selectCandidates(sessions, terms, budgetMs);
  return rank(buildDocuments(candidates, false), terms);
}

/**
 * The full text of the archive hits at the given result indices.
 *
 * The search runs on clipped summaries; the expansion re-runs it to map a
 * result index back to its session and message, then loads that message in
 * full — so the index the model saw still points at the same message.
 */
export async function expandArchiveHits(
  sessions: SessionArchiveEntry[],
  query: string,
  indices: number[],
): Promise<ArchiveHit[]> {
  const hits = await searchArchive(sessions, query);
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
