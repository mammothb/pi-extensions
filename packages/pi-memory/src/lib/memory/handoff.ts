import { BRIEF_HEADINGS, SECTION_SEPARATOR } from "../compact/summary-contract";
import { parseStamp, todayStr } from "./entries";
import { parseScratchpad } from "./scratchpad";
import type { MemoryStore } from "./store";
import type { WriteResult } from "./types";

/** The label of the stamp that opens a handoff block. */
export const HANDOFF_LABEL = "HANDOFF";

/** The heading of a handoff block. */
export const HANDOFF_HEADING = "## Session Handoff";

export interface HandoffInput {
  /** The compiled summary text (the provider's output). */
  summary: string;
  /** The session id. */
  sessionId: string;
  /** How many lines of today's daily log to carry over. */
  logLines?: number;
  /** The clock. */
  now?: Date;
  /**
   * Identifies the cut this handoff describes. A second compaction of the
   * same cut does not write a second handoff.
   */
  cutId?: string;
}

/**
 * Split a compiled summary into its `[Heading]` sections.
 *
 * The provider emits `[Session Goal]`, `[Files & Changes]`, `[Commits]` and
 * `[User Preferences]`, followed by a brief transcript that is not a section.
 */
export function splitSummarySections(summary: string): Map<string, string> {
  const sections = new Map<string, string>();
  // Everything after the separator is the brief transcript, not a section.
  const head = summary.split(SECTION_SEPARATOR)[0] ?? summary;
  const pattern = /^\[(.+?)\]\s*$/gm;
  const matches = [...head.matchAll(pattern)];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const name = match?.[1];
    if (!name) {
      continue;
    }
    if ((BRIEF_HEADINGS as readonly string[]).includes(name)) {
      continue;
    }
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[i + 1]?.index ?? head.length;
    sections.set(name, head.slice(start, end).trim());
  }
  return sections;
}

/**
 * The daily log's content without the blocks the lifecycle writers own.
 *
 * Without this, every handoff would quote the previous handoff and the log
 * would grow quadratically.
 */
export function contentWithoutLifecycleBlocks(
  entries: Array<{ stamp: string | null; text: string }>,
): string {
  return entries
    .filter((entry) => {
      // The label comes from the stamp parser, not from a regex of our own:
      // the stamp puts the date between the label and the token.
      const label = entry.stamp ? parseStamp(entry.stamp)?.label : null;
      return !label || !LIFECYCLE_LABELS.includes(label);
    })
    .map((entry) => entry.text)
    .join("\n");
}

/** The last `count` lines of a text, without the trailing blank ones. */
export function tailLines(text: string, count: number): string[] {
  if (count <= 0) {
    return [];
  }
  const lines = text.split("\n");
  while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") {
    lines.pop();
  }
  return lines.slice(-count);
}

export interface HandoffContext {
  /** The open scratchpad items. */
  scratchpad?: string[];
  /** The tail of today's daily log. */
  logTail?: string[];
}

/** Render the handoff block (without the stamp). */
export function formatHandoff(
  input: HandoffInput,
  context: HandoffContext = {},
): string {
  const sections = splitSummarySections(input.summary);
  const lines: string[] = [HANDOFF_HEADING];

  const section = (key: string, heading: string): void => {
    const body = sections.get(key);
    if (!body) {
      return;
    }
    lines.push(`**${heading}:**`);
    lines.push(body);
  };

  section("Session Goal", "Goals");
  section("Files & Changes", "Files");
  section("Commits", "Commits");
  section("User Preferences", "Preferences");

  if (context.scratchpad && context.scratchpad.length > 0) {
    lines.push("**Open scratchpad items:**");
    for (const item of context.scratchpad) {
      lines.push(`- [ ] ${item}`);
    }
  }

  if (context.logTail && context.logTail.length > 0) {
    lines.push("**Recent daily log context:**");
    lines.push(...context.logTail);
  }

  return lines.join("\n");
}

/**
 * The labels of the blocks the lifecycle writers own.
 *
 * They are excluded from the "recent daily log context" — otherwise each
 * handoff would carry the previous one and the log would grow quadratically.
 */
export const LIFECYCLE_LABELS = [HANDOFF_LABEL, "SESSION"];

/**
 * The sections of a lifecycle block that are **not** worth injecting.
 *
 * The file list is a file-access trace, and the scratchpad items and the
 * recent-log context repeat what their own sections already inject. What
 * remains — the goal, the commits, the preferences — is the semantic part,
 * the same kind of content upstream's LLM recap produced (decisions, lessons,
 * follow-ups).
 *
 * This is a blacklist on purpose: the handoff and the session summary label
 * their sections differently ("Goals" vs "Session Goal"), and a section that
 * is added later is semantic until proven otherwise.
 */
export const EXCLUDED_SECTIONS = [
  "Files",
  "Files & Changes",
  "Open scratchpad items",
  "Recent daily log context",
];

/**
 * The part of a lifecycle block that is worth injecting.
 *
 * The sections in {@link EXCLUDED_SECTIONS} are dropped, and so is the
 * block's heading (the stamp already identifies it). A block with nothing
 * semantic left yields an empty string — the caller then drops it entirely.
 */
export function semanticSlice(text: string): string {
  const kept: string[] = [];
  let keeping = false;
  for (const line of text.split("\n")) {
    const match = /^\*\*(.+?):\*\*\s*$/.exec(line.trim());
    if (match) {
      keeping = !EXCLUDED_SECTIONS.includes(match[1] ?? "");
      if (keeping) {
        kept.push(line.trim());
      }
      continue;
    }
    if (keeping) {
      kept.push(line);
    }
  }
  return kept.join("\n").trim();
}

/** The cut of the last handoff that was written. */
let lastHandoffCut: string | null = null;

/** Forget the last handoff — used by the tests. */
export function resetHandoffState(): void {
  lastHandoffCut = null;
}

/**
 * Write a handoff block into today's daily log.
 *
 * The block carries the structured session summary (goals, files, commits,
 * preferences) plus the open scratchpad items and the tail of today's log —
 * richer than the "scratchpad + last lines" dump upstream writes.
 *
 * Returns null when the same cut was already handed off.
 */
export async function writeHandoff(
  store: MemoryStore,
  input: HandoffInput,
): Promise<WriteResult | null> {
  if (input.cutId && input.cutId === lastHandoffCut) {
    return null;
  }

  const now = input.now ?? new Date();
  const today = todayStr(now);

  const daily = await store.readDaily(today);
  const logTail = tailLines(
    contentWithoutLifecycleBlocks(daily?.entries ?? []),
    input.logLines ?? 15,
  );

  const scratchpad = parseScratchpad(await store.readScratchpad())
    .filter((item) => !item.done)
    .map((item) => item.text);

  const body = formatHandoff(input, { scratchpad, logTail });
  const result = await store.appendDaily(body, {
    now,
    sessionId: input.sessionId,
    label: HANDOFF_LABEL,
  });

  lastHandoffCut = input.cutId ?? null;
  return result;
}
