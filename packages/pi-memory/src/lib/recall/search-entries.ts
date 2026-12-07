import type { Message } from "@earendil-works/pi-ai";
import {
  bm25Rank,
  filterStopwords,
  looksLikeRegex,
  type SearchDocument,
  safeRegex,
  snippetRegex,
} from "../search/bm25";
import { textOf } from "./content";
import type { RenderedEntry } from "./render-entries";

export interface SearchHit extends RenderedEntry {
  /** Context snippet around the first matched term (only when query provided) */
  snippet?: string;
  /** Number of query terms matched (for ranking) */
  matchCount?: number;
}

/**
 * Wall-clock budget for one search. A normal query over 400 entries takes ~10ms,
 * so this only trips on pathological patterns that survive `hasNestedQuantifier`.
 * Aborting loudly beats returning a silently truncated match count.
 *
 * This is a per-entry checkpoint, not a hard per-call ceiling: JavaScript cannot
 * interrupt a running `RegExp.test`, so a single pathological entry still runs to
 * completion and the overshoot is caught on the next iteration. That bounds the
 * damage to one entry instead of the whole corpus, which is the point — the
 * unbounded case was N entries multiplied by the per-entry cost.
 */
const SEARCH_BUDGET_MS = 3000;

const startBudget = (): (() => boolean) => {
  const deadline = Date.now() + SEARCH_BUDGET_MS;
  return () => {
    if (Date.now() > deadline) {
      throw new Error(
        `Search aborted: query exceeded ${SEARCH_BUDGET_MS}ms. Simplify the pattern — ` +
          "nested quantifiers such as (a+)+ can make matching blow up.",
      );
    }
    return true;
  };
};

/** Line-based snippet: ±contextLines around first regex match. */
export const lineSnippet = (
  text: string,
  regex: RegExp,
  contextLines = 2,
): string | undefined => {
  const lines = text.split("\n");
  let matchIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line && regex.test(line)) {
      matchIdx = i;
      break;
    }
  }
  if (matchIdx === -1) {
    return undefined;
  }

  const start = Math.max(0, matchIdx - contextLines);
  const end = Math.min(lines.length, matchIdx + contextLines + 1);
  const slice = lines.slice(start, end);

  const parts: string[] = [];
  if (start > 0) {
    parts.push(`...(${start} lines above)`);
  }
  parts.push(...slice);
  if (end < lines.length) {
    parts.push(`...(${lines.length - end} lines below)`);
  }
  return parts.join("\n");
};

/** Build full searchable text for a message. */
export const fullText = (msg: Message): string => {
  if ((msg.role as string) === "bashExecution") {
    const bash = msg as unknown as { command?: string; output?: string };
    return `${bash.command ?? ""} ${bash.output ?? ""}`;
  }
  return textOf(msg.content);
};

function regexSearch(
  entries: RenderedEntry[],
  messages: Message[],
  rawQuery: string,
  checkBudget: () => boolean,
): SearchHit[] {
  const regex = safeRegex(rawQuery);
  const hits: SearchHit[] = [];
  for (let i = 0; i < entries.length; i++) {
    checkBudget();
    const e = entries[i];
    if (!e) {
      continue;
    }
    const msg = messages[i];
    const text = msg ? fullText(msg) : (e.summary ?? "");
    const hay = `${e.role} ${text} ${e.files?.join(" ") ?? ""}`;
    if (regex.test(hay)) {
      const snip = lineSnippet(text, regex);
      hits.push({ ...e, snippet: snip, matchCount: 1 } as SearchHit);
    }
  }
  return hits;
}

function bm25Search(
  entries: RenderedEntry[],
  messages: Message[],
  terms: string[],
  checkBudget: () => boolean,
): SearchHit[] {
  // A document for the shared BM25 core: the searchable text plus the entry
  // and message text needed for the snippet.
  // A document for the shared BM25 core: the searchable text plus the entry
  // and message text needed for the snippet. Every index contributes a
  // document — including holes — because the corpus size feeds the IDF.
  const documents: Array<
    SearchDocument & { entry: RenderedEntry | undefined; source: string }
  > = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const msg = messages[i];
    const text = msg ? fullText(msg) : (e?.summary ?? "");
    documents.push({
      id: String(i),
      text: `${e?.role ?? ""} ${text} ${e?.files?.join(" ") ?? ""}`,
      entry: e,
      source: text,
    });
  }

  const ranked = bm25Rank(documents, terms, { checkBudget });
  const snipRe = snippetRegex(terms);

  return ranked
    .filter((scored) => scored.item.entry)
    .map((scored) => ({
      ...scored.item.entry,
      snippet: lineSnippet(scored.item.source, snipRe),
      matchCount: scored.matchCount,
    })) as SearchHit[];
}

export const searchEntries = (
  entries: RenderedEntry[],
  messages: Message[],
  query?: string,
): SearchHit[] => {
  if (!query?.trim()) {
    return entries;
  }

  const rawQuery = query.trim();
  const checkBudget = startBudget();

  // If the query looks like a single regex pattern (contains metacharacters),
  // treat the whole thing as one pattern — don't split into terms.
  //
  // The detection is deliberately loose, so ordinary prose trips it: a trailing
  // "?" or "." turns the whole sentence into one pattern that must match
  // verbatim. On real sessions that path returned nothing 47.5% of the time
  // versus 1.1% for term search. Mode detection must never silently lose
  // results, so an empty regex result falls through to term search below.
  if (looksLikeRegex(rawQuery)) {
    const hits = regexSearch(entries, messages, rawQuery, checkBudget);
    if (hits.length > 0) {
      return hits;
    }
  }

  const rawTerms = rawQuery.split(/\s+/);
  const terms = filterStopwords(rawTerms);
  return bm25Search(entries, messages, terms, checkBudget);
};
