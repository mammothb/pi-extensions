import { describe, expect, it } from "vitest";
import {
  extractCommitMessage,
  extractCommits,
  extractHashFromText,
  formatCommits,
} from "../../src/lib/compact/pipeline/sections/commits";
import { bashBlock, toolCall, toolResult, userBlock } from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/sections/commits.rs` tests. */
describe("pipeline/sections/commits.rs", () => {
  describe("extract_commit_message", () => {
    it.each([
      ["double_quotes", 'git commit -m "fix bug"', "fix bug"],
      ["single_quotes", "git commit -m 'add feature'", "add feature"],
      [
        "escaped_quotes",
        'git commit -m "fix \\"bug\\" escape"',
        'fix "bug" escape',
      ],
      [
        "multi_word_flags",
        'git commit --amend -m "update stuff"',
        "update stuff",
      ],
      ["no_commit_message", "git status", undefined],
      [
        "multiline_message_takes_first_line",
        'git commit -m "line one\nline two"',
        "line one",
      ],
    ])("commit_message_extraction: %s", (_name, command, expected) => {
      expect(extractCommitMessage(command)).toBe(expected);
    });
  });

  describe("extract_hash_from_text", () => {
    it("hash_from_bracket_pattern", () => {
      expect(extractHashFromText("[main a1b2c3d] fix bug")).toBe("a1b2c3d");
    });

    it("hash_from_range_pattern_takes_second", () => {
      expect(extractHashFromText("d1e2f3a..a1b2c3d  main -> main")).toBe(
        "a1b2c3d",
      );
    });

    it("hash_from_bare_hex", () => {
      expect(extractHashFromText("commit a1b2c3d")).toBe("a1b2c3d");
    });

    it("hash_no_match_returns_none", () => {
      expect(extractHashFromText("nothing here")).toBeUndefined();
    });
  });

  describe("extract_commits", () => {
    it("claude_format_tool_call_with_result", () => {
      const commits = extractCommits([
        toolCall("Bash", { command: 'git commit -m "fix bug"' }, 0),
        toolResult("Bash", "[main a1b2c3d] fix bug\n1 file changed", 1),
      ]);
      expect(commits).toHaveLength(1);
      expect(commits[0]?.hash).toBe("a1b2c3d");
      expect(commits[0]?.message).toBe("fix bug");
    });

    it("claude_format_hash_from_range", () => {
      const commits = extractCommits([
        toolCall("Bash", { command: 'git commit -m "add feature"' }, 0),
        toolResult("Bash", "d1e2f3a..a1b2c3d  main -> main", 1),
      ]);
      expect(commits).toHaveLength(1);
      expect(commits[0]?.hash).toBe("a1b2c3d");
      expect(commits[0]?.message).toBe("add feature");
    });

    it("claude_format_tool_call_lowercase_bash", () => {
      const commits = extractCommits([
        toolCall("bash", { command: 'git commit -m "fix bug"' }, 0),
        toolResult("Bash", "[main a1b2c3d] fix bug", 1),
      ]);
      expect(commits).toHaveLength(1);
      expect(commits[0]?.message).toBe("fix bug");
    });

    it("claude_format_no_git_commit_ignored", () => {
      const commits = extractCommits([
        toolCall("Bash", { command: "ls -la" }, 0),
        toolResult("Bash", "total 0", 1),
      ]);
      expect(commits).toHaveLength(0);
    });

    it("claude_format_hash_not_in_next_3_blocks", () => {
      const commits = extractCommits([
        toolCall("Bash", { command: 'git commit -m "fix bug"' }, 0),
        toolResult("Read", "some output", 1), // wrong tool result name
        userBlock("thanks", 2),
        userBlock("more", 3),
        toolResult("Bash", "[main a1b2c3d] fix bug", 4), // too far (idx 4 > i+3)
      ]);
      expect(commits).toHaveLength(1);
      expect(commits[0]?.hash).toBeUndefined();
      expect(commits[0]?.message).toBe("fix bug");
    });

    it("claude_format_dedup_by_hash_and_message", () => {
      const commits = extractCommits([
        toolCall("Bash", { command: 'git commit -m "fix bug"' }, 0),
        toolResult("Bash", "[main a1b2c3d] fix bug", 1),
        toolCall("Bash", { command: 'git commit -m "fix bug"' }, 2),
        toolResult("Bash", "[main a1b2c3d] fix bug", 3),
      ]);
      expect(commits).toHaveLength(1);
    });

    it("pi_format_bash_block", () => {
      const commits = extractCommits([
        bashBlock(
          'git commit -m "fix bug"',
          "[main a1b2c3d] fix bug\n1 file changed",
          0,
          0,
        ),
      ]);
      expect(commits).toHaveLength(1);
      expect(commits[0]?.hash).toBe("a1b2c3d");
      expect(commits[0]?.message).toBe("fix bug");
    });

    it("pi_format_bash_single_quotes", () => {
      const commits = extractCommits([
        bashBlock("git commit -m 'add feature'", "a1b2c3d..d4e5f6a", 0, 0),
      ]);
      expect(commits).toHaveLength(1);
      expect(commits[0]?.message).toBe("add feature");
    });

    it("pi_format_no_commit_ignored", () => {
      const commits = extractCommits([bashBlock("ls -la", "total 0", 0, 0)]);
      expect(commits).toHaveLength(0);
    });

    it("mixed_pi_and_claude_format", () => {
      const commits = extractCommits([
        bashBlock('git commit -m "pi commit"', "[main pi001] pi commit", 0, 0),
        toolCall("Bash", { command: 'git commit -m "claude commit"' }, 1),
        toolResult("Bash", "[main cc002] claude commit", 2),
      ]);
      expect(commits).toHaveLength(2);
    });

    it("empty_blocks_returns_empty", () => {
      expect(extractCommits([])).toHaveLength(0);
    });
  });

  describe("format_commits", () => {
    it("format_commits_with_hash", () => {
      expect(
        formatCommits([{ hash: "a1b2c3d", message: "fix bug" }], 8),
      ).toEqual(["a1b2c3d: fix bug"]);
    });

    it("format_commits_without_hash", () => {
      expect(formatCommits([{ message: "fix bug" }], 8)).toEqual(["fix bug"]);
    });

    it("format_commits_limit_keeps_last", () => {
      const commits = Array.from({ length: 5 }, (_, i) => ({
        hash: `hash${i}`,
        message: `msg ${i}`,
      }));
      const result = formatCommits(commits, 2);
      expect(result).toHaveLength(2);
      expect(result[0]).toBe("hash3: msg 3");
      expect(result[1]).toBe("hash4: msg 4");
    });

    it("format_commits_limit_larger_than_input", () => {
      expect(
        formatCommits([{ hash: "a1b2c3d", message: "fix bug" }], 8),
      ).toHaveLength(1);
    });

    it("format_commits_empty", () => {
      expect(formatCommits([], 8)).toHaveLength(0);
    });
  });
});
