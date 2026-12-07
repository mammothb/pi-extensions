import { safeRegex } from "../search/bm25";
import type { CorpusDoc } from "./corpus";
import { preview } from "./preview";
import { termPattern } from "./query";
import type { RankedDocument } from "./rank";
import type { ScratchpadItem } from "./scratchpad";
import type { Entry, WriteResult } from "./types";

/** Confirmation for a completed write. */
export function formatStoredEntry(result: WriteResult, body: string): string {
  const where =
    result.target === "daily"
      ? `today's daily log (${result.id ?? "today"})`
      : `long-term memory as entry \`${result.id ?? "unknown"}\``;
  const docId = result.docId ? `, docId \`${result.docId}\`` : "";
  const text = body.trim();
  return text
    ? `Stored in ${where}${docId}.\n\n${preview(text)}`
    : `Stored in ${where}${docId}.`;
}

/** The curated long-term entries, newest first. */
export function formatLongTermEntries(entries: Entry[]): string {
  if (entries.length === 0) {
    return "No long-term memories stored yet.";
  }
  const body = entries
    .map(
      (entry) =>
        `[${entry.id}] docId=${entry.docId} (${entry.date})\n${entry.text}`,
    )
    .join("\n\n");
  return preview(body);
}

/** The blocks of one daily log, oldest first. */
export function formatDailyEntries(entries: Entry[], raw?: string): string {
  if (entries.length === 0) {
    return raw ? preview(raw) : "That day has no entries.";
  }
  const body = entries
    .map((entry) =>
      entry.stamp
        ? `${entry.stamp}\n${entry.text}`
        : `<!-- ${entry.date} -->\n${entry.text}`,
    )
    .join("\n\n");
  return preview(body, { mode: "end" });
}

/** The daily logs available, newest first. */
export function formatDailyDates(dates: string[]): string {
  if (dates.length === 0) {
    return "No daily logs yet.";
  }
  return preview(dates.join("\n"));
}

/** The scratchpad file, verbatim (capped). */
export function formatScratchpadFile(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) {
    return "The scratchpad is empty.";
  }
  return preview(trimmed);
}

/** The scratchpad checklist items. */
export function formatScratchpadItems(items: ScratchpadItem[]): string {
  if (items.length === 0) {
    return "The scratchpad has no items.";
  }
  const body = items
    .map((item) => `- [${item.done ? "x" : " "}] ${item.text}`)
    .join("\n");
  return preview(body);
}

/** Split text into sentences, keeping the terminator. */
const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

/**
 * The sentence that matches one of the terms (A14).
 *
 * A sentence, not the whole entry: the model gets the one line that answers
 * the question without paying for the rest of the entry.
 */
export function sentenceSnippet(
  text: string,
  terms: string[],
  maxLength = 240,
): string | undefined {
  if (terms.length === 0) {
    return undefined;
  }
  // The terms are matched exactly the way the ranker matches them: escaped,
  // and as a word prefix. Compiling a raw term as a regex would let a query
  // smuggle in a pattern — and a pathological one ("(a+)+$" against a long
  // run of "a"s) would hang the extension's main thread.
  const patterns = terms
    .filter((term) => term.trim().length > 0)
    .map((term) => safeRegex(termPattern(term)));
  for (const sentence of sentences(text)) {
    if (patterns.some((pattern) => pattern.test(sentence))) {
      return sentence.length > maxLength
        ? `${sentence.slice(0, maxLength)}…`
        : sentence;
    }
  }
  return undefined;
}

/** One search result, model-facing. */
export function formatSearchResult(
  result: RankedDocument,
  terms: string[],
): string {
  const doc: CorpusDoc = result.doc;
  const snippet = sentenceSnippet(doc.text, terms);
  const head = `[${doc.docId}] ${doc.kind} ${doc.date}`;
  const tags = doc.tags.length > 0 ? ` #${doc.tags.join(" #")}` : "";
  const links = doc.links.length > 0 ? ` [[${doc.links.join("]] [[")}]]` : "";
  // The body is capped per hit: the pagination counts the hits it returns,
  // so a hit must not be able to push the others out of the output.
  const body = snippet ?? preview(doc.text, { maxChars: 240 });
  return `${head}${tags}${links}\n${body}`;
}

/** The search results, model-facing. */
export function formatSearchResults(
  results: RankedDocument[],
  terms: string[],
  options: { explain?: boolean } = {},
): string {
  if (results.length === 0) {
    return "No matching memories.";
  }
  const body = results
    .map((result) => {
      const line = formatSearchResult(result, terms);
      if (!options.explain) {
        return line;
      }
      const trace = result.explain
        .map(
          (c) =>
            `    ${c.signal} (w=${c.weight}) rank=${c.rank} score=${c.score.toFixed(3)} +${c.contribution.toFixed(4)}`,
        )
        .join("\n");
      return `${line}\n  fused=${result.score.toFixed(4)}\n${trace}`;
    })
    .join("\n\n");
  // No shared character cap here: the hits are already capped one by one,
  // and the pagination counts the hits it returns — a shared cap would drop
  // the last ones while the count still claimed them.
  return body;
}

/** One entry fetched by docid, model-facing. */
export function formatMemoryGet(doc: CorpusDoc): string {
  const head = `[${doc.docId}] ${doc.kind} ${doc.date}${doc.createdAt ? ` (${doc.createdAt})` : ""}`;
  const meta = `  source: ${doc.source}${doc.line > 0 ? `:${doc.line}` : ""}`;
  return `${head}\n${meta}\n\n${doc.text}`;
}
