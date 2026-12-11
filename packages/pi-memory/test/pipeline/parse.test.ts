import { describe, expect, it } from "vitest";
import {
  parseContentBlock,
  parseMessages,
  parseRecords,
} from "../../src/lib/compact/pipeline/parse";

/** Port of `crates/mm-cli/src/pi/parse.rs` tests. */
describe("pi/parse.rs", () => {
  /** Build a raw JSONL record: `{type:"message", message: …}`. */
  const record = (message: unknown) => ({ type: "message", message });

  describe("top-level filtering", () => {
    it("parse_filters_non_message_type_entries", () => {
      const msgs = parseRecords([
        { type: "compaction", data: {} },
        record({ role: "user", content: "hello" }),
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("user");
    });

    it("parse_skips_entry_with_missing_message_field", () => {
      expect(parseRecords([{ type: "message" }])).toHaveLength(0);
    });
  });

  describe("malformed or empty input", () => {
    it.each([
      ["empty_role", { role: "", content: "data" }],
      ["missing_role", { content: "data" }],
      ["empty_string_content", { role: "user", content: "" }],
      ["null_content", { role: "user", content: null }],
      [
        "text_block_empty_text",
        { role: "assistant", content: [{ type: "text", text: "" }] },
      ],
      [
        "tool_call_missing_id",
        {
          role: "assistant",
          content: [{ type: "toolCall", name: "Read", arguments: {} }],
        },
      ],
      [
        "tool_call_empty_name",
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "", arguments: {} }],
        },
      ],
      [
        "thinking_empty",
        {
          role: "assistant",
          content: [{ type: "thinking", thinking: "", redacted: false }],
        },
      ],
    ])("parse_drops_malformed_input: %s", (_name, msg) => {
      expect(parseRecords([record(msg)])).toHaveLength(0);
    });
  });

  describe("valid roles", () => {
    it.each([
      ["user", { role: "user", content: "hi" }],
      [
        "assistant",
        { role: "assistant", content: [{ type: "text", text: "ok" }] },
      ],
    ])("parse_keeps_valid_role_message: %s", (_name, msg) => {
      const msgs = parseRecords([record(msg)]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe((msg as { role: string }).role);
    });
  });

  describe("bashExecution normalization", () => {
    it("parse_normalizes_bash_execution_role", () => {
      const msgs = parseRecords([
        record({
          role: "bashExecution",
          content: "ls -la",
          command: "ls -la",
          output: "total 0",
          exitCode: 0,
        }),
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("bash_execution");
      expect(msgs[0]?.command).toBe("ls -la");
      expect(msgs[0]?.output).toBe("total 0");
      expect(msgs[0]?.exitCode).toBe(0);
    });

    it("parse_bash_execution_without_optional_fields", () => {
      const msgs = parseRecords([
        record({ role: "bashExecution", content: "ls" }),
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("bash_execution");
      expect(msgs[0]?.command).toBeUndefined();
      expect(msgs[0]?.output).toBeUndefined();
      expect(msgs[0]?.exitCode).toBeUndefined();
    });

    it("parse_bash_execution_nonzero_exit", () => {
      const msgs = parseRecords([
        record({
          role: "bashExecution",
          command: "false",
          output: "",
          exitCode: 1,
        }),
      ]);
      expect(msgs[0]?.exitCode).toBe(1);
    });
  });

  describe("tool result normalization", () => {
    it("parse_normalizes_tool_result_role", () => {
      const msgs = parseRecords([
        record({
          role: "toolResult",
          content: "some output",
          toolCallId: "t1",
          toolName: "Read",
          isError: false,
        }),
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("tool_result");
      expect(msgs[0]?.toolCallId).toBe("t1");
      expect(msgs[0]?.toolName).toBe("Read");
      expect(msgs[0]?.isError).toBe(false);
    });

    it("parse_tool_result_without_optional_fields", () => {
      const msgs = parseRecords([
        record({ role: "toolResult", content: "output here" }),
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.toolCallId).toBeUndefined();
      expect(msgs[0]?.toolName).toBeUndefined();
    });

    it("parse_tool_result_is_error_flag", () => {
      const msgs = parseRecords([
        record({
          role: "toolResult",
          content: "exit code 1",
          isError: true,
        }),
      ]);
      expect(msgs[0]?.isError).toBe(true);
    });
  });

  describe("content blocks", () => {
    it.each([
      [
        "string_content",
        { role: "user", content: "hello world" },
        "hello world",
      ],
      [
        "text_block",
        {
          role: "assistant",
          content: [{ type: "text", text: "looking at this" }],
        },
        "looking at this",
      ],
    ])("parse_yields_text_block: %s", (_name, msg, expectedText) => {
      const msgs = parseRecords([record(msg)]);
      expect(msgs[0]?.content).toHaveLength(1);
      expect(msgs[0]?.content[0]).toEqual({ type: "text", text: expectedText });
    });

    it("parse_yields_tool_call_block", () => {
      const msgs = parseRecords([
        record({
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "tc1",
              name: "Read",
              arguments: { file_path: "src/main.rs" },
            },
          ],
        }),
      ]);
      expect(msgs[0]?.content[0]).toEqual({
        type: "toolCall",
        id: "tc1",
        name: "Read",
        input: { file_path: "src/main.rs" },
      });
    });

    it("parse_tool_call_missing_arguments_defaults_to_null", () => {
      const msgs = parseRecords([
        record({
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "Read" }],
        }),
      ]);
      const block = msgs[0]?.content[0];
      expect(block?.type).toBe("toolCall");
      expect(block?.type === "toolCall" ? block.input : undefined).toBeNull();
    });

    it("parse_yields_thinking_block", () => {
      const msgs = parseRecords([
        record({
          role: "assistant",
          content: [{ type: "thinking", thinking: "hmm...", redacted: false }],
        }),
      ]);
      expect(msgs[0]?.content[0]).toEqual({
        type: "thinking",
        thinking: "hmm...",
        redacted: false,
      });
    });

    it("parse_thinking_redacted_defaults_to_false", () => {
      const msgs = parseRecords([
        record({
          role: "assistant",
          content: [{ type: "thinking", thinking: "secret" }],
        }),
      ]);
      const block = msgs[0]?.content[0];
      expect(block?.type === "thinking" ? block.redacted : undefined).toBe(
        false,
      );
    });

    it.each([
      [
        "with_type",
        { role: "user", content: [{ type: "image", mimeType: "image/jpeg" }] },
        "[image: image/jpeg]",
      ],
      [
        "without_type",
        { role: "user", content: [{ type: "image" }] },
        "[image: image/png]",
      ],
    ])("parse_image_becomes_text_placeholder: %s", (_name, msg, expectedText) => {
      const msgs = parseRecords([record(msg)]);
      expect(msgs[0]?.content[0]).toEqual({
        type: "text",
        text: expectedText,
      });
    });

    it("parse_unknown_block_type_skipped", () => {
      const msgs = parseRecords([
        record({
          role: "user",
          content: [
            { type: "text", text: "actual text" },
            { type: "unknown_x", data: {} },
          ],
        }),
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.content).toHaveLength(1);
      expect(msgs[0]?.content[0]?.type).toBe("text");
    });

    it("parse_mixed_content_blocks_in_one_message", () => {
      const msgs = parseRecords([
        record({
          role: "assistant",
          content: [
            { type: "text", text: "found it" },
            {
              type: "toolCall",
              id: "t1",
              name: "Edit",
              arguments: { file_path: "x.rs" },
            },
          ],
        }),
      ]);
      expect(msgs[0]?.content).toHaveLength(2);
      expect(msgs[0]?.content[0]?.type).toBe("text");
      expect(msgs[0]?.content[1]?.type).toBe("toolCall");
    });

    it("parse_keeps_valid_messages_and_drops_invalid", () => {
      const msgs = parseRecords([
        record({ role: "user", content: "good" }),
        record({ role: "", content: "bad role" }),
        record({
          role: "assistant",
          content: [{ type: "text", text: "also good" }],
        }),
      ]);
      expect(msgs).toHaveLength(2);
      expect(msgs[0]?.role).toBe("user");
      expect(msgs[1]?.role).toBe("assistant");
    });
  });

  describe("parse_messages", () => {
    it("parse_messages_string_content", () => {
      const msgs = parseMessages([{ role: "user", content: "hello" }]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("user");
      expect(msgs[0]?.content[0]).toEqual({ type: "text", text: "hello" });
    });

    it("parse_messages_array_content", () => {
      const msgs = parseMessages([
        {
          role: "assistant",
          content: [
            { type: "text", text: "found it" },
            {
              type: "toolCall",
              id: "t1",
              name: "Read",
              arguments: { file_path: "src/main.rs" },
            },
          ],
        },
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("assistant");
      expect(msgs[0]?.content).toHaveLength(2);
      expect(msgs[0]?.content[0]?.type).toBe("text");
      expect(msgs[0]?.content[1]?.type).toBe("toolCall");
    });

    it("parse_messages_tool_result", () => {
      const msgs = parseMessages([
        {
          role: "toolResult",
          content: "file contents",
          toolCallId: "tc1",
          toolName: "Read",
          isError: false,
        },
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("tool_result");
      expect(msgs[0]?.isError).toBe(false);
    });

    it("parse_messages_tool_result_error", () => {
      const msgs = parseMessages([
        {
          role: "toolResult",
          content: "command failed",
          isError: true,
        },
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("tool_result");
      expect(msgs[0]?.isError).toBe(true);
    });

    it("parse_messages_drops_malformed", () => {
      const msgs = parseMessages([
        { role: "user", content: "good" },
        { role: "", content: "bad" },
        { content: "no role" },
        { role: "user", content: "" },
      ]);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.role).toBe("user");
    });

    it("parse_messages_empty_input", () => {
      expect(parseMessages([])).toHaveLength(0);
    });

    it("parse_messages_multiple_messages", () => {
      const msgs = parseMessages([
        { role: "user", content: "q1" },
        { role: "assistant", content: [{ type: "text", text: "a1" }] },
        { role: "toolResult", content: "result", toolName: "Read" },
        { role: "user", content: "q2" },
      ]);
      expect(msgs).toHaveLength(4);
      expect(msgs[0]?.role).toBe("user");
      expect(msgs[1]?.role).toBe("assistant");
      expect(msgs[2]?.role).toBe("tool_result");
      expect(msgs[3]?.role).toBe("user");
    });
  });

  describe("parse_content_block", () => {
    it("drops blocks without a type", () => {
      expect(parseContentBlock({ text: "hello" })).toBeUndefined();
    });

    it("keeps a text block", () => {
      expect(parseContentBlock({ type: "text", text: "hello" })).toEqual({
        type: "text",
        text: "hello",
      });
    });
  });
});
