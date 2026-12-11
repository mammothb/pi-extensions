import { describe, expect, it } from "vitest";
import { filterNoise } from "../../src/lib/compact/pipeline/noise";
import {
  assistantBlock,
  bashBlock,
  toolCall,
  toolResult,
  userBlock,
} from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/noise.rs` tests. */
describe("pipeline/noise.rs", () => {
  describe("strip_xml_wrapper", () => {
    it("strip_xml_wrapper_preserves_surrounding_text", () => {
      const result = filterNoise([
        userBlock("before <system-reminder>noise</system-reminder> after"),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ kind: "user", text: "before  after" });
    });

    it("strip_xml_wrapper_multiline", () => {
      const result = filterNoise([
        userBlock(
          "start\n<system-reminder>\ncompaction soon\n</system-reminder>\nend",
        ),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ kind: "user", text: "start\n\nend" });
    });

    it("strip_xml_wrapper_only_block_dropped", () => {
      const result = filterNoise([
        userBlock("<system-reminder>compaction soon</system-reminder>"),
      ]);
      expect(result).toHaveLength(0);
    });

    it("strip_xml_multiple_wrappers_in_one_block", () => {
      const result = filterNoise([
        userBlock(
          "text <system-reminder>a</system-reminder> middle <ide_opened_file>b</ide_opened_file> end",
        ),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        kind: "user",
        text: "text  middle  end",
      });
    });

    it("strip_xml_all_four_wrapper_types", () => {
      const result = filterNoise([
        userBlock(
          "<system-reminder>a</system-reminder><ide_opened_file>b</ide_opened_file><command-message>c</command-message><context-window-usage>d</context-window-usage>",
        ),
      ]);
      expect(result).toHaveLength(0);
    });

    it("strip_xml_unknown_wrapper_passthrough", () => {
      const result = filterNoise([
        userBlock("<unknown-tag>keep me</unknown-tag>"),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        kind: "user",
        text: "<unknown-tag>keep me</unknown-tag>",
      });
    });

    it("strip_xml_in_assistant_text", () => {
      const result = filterNoise([
        assistantBlock(
          "code review <system-reminder>noise</system-reminder> done",
        ),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        kind: "assistant",
        text: "code review  done",
      });
    });

    it("strip_xml_with_attributes", () => {
      const result = filterNoise([
        userBlock(
          '<system-reminder type="compact" priority="high">noise</system-reminder>',
        ),
      ]);
      expect(result).toHaveLength(0);
    });
  });

  describe("noise tools", () => {
    it("filter_tool_call_by_noise_name", () => {
      const result = filterNoise([
        toolCall("TodoWrite", {}),
        toolCall("Read", {}),
        toolCall("TodoRead", {}),
        toolCall("Edit", {}),
      ]);
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ kind: "toolCall", name: "Read" });
      expect(result[1]).toMatchObject({ kind: "toolCall", name: "Edit" });
    });

    it("filter_tool_result_by_noise_name", () => {
      const result = filterNoise([
        toolResult("TodoWrite", "task list"),
        toolResult("Read", "file contents"),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ kind: "toolResult", name: "Read" });
    });

    it.each([
      "TodoWrite",
      "TodoRead",
      "ToolSearch",
      "WebSearch",
      "AskUserQuestion",
      "ExitSpecMode",
      "GenerateDroid",
    ])("filter_all_noise_tools_by_name: %s", (name) => {
      expect(filterNoise([toolCall(name, {})])).toHaveLength(0);
    });

    it("noise_tool_name_case_sensitive", () => {
      expect(filterNoise([toolCall("todowrite", {})])).toHaveLength(1);
    });

    it.each([
      "Read",
      "Edit",
      "Write",
      "Bash",
      "Grep",
      "Glob",
      "Agent",
      "Skill",
    ])("non_noise_tools_kept: %s", (name) => {
      expect(filterNoise([toolCall(name, {})])).toHaveLength(1);
    });
  });

  describe("noise strings", () => {
    it("filter_exact_noise_string_in_user_block", () => {
      expect(
        filterNoise([userBlock("Continue from where you left off.")]),
      ).toHaveLength(0);
    });

    it("filter_noise_substring_in_user_block", () => {
      expect(
        filterNoise([
          userBlock("Continue from where you left off. Please fix the issue."),
        ]),
      ).toHaveLength(0);
    });

    it("filter_noise_string_in_assistant_block", () => {
      expect(
        filterNoise([assistantBlock("No response requested.")]),
      ).toHaveLength(0);
    });

    it("noise_string_case_sensitive", () => {
      expect(
        filterNoise([userBlock("continue from where you left off.")]),
      ).toHaveLength(1);
    });

    it.each([
      "Continue from where you left off.",
      "No response requested.",
      "IMPORTANT: TodoWrite was not called yet.",
    ])("all_noise_strings_filtered: %s", (text) => {
      expect(filterNoise([userBlock(text)])).toHaveLength(0);
    });
  });

  describe("empty / whitespace", () => {
    it("drop_whitespace_only_user_block", () => {
      expect(filterNoise([userBlock("   \n  ")])).toHaveLength(0);
    });

    it("drop_user_block_empty_after_xml_strip", () => {
      expect(
        filterNoise([userBlock("<system-reminder>noise</system-reminder>")]),
      ).toHaveLength(0);
    });
  });

  it("bash_passes_through", () => {
    const result = filterNoise([bashBlock("ls", "file.txt")]);
    expect(result).toHaveLength(1);
    expect(result[0]?.kind).toBe("bash");
  });

  it("mixed_noise_and_valid_keeps_order", () => {
    const result = filterNoise([
      userBlock("real question"),
      toolCall("TodoWrite", {}),
      assistantBlock("thinking..."),
      toolResult("Read", "file"),
      toolCall("Read", {}),
      userBlock("Continue from where you left off."),
      assistantBlock("final answer"),
    ]);
    expect(result).toHaveLength(5);
    expect(result.map((b) => b.kind)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "toolCall",
      "assistant",
    ]);
  });

  it("empty_input", () => {
    expect(filterNoise([])).toHaveLength(0);
  });

  it("all_noise_input", () => {
    const result = filterNoise([
      toolCall("TodoWrite", {}),
      userBlock("Continue from where you left off."),
      userBlock("<system-reminder>x</system-reminder>"),
      toolResult("ToolSearch", "results"),
    ]);
    expect(result).toHaveLength(0);
  });
});
