import { preview } from "./preview";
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
