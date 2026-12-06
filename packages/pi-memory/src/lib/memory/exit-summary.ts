import type { Message } from "@earendil-works/pi-ai";
import type { SummaryProvider } from "../compact/summary-provider";
import { todayStr } from "./entries";
import { splitSummarySections } from "./handoff";
import type { MemoryStore } from "./store";
import type { WriteResult } from "./types";

/** The label of the stamp that opens a session summary block. */
export const SESSION_LABEL = "SESSION";

/** The heading of a session summary block. */
export const SESSION_HEADING = "## Session Summary";

/**
 * A session with fewer messages than this has nothing worth summarizing.
 *
 * Upstream used the same threshold: a scripted one-liner (`pi -p "say hi"`)
 * must not leave a block in the daily log.
 */
export const MIN_SUMMARY_MESSAGES = 4;

export interface ExitSummaryInput {
  /** The messages of the session, in the provider's request shape. */
  messages: Message[];
  /** The session id. */
  sessionId: string;
  /** The clock. */
  now?: Date;
  /** How long the provider may block, in milliseconds. */
  timeoutMs?: number;
}

/** A section that says nothing. */
const isEmptySection = (body: string): boolean => {
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return true;
  }
  return lines.every((line) => /^[-*]?\s*none\.?$/i.test(line));
};

/**
 * True when a compiled summary carries nothing worth storing.
 *
 * The curated gate: an all-"None." block is noise that would be re-injected
 * at every session start and indexed forever.
 */
export function isTrivialSummary(summary: string): boolean {
  const sections = splitSummarySections(summary);
  if (sections.size === 0) {
    return true;
  }
  for (const body of sections.values()) {
    if (!isEmptySection(body)) {
      return false;
    }
  }
  return true;
}

/** Render the session summary block (without the stamp). */
export function formatExitSummary(summary: string): string {
  const sections = splitSummarySections(summary);
  const lines: string[] = [SESSION_HEADING];
  for (const [name, body] of sections) {
    if (isEmptySection(body)) {
      continue;
    }
    lines.push(`**${name}:**`);
    lines.push(body);
  }
  return lines.join("\n");
}

/**
 * Write a session summary into today's daily log.
 *
 * Returns null when there was nothing worth writing: no provider, a summary
 * that says nothing, or a summary that took longer than the budget — at quit
 * time a late summary is not worth the delay.
 */
export async function writeExitSummary(
  store: MemoryStore,
  provider: SummaryProvider,
  input: ExitSummaryInput,
): Promise<WriteResult | null> {
  if (!provider.available) {
    return null;
  }
  if (input.messages.length < MIN_SUMMARY_MESSAGES) {
    return null;
  }

  const started = Date.now();
  let summary: string;
  try {
    const response = provider.compile({ messages: input.messages });
    summary = response.summary;
  } catch {
    return null;
  }

  const elapsed = Date.now() - started;
  const budget = input.timeoutMs ?? 10_000;
  if (elapsed > budget) {
    return null;
  }

  if (isTrivialSummary(summary)) {
    return null;
  }

  const now = input.now ?? new Date();
  return store.appendDaily(formatExitSummary(summary), {
    now,
    sessionId: input.sessionId,
    label: SESSION_LABEL,
  });
}

/** Whether a shutdown reason should produce a summary. */
export function shouldSummarize(
  reason: string,
  onTransitions: boolean,
): boolean {
  if (reason === "quit") {
    return true;
  }
  return onTransitions;
}

/** The day a session summary belongs to. */
export const summaryDate = (now: Date = new Date()): string => todayStr(now);
