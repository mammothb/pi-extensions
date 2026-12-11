import { describe, expect, it } from "vitest";
import { runPipeline } from "../../src/lib/compact/pipeline";
import type { SummaryResponse } from "../../src/lib/compact/summary-contract";

/**
 * Port of `crates/mm-cli/src/commands/pi.rs` (the `mm pi` entry point) and
 * `crates/mm-cli/src/pi/request.rs` (request/response shape).
 */
describe("commands/pi.rs", () => {
  it("process_empty_messages", () => {
    const response = runPipeline({ messages: [] });
    expect(response.stats).toEqual({
      messagesIn: 0,
      blocksOut: 0,
      toolCalls: 0,
      toolResults: 0,
      tokenCount: 0,
    });
    expect(response.summary).toBe("");
  });

  it("process_user_messages_only", () => {
    const response = runPipeline({
      messages: [
        { role: "user", content: "hello" },
        { role: "user", content: "world" },
      ],
    });
    expect(response.stats.messagesIn).toBe(2);
    expect(response.stats.blocksOut).toBe(2);
    expect(response.stats.toolCalls).toBe(0);
    expect(response.stats.toolResults).toBe(0);
    expect(response.stats.tokenCount).toBe(2); // "hello" + "world"
  });

  it("process_full_conversation_flow", () => {
    const response = runPipeline({
      messages: [
        { role: "user", content: "fix the bug" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "looking at the code" },
            {
              type: "toolCall",
              id: "t1",
              name: "Read",
              arguments: { file_path: "src/main.rs" },
            },
            {
              type: "toolCall",
              id: "t2",
              name: "Grep",
              arguments: { pattern: "TODO" },
            },
          ],
        },
        {
          role: "toolResult",
          content: "fn main() {}",
          toolCallId: "t1",
          toolName: "Read",
          isError: false,
        },
        {
          role: "toolResult",
          content: "src/main.rs:10: TODO fix",
          toolCallId: "t2",
          toolName: "Grep",
          isError: false,
        },
        { role: "assistant", content: [{ type: "text", text: "found it" }] },
      ],
    });
    expect(response.summary).toContain("[user]");
    expect(response.summary).toContain("[assistant]");
    expect(response.summary).toContain("* Read");
    expect(response.summary).toContain("* Grep");
    expect(response.stats.messagesIn).toBe(5);
    // 1 user + 1 assistant text + 2 tool calls + 2 tool results + 1 assistant text = 7
    expect(response.stats.blocksOut).toBe(7);
    expect(response.stats.toolCalls).toBe(2);
    expect(response.stats.toolResults).toBe(2);
    expect(response.stats.tokenCount).toBeGreaterThan(0);
  });

  it("process_skips_malformed_messages", () => {
    const response = runPipeline({
      messages: [
        { role: "user", content: "good" },
        { role: "", content: "bad role" },
        {
          role: "assistant",
          content: [{ type: "text", text: "also good" }],
        },
        { content: "no role field" },
      ],
    });
    expect(response.stats.messagesIn).toBe(4);
    expect(response.stats.blocksOut).toBe(2);
    expect(response.stats.toolCalls).toBe(0);
    expect(response.stats.toolResults).toBe(0);
    expect(response.stats.tokenCount).toBe(3); // "good" + "also" + "good"
  });

  it("process_with_empty_previous_summary", () => {
    const response = runPipeline({
      messages: [{ role: "user", content: "hello" }],
      previousSummary: "",
    });
    // Empty previousSummary should be treated as absent
    expect(response.stats.messagesIn).toBe(1);
    expect(response.summary).toContain("hello");
  });

  it("process_merge_with_previous_summary", () => {
    const previous =
      "[Session Goal]\n- old login fix\n\n---\n\n[user]\nprevious work (#0)";
    const response = runPipeline({
      messages: [
        { role: "user", content: "refactor auth" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "working on auth" },
            {
              type: "toolCall",
              id: "t1",
              name: "Read",
              arguments: { file_path: "auth.ts" },
            },
          ],
        },
      ],
      previousSummary: previous,
    });
    expect(response.summary).toContain("old login fix");
    expect(response.summary).toContain("refactor auth");
    expect(response.summary).toContain("previous work");
  });

  it("process_tool_result_with_error", () => {
    const response = runPipeline({
      messages: [
        { role: "user", content: "run tests" },
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Bash",
              arguments: { command: "cargo test" },
            },
          ],
        },
        {
          role: "toolResult",
          content: "2 failed",
          toolCallId: "t1",
          toolName: "Bash",
          isError: true,
        },
      ],
    });
    expect(response.stats.messagesIn).toBe(3);
    expect(response.stats.blocksOut).toBe(3);
    expect(response.stats.toolCalls).toBe(1);
    expect(response.stats.toolResults).toBe(1);
    expect(response.stats.tokenCount).toBeGreaterThan(0);
  });
});

describe("pi/request.rs", () => {
  it("deserialize_full_request", () => {
    const response = runPipeline({
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: [{ type: "text", text: "hi" }] },
      ],
      previousSummary: "[Session Goal]\n- fix bug",
    });
    expect(response.stats.messagesIn).toBe(2);
    expect(response.summary).toContain("fix bug");
  });

  it("deserialize_minimal_request", () => {
    const response = runPipeline({
      messages: [{ role: "user", content: "hello" }],
    });
    expect(response.stats.messagesIn).toBe(1);
    expect(response.summary).toContain("hello");
  });

  it("deserialize_null_optional_fields", () => {
    const response = runPipeline({
      messages: [],
      previousSummary: undefined,
    });
    expect(response.stats.messagesIn).toBe(0);
    expect(response.summary).toBe("");
  });

  it("serialize_response", () => {
    const response: SummaryResponse = runPipeline({
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Read",
              arguments: { file_path: "src/main.rs" },
            },
          ],
        },
      ],
    });
    expect(Object.keys(response).sort()).toEqual(["stats", "summary"]);
    expect(Object.keys(response.stats).sort()).toEqual([
      "blocksOut",
      "messagesIn",
      "tokenCount",
      "toolCalls",
      "toolResults",
    ]);
    expect(response.stats.messagesIn).toBe(2);
    expect(response.stats.blocksOut).toBe(2);
    expect(response.stats.toolCalls).toBe(1);
    expect(response.stats.toolResults).toBe(0);
    expect(response.stats.tokenCount).toBeGreaterThan(0);
  });

  it("serialize_response_empty_summary", () => {
    const response = runPipeline({ messages: [] });
    expect(JSON.stringify(response)).toContain('"summary":""');
  });

  it("from_blocks_counts_correctly", () => {
    const response = runPipeline({
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Read",
              arguments: { file_path: "src/main.rs" },
            },
          ],
        },
        {
          role: "toolResult",
          content: "output",
          toolCallId: "t1",
          toolName: "Read",
          isError: false,
        },
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t2",
              name: "Edit",
              arguments: { file_path: "src/main.rs" },
            },
          ],
        },
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t3",
              name: "Bash",
              arguments: { command: "ls" },
            },
          ],
        },
        {
          role: "toolResult",
          content: "output",
          toolCallId: "t2",
          toolName: "Edit",
          isError: false,
        },
      ],
    });
    expect(response.stats.messagesIn).toBe(7);
    expect(response.stats.blocksOut).toBe(7);
    expect(response.stats.toolCalls).toBe(3);
    expect(response.stats.toolResults).toBe(2);
    expect(response.stats.tokenCount).toBeGreaterThan(0);
  });

  it("from_blocks_empty", () => {
    const response = runPipeline({ messages: [] });
    expect(response.stats.messagesIn).toBe(0);
    expect(response.stats.blocksOut).toBe(0);
    expect(response.stats.toolCalls).toBe(0);
    expect(response.stats.toolResults).toBe(0);
    expect(response.stats.tokenCount).toBe(0);
  });

  it("from_blocks_only_users", () => {
    const response = runPipeline({
      messages: [
        { role: "user", content: "hello" },
        { role: "user", content: "hello" },
        { role: "user", content: "hello" },
      ],
    });
    expect(response.stats.messagesIn).toBe(3);
    expect(response.stats.blocksOut).toBe(3);
    expect(response.stats.toolCalls).toBe(0);
    expect(response.stats.toolResults).toBe(0);
    expect(response.stats.tokenCount).toBe(3); // "hello" × 3
  });
});
