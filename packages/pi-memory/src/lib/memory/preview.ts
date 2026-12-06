/** Default cap on a model-facing preview, in characters. */
export const PREVIEW_MAX_CHARS = 4000;

/** Default cap on a model-facing preview, in lines. */
export const PREVIEW_MAX_LINES = 120;

/**
 * Which end of the text to keep when the budget is exceeded.
 * - `start`: keep the head (default — the newest/most relevant part)
 * - `end`: keep the tail
 * - `middle`: keep the head and the tail, elide the middle
 */
export type PreviewMode = "start" | "end" | "middle";

export interface PreviewOptions {
  /** Character budget. Default {@link PREVIEW_MAX_CHARS}. */
  maxChars?: number;
  /** Line budget. Default {@link PREVIEW_MAX_LINES}. */
  maxLines?: number;
  /** Which end to keep. Default `start`. */
  mode?: PreviewMode;
}

const truncateChars = (
  text: string,
  maxChars: number,
  mode: PreviewMode,
): string => {
  if (text.length <= maxChars) {
    return text;
  }
  const removed = text.length - maxChars;
  const marker = `… [${removed} chars truncated]`;
  if (mode === "end") {
    return `${marker}\n${text.slice(text.length - maxChars)}`;
  }
  if (mode === "middle") {
    const head = Math.ceil(maxChars / 2);
    const tail = maxChars - head;
    return `${text.slice(0, head)}\n${marker}\n${text.slice(text.length - tail)}`;
  }
  return `${text.slice(0, maxChars)}\n${marker}`;
};

const truncateLines = (
  text: string,
  maxLines: number,
  mode: PreviewMode,
): string => {
  const lines = text.split("\n");
  if (lines.length <= maxLines) {
    return text;
  }
  const removed = lines.length - maxLines;
  const marker = `… [${removed} lines truncated]`;
  if (mode === "end") {
    return [marker, ...lines.slice(-maxLines)].join("\n");
  }
  if (mode === "middle") {
    const head = Math.ceil(maxLines / 2);
    const tail = maxLines - head;
    return [
      ...lines.slice(0, head),
      marker,
      ...lines.slice(lines.length - tail),
    ].join("\n");
  }
  return [...lines.slice(0, maxLines), marker].join("\n");
};

/**
 * Cap a text for model-facing output. The line budget is applied first, then
 * the character budget; both report what they dropped.
 */
export function preview(text: string, options: PreviewOptions = {}): string {
  const maxChars = options.maxChars ?? PREVIEW_MAX_CHARS;
  const maxLines = options.maxLines ?? PREVIEW_MAX_LINES;
  const mode = options.mode ?? "start";
  if (!text) {
    return text;
  }
  return truncateChars(truncateLines(text, maxLines, mode), maxChars, mode);
}
