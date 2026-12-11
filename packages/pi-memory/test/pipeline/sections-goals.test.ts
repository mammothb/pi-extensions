import { describe, expect, it } from "vitest";
import { extractGoals } from "../../src/lib/compact/pipeline/sections/goals";
import { assistantBlock, userBlock } from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/sections/goals.rs` tests. */
describe("pipeline/sections/goals.rs", () => {
  describe("basic extraction", () => {
    it("single_user_block_simple_goal", () => {
      expect(extractGoals([userBlock("fix the login bug", 0)])).toEqual([
        "fix the login bug",
      ]);
    });

    it("single_user_block_caps_at_6", () => {
      const goals = extractGoals([
        userBlock(
          "fix login\nadd dark mode\nupdate docs\nremove dead code\ndeploy to prod\nmigrate db\nseventh goal",
          0,
        ),
      ]);
      expect(goals).toHaveLength(6);
      expect(goals).not.toContain("seventh goal");
    });
  });

  describe("noise rejection", () => {
    it.each([
      "ok",
      "yes",
      "no",
      "sure",
      "yeah",
      "hi",
      "hey",
      "thx",
      "thanks",
      "y",
      "n",
      "k",
    ])("noise_word_rejected: %s", (word) => {
      expect(extractGoals([userBlock(word, 0)])).toEqual([]);
    });

    it.each([
      "ok.",
      "yes!",
    ])("noise_word_with_punctuation_rejected: %s", (word) => {
      expect(extractGoals([userBlock(word, 0)])).toEqual([]);
    });
  });

  describe("template truncation", () => {
    it.each([
      [
        "for_each",
        "fix auth\nFor each issue:\n  Read the issue in full",
        "fix auth",
      ],
      [
        "do_not_implement",
        "add feature\nDo NOT implement tests yet\nsome detail",
        "add feature",
      ],
      [
        "output",
        "refactor module\nOutput:\n  - item 1\n  - item 2",
        "refactor module",
      ],
    ])("template_truncation: %s", (_name, input, expected) => {
      expect(extractGoals([userBlock(input, 0)])).toEqual([expected]);
    });
  });

  describe("scope change", () => {
    it("scope_change_marker", () => {
      const goals = extractGoals([
        userBlock("fix the login bug", 0),
        userBlock("actually, implement dark mode instead", 1),
      ]);
      expect(goals).toContain("[Scope change]");
      expect(goals.some((g) => g.includes("dark mode"))).toBe(true);
    });

    it("scope_change_pivot", () => {
      const goals = extractGoals([
        userBlock("refactor auth", 0),
        userBlock("pivot to a new approach with JWT", 1),
      ]);
      expect(goals).toContain("[Scope change]");
    });

    it("new_task_verb_without_scope_change", () => {
      const goals = extractGoals([
        userBlock("fix the login bug", 0),
        userBlock("implement password reset too", 1),
      ]);
      // "implement" is a task verb, line > 15 chars → triggers new task lines
      expect(goals).toContain("[Scope change]");
    });

    it("short_task_line_no_scope_change", () => {
      const goals = extractGoals([
        userBlock("fix the login bug", 0),
        userBlock("add tests", 1), // < 15 chars → no scope change
      ]);
      expect(goals).toEqual(["fix the login bug"]);
    });
  });

  describe("bullet stripping", () => {
    it.each([
      ["dash", "- fix the login bug", "fix the login bug"],
      ["star", "* refactor auth module", "refactor auth module"],
      ["numbered", "1. implement dark mode", "implement dark mode"],
    ])("bullet_stripped: %s", (_name, input, expected) => {
      expect(extractGoals([userBlock(input, 0)])).toEqual([expected]);
    });
  });

  describe("skill collapse", () => {
    it("skill_tag_collapsed", () => {
      expect(
        extractGoals([userBlock('<skill name="foo">some content</skill>', 0)]),
      ).toEqual(["[skill: foo]"]);
    });

    it("skill_tag_dedup", () => {
      const goals = extractGoals([
        userBlock(
          '<skill name="foo">first</skill>\n<skill name="foo">second</skill>',
          0,
        ),
      ]);
      expect(goals.filter((g) => g === "[skill: foo]")).toHaveLength(1);
    });

    it("skill_tag_multiline", () => {
      const goals = extractGoals([
        userBlock(
          '<skill name="foo">\ncontent line 1\ncontent line 2\n</skill>\nregular goal here',
          0,
        ),
      ]);
      expect(goals).toContain("[skill: foo]");
      expect(goals).toContain("regular goal here");
    });

    it("skill_tag_same_line_close", () => {
      const goals = extractGoals([
        userBlock('<skill name="foo">content</skill>\ntext after skill', 0),
      ]);
      expect(goals).toContain("[skill: foo]");
      expect(goals).toContain("text after skill");
    });
  });

  describe("line rejection", () => {
    it.each([
      ["code_block", "```rust\nfunction x() {}\n```"],
      ["function", "function foo() { return 42; }"],
      ["const", "const x = 42;"],
      ["root_path", "/src/main.rs"],
      ["http", "http://example.com"],
      ["file_url", "file:///home/user/config.toml"],
    ])("non_goal_line_rejected: %s", (_name, input) => {
      expect(extractGoals([userBlock(input, 0)])).toEqual([]);
    });

    it("short_lines_rejected", () => {
      expect(extractGoals([userBlock("ab\ncd ef", 0)])).toEqual([]);
    });

    it("in_full_comments_rejected", () => {
      expect(
        extractGoals([
          userBlock("Read the issue in full with comments and linked PRs", 0),
        ]),
      ).toEqual([]);
    });

    it("box_drawing_rejected", () => {
      expect(extractGoals([userBlock("├── src/main.rs", 0)])).toEqual([]);
    });
  });

  it("assistant_blocks_ignored", () => {
    expect(
      extractGoals([
        assistantBlock("I'll fix the login bug", 0),
        userBlock("fix the login bug", 1),
      ]),
    ).toEqual(["fix the login bug"]);
  });

  it("caps_at_8_total_with_scope_change", () => {
    const goals = extractGoals([
      userBlock("goal 1\ngoal 2\ngoal 3\ngoal 4\ngoal 5\ngoal 6", 0),
      userBlock("actually change to task alpha\ntask beta\ntask gamma", 1),
    ]);
    expect(goals.length).toBeLessThanOrEqual(8);
  });

  it("leading_slice_at_multibyte_boundary", () => {
    // 67 × "⎯" = 201 bytes. Byte 200 is inside the 67th character — the
    // leading slice must floor to a character boundary instead of panicking.
    const rule = "⎯".repeat(67);
    const text = `${rule}\nactually let's fix the login bug instead`;
    const goals = extractGoals([
      userBlock("initial task", 0),
      userBlock(text, 1),
    ]);
    expect(goals.length).toBeGreaterThan(0);
  });
});
