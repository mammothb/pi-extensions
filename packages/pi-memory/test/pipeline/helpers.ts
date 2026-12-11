import type { ParsedMessage } from "../../src/lib/compact/pipeline/parse";
import type { NormalizedBlock } from "../../src/lib/compact/pipeline/types";

/**
 * Block builders mirroring the Rust test helpers
 * (`crates/mm-cli/src/pipeline/**` `mod tests`).
 */

export const userBlock = (text: string, sourceIndex = 0): NormalizedBlock => ({
  kind: "user",
  text,
  sourceIndex,
});

export const assistantBlock = (
  text: string,
  sourceIndex = 0,
): NormalizedBlock => ({
  kind: "assistant",
  text,
  sourceIndex,
});

export const toolCall = (
  name: string,
  args: unknown,
  sourceIndex = 0,
): NormalizedBlock => ({
  kind: "toolCall",
  name,
  args,
  sourceIndex,
});

export const toolResult = (
  name: string,
  text: string,
  sourceIndex = 0,
): NormalizedBlock => ({
  kind: "toolResult",
  name,
  text,
  sourceIndex,
});

export const bashBlock = (
  command: string,
  output = "",
  exitCode: number | undefined = 0,
  sourceIndex = 0,
): NormalizedBlock => ({
  kind: "bash",
  command,
  output,
  exitCode,
  sourceIndex,
});

/** Parsed-message builders — the Rust `Message` equivalents. */

export const msgUser = (text: string): ParsedMessage => ({
  role: "user",
  content: [{ type: "text", text }],
  isError: false,
});

export const msgAssistant = (
  content: ParsedMessage["content"],
): ParsedMessage => ({
  role: "assistant",
  content,
  isError: false,
});

export const msgAssistantText = (text: string): ParsedMessage =>
  msgAssistant([{ type: "text", text }]);

export const msgToolResult = (
  name: string | undefined,
  text: string,
): ParsedMessage => ({
  role: "tool_result",
  content: [{ type: "text", text }],
  toolName: name,
  isError: false,
});

export const msgBashExecution = (
  command: string,
  output: string | undefined,
  exitCode: number | undefined,
): ParsedMessage => ({
  role: "bash_execution",
  content: [{ type: "text", text: command }],
  command,
  output,
  exitCode,
  isError: false,
});

export const msgSystem = (): ParsedMessage => ({
  role: "system",
  content: [{ type: "text", text: "ignored" }],
  isError: false,
});
