import { type ParsedMessage, parseMessages } from "./parse.js";
import type { NormalizedBlock } from "./types.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: looking for ansi escape sequences
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: looking for ansi escape sequences
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g;

export function sanitize(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(ANSI_RE, "")
    .replace(CTRL_RE, "");
}

/**
 * Normalize parsed messages into the lowest-level IR.
 *
 * `sourceIndex` is the position within the **parsed** message list: messages
 * that failed validation were already dropped by `parseMessages`, matching
 * the Rust pipeline.
 */
export function normalize(messages: unknown[]): NormalizedBlock[] {
  return normalizeParsed(parseMessages(messages));
}

/**
 * Normalize already-parsed messages. The source index is the position within
 * this list — messages dropped by `parseMessages` are not counted.
 */
export function normalizeParsed(messages: ParsedMessage[]): NormalizedBlock[] {
  return messages.flatMap((msg, index) => normalizeOne(msg, index));
}

function normalizeOne(msg: ParsedMessage, index: number): NormalizedBlock[] {
  switch (msg.role) {
    case "user":
      return msg.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => ({
          kind: "user" as const,
          text: sanitize(b.text),
          sourceIndex: index,
        }));

    case "assistant": {
      const result: NormalizedBlock[] = [];
      for (const b of msg.content) {
        if (b.type === "text") {
          result.push({
            kind: "assistant" as const,
            text: sanitize(b.text),
            sourceIndex: index,
          });
        } else if (b.type === "toolCall") {
          result.push({
            kind: "toolCall" as const,
            name: b.name,
            args: b.input,
            sourceIndex: index,
          });
        }
        // thinking stays in the full .txt but is dropped by the brief
      }
      return result;
    }

    case "bash_execution":
      return [
        {
          kind: "bash" as const,
          command: sanitize(msg.command ?? ""),
          output: sanitize(msg.output ?? ""),
          exitCode: msg.exitCode,
          sourceIndex: index,
        },
      ];

    case "tool_result": {
      const name = msg.toolName ?? "<unknown>";
      const text = msg.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      if (!text) {
        return [];
      }
      return [
        {
          kind: "toolResult" as const,
          name,
          text: sanitize(text),
          sourceIndex: index,
        },
      ];
    }

    default:
      return [];
  }
}
