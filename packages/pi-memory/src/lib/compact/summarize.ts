import type { Message } from "@earendil-works/pi-ai";
import { MmBinaryNotFoundError } from "./binary";
import { SECTION_SEPARATOR, type SummaryResponse } from "./summary-contract";
import {
  createSummaryProvider,
  type SummaryProvider,
} from "./summary-provider";

// ── CompileInput ──

export interface CompileInput {
  messages: Message[];
  previousSummary?: string;
}

// ── Word wrapping ──

const TUI_SAFE_LINE_CHARS = 120;

const wrapLine = (line: string, maxChars: number): string[] => {
  if (line.length <= maxChars) {
    return [line];
  }

  const indent = /^\s*(?:[-*]\s+|\d+\.\s+)?/.exec(line)?.[0] ?? "";
  const continuationIndent = indent
    ? " ".repeat(Math.min(indent.length, 8))
    : "";
  const wrapped: string[] = [];
  let remaining = line;
  let prefix = "";

  while (prefix.length + remaining.length > maxChars) {
    const available = Math.max(20, maxChars - prefix.length);
    let splitAt = remaining.lastIndexOf(" ", available);
    if (splitAt < Math.floor(available * 0.5)) {
      splitAt = available;
    }

    wrapped.push(prefix + remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
    prefix = continuationIndent;
  }

  if (remaining) {
    wrapped.push(prefix + remaining);
  }
  return wrapped;
};

const wrapLongLines = (text: string, maxChars = TUI_SAFE_LINE_CHARS): string =>
  text
    .split("\n")
    .flatMap((line) => wrapLine(line, maxChars))
    .join("\n");

// ── RECALL_NOTE ──

/** Appended once to the final summary so it doesn't compound across compactions.
 *  Must match the string stripped in merge.rs. */
export const RECALL_NOTE =
  "Use `mm_recall` to search for prior work, decisions, and context from before this summary. Do not redo work already completed.";

/** Strip RECALL_NOTE from a previous summary so it doesn't compound. */
const stripRecallNote = (text: string): string => {
  const idx = text.lastIndexOf(RECALL_NOTE);
  if (idx < 0) {
    return text;
  }
  return text
    .slice(0, idx)
    .replace(/\s*(?:\n\n---\n\n)?\s*$/, "") // NOSONAR — bounded input, trailing whitespace only
    .trimEnd();
};

// ── Compile ──

/**
 * Compile a compaction summary through the summary provider seam.
 *
 * All heavy computation (normalize, filter noise, section extraction, brief
 * compilation, merge with previous summary) is handled by the provider. The
 * shim only wraps the call and appends the RECALL_NOTE.
 *
 * @throws {MmBinaryNotFoundError} when no provider is available.
 */
export const compile = (input: CompileInput): string =>
  formatSummary(compileWithProvider(createSummaryProvider(), input));

/**
 * Compile through an explicit provider. Used by the contract tests and by
 * callers that want to choose (or stub) the provider.
 */
export const compileWithProvider = (
  provider: SummaryProvider,
  input: CompileInput,
): SummaryResponse => {
  return provider.compile({
    messages: input.messages,
    previousSummary: input.previousSummary
      ? stripRecallNote(input.previousSummary)
      : undefined,
  });
};

/** Format a provider response into the final summary text. */
export const formatSummary = (response: SummaryResponse): string => {
  const merged = response.summary;
  if (!merged) {
    return "";
  }
  return wrapLongLines(merged + SECTION_SEPARATOR + RECALL_NOTE);
};

export { MmBinaryNotFoundError };
