import { describe, expect, it } from "vitest";
import {
  normalizeParsed,
  sanitize,
} from "../../src/lib/compact/pipeline/normalize";
import type { ParsedMessage } from "../../src/lib/compact/pipeline/parse";
import {
  msgAssistant,
  msgAssistantText,
  msgBashExecution,
  msgSystem,
  msgToolResult,
  msgUser,
} from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/normalize.rs` tests. */
describe("pipeline/normalize.rs", () => {
  describe("sanitize", () => {
    it.each([
      ["cr_stripped", "line1\rline2", "line1\nline2"],
      ["crlf", "line1\r\nline2", "line1\nline2"],
      ["ansi_codes", "\u001b[32mgreen\u001b[0m", "green"],
      ["control_chars", "text\u0000\u0001end", "textend"],
      ["tab_preserved", "col1\tcol2", "col1\tcol2"],
      ["plain_text_unchanged", "hello world", "hello world"],
    ])("sanitize_cleans_text: %s", (_name, input, expected) => {
      expect(sanitize(input)).toBe(expected);
    });
  });

  it("normalize_user_yields_user_block", () => {
    const blocks = normalizeParsed([msgUser("hello")]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      kind: "user",
      text: "hello",
      sourceIndex: 0,
    });
  });

  it("normalize_user_source_index_matches_position", () => {
    const blocks = normalizeParsed([msgUser("first"), msgUser("second")]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.sourceIndex).toBe(0);
    expect(blocks[1]?.sourceIndex).toBe(1);
  });

  it("normalize_assistant_text_yields_assistant_block", () => {
    const blocks = normalizeParsed([msgAssistantText("ok")]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      kind: "assistant",
      text: "ok",
      sourceIndex: 0,
    });
  });

  it("normalize_assistant_tool_call_yields_tool_call_block", () => {
    const blocks = normalizeParsed([
      msgAssistant([
        {
          type: "toolCall",
          id: "t1",
          name: "Read",
          input: { file_path: "src/main.rs" },
        },
      ]),
    ]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      kind: "toolCall",
      name: "Read",
      args: { file_path: "src/main.rs" },
      sourceIndex: 0,
    });
  });

  it("normalize_assistant_mixed_text_and_tool_call", () => {
    const blocks = normalizeParsed([
      msgAssistant([
        { type: "text", text: "found it" },
        { type: "toolCall", id: "t1", name: "Edit", input: {} },
      ]),
    ]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind).toBe("assistant");
    expect(blocks[1]?.kind).toBe("toolCall");
  });

  it("normalize_assistant_thinking_dropped", () => {
    const blocks = normalizeParsed([
      msgAssistant([{ type: "thinking", thinking: "hmm", redacted: false }]),
    ]);
    expect(blocks).toHaveLength(0);
  });

  it("normalize_tool_result_yields_tool_result_block", () => {
    const blocks = normalizeParsed([msgToolResult("Read", "output")]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      kind: "toolResult",
      name: "Read",
      text: "output",
      sourceIndex: 0,
    });
  });

  it("normalize_tool_result_empty_text_dropped", () => {
    expect(normalizeParsed([msgToolResult("Read", "")])).toHaveLength(0);
  });

  it("normalize_tool_result_missing_name_uses_sentinel", () => {
    const blocks = normalizeParsed([msgToolResult(undefined, "some output")]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: "toolResult", name: "<unknown>" });
  });

  it("normalize_bash_execution_yields_bash_block", () => {
    const blocks = normalizeParsed([msgBashExecution("ls -la", "total 0", 0)]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      kind: "bash",
      command: "ls -la",
      output: "total 0",
      exitCode: 0,
      sourceIndex: 0,
    });
  });

  it("normalize_bash_execution_nonzero_exit", () => {
    const blocks = normalizeParsed([msgBashExecution("false", "", 1)]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: "bash", exitCode: 1 });
  });

  it("normalize_bash_execution_missing_output", () => {
    const blocks = normalizeParsed([
      msgBashExecution("ls", undefined, undefined),
    ]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      kind: "bash",
      command: "ls",
      output: "",
      exitCode: undefined,
      sourceIndex: 0,
    });
  });

  it.each([
    ["system", msgSystem()],
    [
      "unknown_role",
      {
        role: "custom",
        content: [{ type: "text", text: "nope" }],
        isError: false,
      } satisfies ParsedMessage,
    ],
  ])("normalize_skips_non_standard_roles: %s", (_name, msg) => {
    expect(normalizeParsed([msg])).toHaveLength(0);
  });

  it("normalize_preserves_order_and_indices_in_mixed_stream", () => {
    const msgs: ParsedMessage[] = [
      msgUser("q"),
      msgAssistantText("a"),
      msgToolResult("Read", "done"),
      msgUser("thanks"),
    ];
    const blocks = normalizeParsed(msgs);
    expect(blocks).toHaveLength(4);
    expect(blocks.map((b) => b.kind)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
    ]);
    expect(blocks.map((b) => b.sourceIndex)).toEqual([0, 1, 2, 3]);
  });

  it("normalize_sanitizes_text_through_pipeline", () => {
    const blocks = normalizeParsed([
      msgUser("line1\r\n\u001b[32mline2\u001b[0m"),
    ]);
    expect(blocks[0]).toMatchObject({ kind: "user", text: "line1\nline2" });
  });
});
