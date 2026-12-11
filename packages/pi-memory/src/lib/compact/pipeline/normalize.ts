import type { NormalizedBlock } from "./types";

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

interface RawContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  input?: unknown;
  thinking?: string;
  redacted?: boolean;
  mimeType?: string;
}

interface RawMessage {
  role?: string;
  content?: string | RawContentBlock[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
}

function normalizeRole(raw: string): string {
  if (raw === "toolResult") {
    return "tool_result";
  }
  if (raw === "bashExecution") {
    return "bash_execution";
  }
  return raw;
}

function extractTextBlocks(
  content: string | RawContentBlock[] | undefined,
): RawContentBlock[] {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (Array.isArray(content)) {
    return content;
  }
  return [];
}

function normalizeOne(msg: RawMessage, index: number): NormalizedBlock[] {
  const role = normalizeRole(msg.role ?? "");
  const blocks = extractTextBlocks(msg.content);

  switch (role) {
    case "user":
      return blocks
        .filter(
          (b): b is { type: string; text: string } =>
            (b.type === "text" && !!b.text) || b.type === "image",
        )
        .map((b) => ({
          kind: "user" as const,
          text:
            b.type === "image"
              ? `[image: ${(b as RawContentBlock).mimeType || "image/png"}]`
              : sanitize(b.text),
          sourceIndex: index,
        }));

    case "assistant": {
      const result: NormalizedBlock[] = [];
      for (const b of blocks) {
        if (b.type === "text" && b.text) {
          result.push({
            kind: "assistant",
            text: sanitize(b.text),
            sourceIndex: index,
          });
        } else if (b.type === "toolCall" && b.name) {
          result.push({
            kind: "toolCall",
            name: b.name,
            args: b.arguments ?? b.input ?? null,
            sourceIndex: index,
          });
        }
      }
      return result;
    }

    case "bash_execution": {
      const command = sanitize(msg.command ?? "");
      const output = sanitize(msg.output ?? "");
      return [
        {
          kind: "bash" as const,
          command,
          output,
          exitCode: msg.exitCode,
          sourceIndex: index,
        },
      ];
    }

    case "tool_result": {
      const name = msg.toolName ?? "<unknown>";
      const text = blocks
        .filter(
          (b): b is { type: "text"; text: string } =>
            b.type === "text" && !!b.text,
        )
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

export function normalize(messages: unknown[]): NormalizedBlock[] {
  return (messages as RawMessage[]).flatMap((msg, i) => normalizeOne(msg, i));
}
