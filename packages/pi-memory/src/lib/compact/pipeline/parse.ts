/**
 * Port of `crates/mm-cli/src/pi/parse.rs` — which raw messages survive
 * parsing, and what their content blocks look like.
 *
 * The Rust pipeline parses first and normalizes second. Messages that fail
 * validation are dropped *before* the source index is assigned, so the
 * `(#N)` annotations in the brief count surviving messages, not raw input
 * positions. Keeping the two steps apart is what makes that index base
 * reproducible.
 */

export interface ParsedMessage {
  role: string;
  content: ParsedContentBlock[];
  toolCallId?: string;
  toolName?: string;
  isError: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
}

export type ParsedContentBlock =
  | { type: "text"; text: string }
  | { type: "toolCall"; id: string; name: string; input: unknown }
  | { type: "thinking"; thinking: string; redacted: boolean };

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Required string field: missing or empty drops the block/message. */
export const requiredStr = (
  value: unknown,
  key: string,
): string | undefined => {
  const record = asRecord(value);
  const raw = record?.[key];
  if (typeof raw !== "string" || raw === "") {
    return undefined;
  }
  return raw;
};

/** Optional string field: missing yields undefined, empty is preserved. */
export const optionalStr = (
  value: unknown,
  key: string,
): string | undefined => {
  const record = asRecord(value);
  const raw = record?.[key];
  return typeof raw === "string" ? raw : undefined;
};

/** Normalize pi-format camelCase role names to format-agnostic snake_case. */
export const normalizeRole = (raw: string): string => {
  if (raw === "toolResult") {
    return "tool_result";
  }
  if (raw === "bashExecution") {
    return "bash_execution";
  }
  return raw;
};

/** Parse one content block; `undefined` when the block is unusable. */
export const parseContentBlock = (
  block: unknown,
): ParsedContentBlock | undefined => {
  const type = asRecord(block)?.type;
  if (typeof type !== "string") {
    return undefined;
  }

  switch (type) {
    case "text": {
      const text = requiredStr(block, "text");
      return text === undefined ? undefined : { type: "text", text };
    }
    case "toolCall": {
      const id = requiredStr(block, "id");
      const name = requiredStr(block, "name");
      if (id === undefined || name === undefined) {
        return undefined;
      }
      const args = asRecord(block)?.arguments;
      return { type: "toolCall", id, name, input: args ?? null };
    }
    case "thinking": {
      const thinking = requiredStr(block, "thinking");
      if (thinking === undefined) {
        return undefined;
      }
      const redacted = asRecord(block)?.redacted;
      return {
        type: "thinking",
        thinking,
        redacted: typeof redacted === "boolean" ? redacted : false,
      };
    }
    case "image": {
      const mimeType = optionalStr(block, "mimeType");
      return {
        type: "text",
        text: `[image: ${mimeType && mimeType !== "" ? mimeType : "image/png"}]`,
      };
    }
    default:
      return undefined;
  }
};

/** Parse the `content` field: string, array, or nothing. */
export const parseContent = (content: unknown): ParsedContentBlock[] => {
  if (typeof content === "string") {
    return content === "" ? [] : [{ type: "text", text: content }];
  }
  if (Array.isArray(content)) {
    const blocks: ParsedContentBlock[] = [];
    for (const part of content) {
      const parsed = parseContentBlock(part);
      if (parsed) {
        blocks.push(parsed);
      }
    }
    return blocks;
  }
  return [];
};

/** Parse one raw message; `undefined` when the message is unusable. */
export const parseMessage = (msg: unknown): ParsedMessage | undefined => {
  const rawRole = requiredStr(msg, "role");
  if (rawRole === undefined) {
    return undefined;
  }
  const role = normalizeRole(rawRole);
  const record = asRecord(msg);
  const content = parseContent(record?.content);

  // bash_execution uses command/output fields, content is not required
  if (content.length === 0 && role !== "bash_execution") {
    return undefined;
  }

  const isError = record?.isError;
  const exitCode = record?.exitCode;

  return {
    role,
    content,
    toolCallId: optionalStr(msg, "toolCallId"),
    toolName: optionalStr(msg, "toolName"),
    isError: typeof isError === "boolean" ? isError : false,
    command: optionalStr(msg, "command"),
    output: optionalStr(msg, "output"),
    exitCode:
      typeof exitCode === "number" && Number.isInteger(exitCode)
        ? exitCode
        : undefined,
  };
};

/** Parse the `messages` array of a request — Rust's `parse_messages`. */
export const parseMessages = (values: unknown[]): ParsedMessage[] => {
  const messages: ParsedMessage[] = [];
  for (const value of values) {
    const parsed = parseMessage(value);
    if (parsed) {
      messages.push(parsed);
    }
  }
  return messages;
};

/**
 * Parse a JSONL record stream — Rust's `parse`. Only records of type
 * `message` contribute; the wrapper is skipped entirely by the pi request
 * path, so this exists for parity with the Rust module.
 */
export const parseRecords = (records: unknown[]): ParsedMessage[] => {
  const messages: ParsedMessage[] = [];
  for (const record of records) {
    const type = asRecord(record)?.type;
    if (type !== "message") {
      continue;
    }
    const parsed = parseMessage(asRecord(record)?.message);
    if (parsed) {
      messages.push(parsed);
    }
  }
  return messages;
};
