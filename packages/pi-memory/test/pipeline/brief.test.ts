import { describe, expect, it } from "vitest";
import {
  collapseSkillText,
  compileBrief,
  compressBash,
  stripSelfTalk,
  toolOneLiner,
  truncateTokens,
} from "../../src/lib/compact/pipeline/brief";
import {
  assistantBlock,
  bashBlock,
  toolCall,
  toolResult,
  userBlock,
} from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/brief.rs` tests. */
describe("pipeline/brief.rs", () => {
  describe("truncate_tokens", () => {
    it("truncate_short_text_passthrough", () => {
      expect(truncateTokens("hello world", 100)).toBe("hello world");
    });

    it("truncate_long_text_with_limit", () => {
      const words = Array.from({ length: 300 }, (_, i) => `word${i}`);
      const result = truncateTokens(words.join(" "), 256);
      expect(result).toContain("...(truncated)");
      expect(result).not.toContain("word299");
    });

    it("truncate_stop_words_not_counted", () => {
      const text = "the quick brown fox jumps over the lazy dog";
      const result = truncateTokens(text, 5);
      expect(result).toContain("...(truncated)");
      expect(result).toContain("quick brown fox jumps over");
      expect(result).not.toContain("lazy dog");
    });

    it("truncate_empty_text", () => {
      expect(truncateTokens("", 10)).toBe("");
    });

    it("truncate_whitespace_collapsed", () => {
      expect(truncateTokens("hello\n\nworld", 100)).toBe("hello world");
    });

    it("truncate_all_stop_words", () => {
      expect(truncateTokens("the a an is are was were", 5)).toBe(
        "the a an is are was were",
      );
    });
  });

  describe("strip_self_talk", () => {
    it.each([
      ["Hmm, let me check.", "let me check."],
      ["Okay, I found it.", "I found it."],
      ["Wait, actually, the issue is...", "the issue is..."],
      ["oh wait actually the data shows", "actually the data shows"],
      ["Actually the data shows", "the data shows"],
      ["Let me check the logs.", "Let me check the logs."],
    ])("strip_self_talk_removes_prefix: %s", (input, expected) => {
      expect(stripSelfTalk(input)).toBe(expected);
    });
  });

  describe("compress_bash", () => {
    it("compress_bash_cd_prefix", () => {
      expect(compressBash("cd /project && cargo build")).toBe("cargo build");
    });

    it("compress_bash_pipe_tail", () => {
      expect(compressBash("npm test | head -20")).toBe("npm test");
    });

    it("compress_bash_multi_pipe", () => {
      expect(compressBash("find . | sort | head")).toBe("find .");
    });

    it("compress_bash_long_command_truncated", () => {
      const result = compressBash("a".repeat(150));
      expect(result.endsWith("...")).toBe(true);
      expect(result.length).toBeLessThanOrEqual(120);
    });

    it("compress_bash_empty", () => {
      expect(compressBash("")).toBe("");
    });

    it("compress_bash_takes_first_line", () => {
      expect(compressBash("line1\nline2\nline3")).toBe("line1");
    });

    it("compress_bash_multibyte_at_cap_boundary", () => {
      // '界' is a 3-byte char placed at byte 116 — the cap must floor to a
      // character boundary instead of splitting it.
      const cmd = `${"a".repeat(116)}界bbbb`;
      expect(compressBash(cmd)).toBe(`${"a".repeat(116)}...`);
    });
  });

  describe("tool_one_liner", () => {
    it("tool_one_liner_read", () => {
      expect(toolOneLiner("Read", { file_path: "src/main.rs" })).toBe(
        '* Read "src/main.rs"',
      );
    });

    it("tool_one_liner_edit_lowercase", () => {
      expect(toolOneLiner("edit", { file_path: "lib.rs" })).toBe(
        '* edit "lib.rs"',
      );
    });

    it("tool_one_liner_bash_command", () => {
      expect(toolOneLiner("Bash", { command: "cargo build" })).toBe(
        '* Bash "cargo build"',
      );
    });

    it("tool_one_liner_bash_description", () => {
      expect(toolOneLiner("Bash", { description: "build project" })).toBe(
        '* Bash "build project"',
      );
    });

    it("tool_one_liner_extract_path_fallback", () => {
      expect(toolOneLiner("SomeTool", { path: "x.ts" })).toBe(
        '* SomeTool "x.ts"',
      );
    });

    it("tool_one_liner_query_fallback", () => {
      expect(toolOneLiner("Search", { query: "auth" })).toBe('* Search "auth"');
    });

    it("tool_one_liner_query_multibyte_at_clip_boundary", () => {
      // '界' at byte 56 spans 56..59 — the clip must floor to a char boundary.
      const query = `${"q".repeat(56)}界zz`;
      expect(toolOneLiner("Search", { query })).toBe(
        `* Search "${"q".repeat(56)}..."`,
      );
    });

    it("tool_one_liner_unknown_tool", () => {
      expect(toolOneLiner("UnknownTool", { x: 1 })).toBe("* UnknownTool");
    });
  });

  describe("collapse_skill_text", () => {
    it("collapse_single_skill", () => {
      expect(collapseSkillText('<skill name="foo">content</skill>')).toBe(
        "[skill: foo]",
      );
    });

    it("collapse_multiple_skills", () => {
      expect(
        collapseSkillText(
          'text <skill name="a">x</skill> more <skill name="b">y</skill> end',
        ),
      ).toBe("text [skill: a] more [skill: b] end");
    });

    it("collapse_unterminated_skill", () => {
      expect(collapseSkillText('<skill name="foo">content')).toBe(
        "[skill: foo]",
      );
    });
  });

  describe("compile_brief", () => {
    it("brief_empty_blocks", () => {
      expect(compileBrief([])).toBe("");
    });

    it("brief_user_and_assistant", () => {
      const r = compileBrief([
        userBlock("fix auth bug", 0),
        assistantBlock("Let me look at the auth module.", 1),
      ]);
      expect(r).toContain("[user]\nfix auth bug (#0)");
      expect(r).toContain("[assistant]\nLet me look at the auth module. (#1)");
    });

    it("brief_bash_command", () => {
      const r = compileBrief([bashBlock("npm test", "", 0, 2)]);
      expect(r).toContain("[user]\n$ npm test (#2)");
      expect(r).not.toContain("FAIL");
    });

    it("brief_self_talk_stripped", () => {
      const r = compileBrief([
        assistantBlock("Okay, I found the root cause.", 0),
        assistantBlock("Actually, the issue is in middleware.", 1),
        assistantBlock("Let me check the logs.", 2),
      ]);
      expect(r).toContain("I found the root cause.");
      expect(r).toContain("the issue is in middleware.");
      expect(r).toContain("Let me check the logs.");
    });

    it("brief_tool_calls_under_assistant", () => {
      const r = compileBrief([
        assistantBlock("Let me check.", 0),
        toolCall("Read", { file_path: "auth.ts" }, 1),
        toolCall("Edit", { file_path: "auth.ts" }, 2),
      ]);
      expect(r).toContain('* Read "auth.ts"');
      expect(r).toContain('* Edit "auth.ts"');
      expect(r.match(/\[assistant\]/g)).toHaveLength(1);
    });

    it("brief_tool_results_omitted", () => {
      expect(compileBrief([toolResult("Read", "lots of code here...")])).toBe(
        "",
      );
    });

    it("brief_merges_adjacent_assistant", () => {
      const r = compileBrief([
        assistantBlock("First part.", 0),
        toolCall("Read", { file_path: "a.ts" }, 1),
        assistantBlock("Second part.", 2),
        toolCall("Read", { file_path: "b.ts" }, 3),
      ]);
      expect(r.match(/\[assistant\]/g)).toHaveLength(1);
    });

    it("brief_no_merge_after_user", () => {
      const r = compileBrief([
        assistantBlock("First.", 0),
        userBlock("Next task.", 1),
        assistantBlock("Second.", 2),
      ]);
      expect(r.match(/\[assistant\]/g)).toHaveLength(2);
    });

    it("brief_user_truncation", () => {
      const words = Array.from({ length: 300 }, (_, i) => `word${i}`);
      const r = compileBrief([userBlock(words.join(" "), 0)]);
      expect(r).toContain("...(truncated)");
      expect(r).not.toContain("word299");
    });

    it("brief_assistant_truncation", () => {
      const words = Array.from({ length: 300 }, (_, i) => `word${i}`);
      const r = compileBrief([assistantBlock(words.join(" "), 0)]);
      expect(r).toContain("...(truncated)");
      expect(r).not.toContain("word299");
    });
  });

  describe("tool call dedup", () => {
    it("dedup_two_identical_tools", () => {
      const r = compileBrief([
        toolCall("Read", { file_path: "a.ts" }, 1),
        toolCall("Read", { file_path: "a.ts" }, 2),
      ]);
      expect(r).toContain('* Read "a.ts" (#1, #2) x2');
    });

    it("dedup_three_identical_tools", () => {
      const r = compileBrief([
        toolCall("Read", { file_path: "a.ts" }, 1),
        toolCall("Read", { file_path: "a.ts" }, 2),
        toolCall("Read", { file_path: "a.ts" }, 3),
      ]);
      expect(r).toContain('* Read "a.ts" (#1, #2, #3) x3');
    });

    it("dedup_different_args_not_merged", () => {
      const r = compileBrief([
        toolCall("Read", { file_path: "a.ts" }, 1),
        toolCall("Read", { file_path: "b.ts" }, 2),
      ]);
      expect(r).toContain('* Read "a.ts" (#1)');
      expect(r).toContain('* Read "b.ts" (#2)');
      expect(r).not.toContain("x2");
    });
  });

  describe("tool call capping", () => {
    it("cap_more_than_8_tools_keeps_tail", () => {
      const blocks = [assistantBlock("Working.", 0)];
      for (let i = 1; i <= 12; i++) {
        blocks.push(toolCall("bash", { command: `echo ${i}` }, i));
      }
      const r = compileBrief(blocks);
      expect(r).toContain("(4 earlier tool-call entries omitted)");
      expect(r).not.toContain('echo 1"');
      expect(r).not.toContain('echo 4"');
      expect(r).toContain("echo 5");
      expect(r).toContain("echo 12");
    });

    it("cap_exactly_8_no_omission", () => {
      const blocks = [assistantBlock("ok", 0)];
      for (let i = 1; i <= 8; i++) {
        blocks.push(toolCall("bash", { command: `c${i}` }, i));
      }
      const r = compileBrief(blocks);
      expect(r).not.toContain("entries omitted");
      expect(r).toContain("c1");
      expect(r).toContain("c8");
    });
  });

  describe("realistic flow", () => {
    it("brief_realistic_conversation", () => {
      const r = compileBrief([
        userBlock("fix the login bug", 0),
        assistantBlock("Let me investigate.", 1),
        toolCall("Read", { file_path: "login.ts" }, 2),
        toolResult("Read", "export function login() { ... }", 3),
        toolCall("bash", { command: "npm test" }, 4),
        toolResult("bash", "FAIL: login test\nExpected true, got false", 5),
        assistantBlock("The test is failing because...", 6),
        toolCall("Edit", { file_path: "login.ts" }, 7),
        toolResult("Edit", "File edited successfully", 8),
        userBlock("test lại đi", 9),
        assistantBlock("Running tests again.", 10),
        toolCall("bash", { command: "npm test" }, 11),
        toolResult("bash", "All tests passed", 12),
      ]);

      expect(r).toContain("[user]\nfix the login bug (#0)");
      expect(r).toContain(
        '[assistant]\nLet me investigate. (#1)\n* Read "login.ts" (#2)',
      );
      expect(r).toContain('* bash "npm test" (#4)');
      expect(r).toContain(
        'The test is failing because... (#6)\n* Edit "login.ts" (#7)',
      );
      expect(r).toContain("[user]\ntest lại đi (#9)");
      expect(r).toContain(
        '[assistant]\nRunning tests again. (#10)\n* bash "npm test" (#11)',
      );
      expect(r).not.toContain("export function login");
      expect(r).not.toContain("File edited successfully");
      expect(r).not.toContain("All tests passed");
    });

    it("brief_user_blocks_merge", () => {
      const r = compileBrief([
        userBlock("first message", 0),
        userBlock("second message", 1),
      ]);
      expect(r.match(/\[user\]/g)).toHaveLength(1);
      expect(r).toContain("first message (#0)");
      expect(r).toContain("second message (#1)");
    });

    it("brief_bash_merges_with_user", () => {
      const r = compileBrief([
        bashBlock("npm test", "", 0, 0),
        userBlock("also run lint", 1),
      ]);
      expect(r.match(/\[user\]/g)).toHaveLength(1);
      expect(r).toContain("$ npm test (#0)");
      expect(r).toContain("also run lint (#1)");
    });

    it("brief_whitespace_only_user_skipped", () => {
      const r = compileBrief([
        userBlock("  \n  ", 0),
        assistantBlock("real response", 1),
      ]);
      expect(r).not.toContain("[user]");
      expect(r).toContain("[assistant]");
    });

    it("brief_empty_name_tool_skipped", () => {
      const r = compileBrief([
        toolCall("", {}, 0),
        toolCall("Read", { file_path: "a.ts" }, 1),
      ]);
      expect(r.match(/\* /g)).toHaveLength(1);
      expect(r).toContain('* Read "a.ts" (#1)');
    });
  });
});
