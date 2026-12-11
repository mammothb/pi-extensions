import { describe, expect, it } from "vitest";
import type { BriefSection } from "../../src/lib/compact/pipeline/brief";
import { stringifyBrief } from "../../src/lib/compact/pipeline/brief";
import {
  buildSectionData,
  compileFull,
  formatSections,
  type SectionData,
} from "../../src/lib/compact/pipeline/format";
import { assistantBlock, bashBlock, toolCall, userBlock } from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/format.rs` tests. */
describe("pipeline/format.rs", () => {
  describe("stringify_brief", () => {
    it.each([
      ["empty", [] as BriefSection[], ""],
      [
        "single_section",
        [{ header: "[user]", lines: ["fix bug", "add tests"] }],
        "[user]\nfix bug\nadd tests",
      ],
      [
        "blank_between_different_roles",
        [
          { header: "[user]", lines: ["hello"] },
          { header: "[assistant]", lines: ["world"] },
        ],
        "[user]\nhello\n\n[assistant]\nworld",
      ],
      [
        "no_blank_between_tool_only_sections",
        [
          { header: "[assistant]", lines: ['* Read "a.ts" (#0)'] },
          { header: "[assistant]", lines: ['* Read "b.ts" (#2)'] },
        ],
        '[assistant]\n* Read "a.ts" (#0)\n[assistant]\n* Read "b.ts" (#2)',
      ],
      [
        "blank_between_mixed_sections",
        [
          { header: "[assistant]", lines: ['* Read "a.ts" (#0)'] },
          { header: "[assistant]", lines: ["Found the issue"] },
        ],
        '[assistant]\n* Read "a.ts" (#0)\n\n[assistant]\nFound the issue',
      ],
    ])("stringify_brief_cases: %s", (_name, sections, expected) => {
      expect(stringifyBrief(sections)).toBe(expected);
    });
  });

  describe("format_sections", () => {
    it("format_sections_empty_data", () => {
      expect(formatSections(emptyData())).toBe("");
    });

    it("format_sections_only_goal", () => {
      const data = emptyData();
      data.sessionGoal = ["fix bug"];
      expect(formatSections(data)).toBe("[Session Goal]\n- fix bug");
    });

    it("format_sections_only_brief", () => {
      const data = emptyData();
      data.briefTranscript = "[user]\nhello";
      expect(formatSections(data)).toBe("[user]\nhello");
    });

    it("format_sections_commits_bullet_format", () => {
      const data = emptyData();
      data.commits = ["abc123: fix login", "def456: add tests"];
      expect(formatSections(data)).toBe(
        "[Commits]\n- abc123: fix login\n- def456: add tests",
      );
    });

    it("format_sections_multiple_separated_by_blank_lines", () => {
      const data = emptyData();
      data.sessionGoal = ["fix bug"];
      data.filesAndChanges = ["Read: src/main.rs"];
      const result = formatSections(data);
      expect(result).toContain("\n\n");
      expect(result).toContain("[Session Goal]");
      expect(result).toContain("[Files & Changes]");
    });

    it("format_sections_empty_commit_omitted", () => {
      const data = emptyData();
      data.sessionGoal = ["fix bug"];
      const result = formatSections(data);
      expect(result).not.toContain("[Commits]");
      expect(result).toContain("[Session Goal]");
    });

    it("format_sections_all_sections_populated", () => {
      const data = emptyData();
      data.sessionGoal = ["implement auth"];
      data.filesAndChanges = ["Modified: auth.ts"];
      data.commits = ["abc123: add auth module"];
      data.userPreferences = ["prefer tabs"];
      data.briefTranscript = "[user]\nadd auth\n\n[assistant]\nworking...";
      const result = formatSections(data);
      expect(result).toContain("[Session Goal]");
      expect(result).toContain("[Files & Changes]");
      expect(result).toContain("[Commits]");
      expect(result).toContain("[User Preferences]");
      expect(result).toContain("[user]\nadd auth");
      expect(result).toContain("[assistant]\nworking...");
    });
  });

  describe("build_section_data", () => {
    it("build_data_user_goal_extracted", () => {
      const data = buildSectionData([userBlock("fix the login bug", 0)]);
      expect(data.sessionGoal.length).toBeGreaterThan(0);
      expect(data.briefTranscript).toContain("fix the login bug");
    });

    it("build_data_file_activity_detected", () => {
      const data = buildSectionData([
        toolCall("Read", { file_path: "src/main.rs" }, 0),
      ]);
      expect(data.filesAndChanges.length).toBeGreaterThan(0);
      expect(data.filesAndChanges.some((f) => f.includes("src/main.rs"))).toBe(
        true,
      );
    });

    it("build_data_commit_detected", () => {
      const data = buildSectionData([
        bashBlock("git commit -m 'fix bug'", "[main abc1234] fix bug", 0, 0),
      ]);
      expect(data.commits.length).toBeGreaterThan(0);
    });

    it("build_data_preference_detected", () => {
      // First block establishes goals; second has a preference statement that
      // won't be re-classified as a goal (no task verb, no scope change).
      const data = buildSectionData([
        userBlock("fix the login bug", 0),
        userBlock("always use tabs for indentation", 1),
      ]);
      expect(data.userPreferences.length).toBeGreaterThan(0);
    });

    it("build_data_empty_blocks", () => {
      const data = buildSectionData([]);
      expect(data.sessionGoal).toEqual([]);
      expect(data.filesAndChanges).toEqual([]);
      expect(data.commits).toEqual([]);
      expect(data.userPreferences).toEqual([]);
      expect(data.briefTranscript).toBe("");
    });
  });

  describe("compile_full", () => {
    it("compile_full_integration", () => {
      const result = compileFull([
        userBlock("implement auth", 0),
        assistantBlock("Let me check the codebase.", 1),
        toolCall("Read", { file_path: "src/auth.ts" }, 2),
        assistantBlock("I'll add the auth module.", 3),
        toolCall("Write", { file_path: "src/auth.ts" }, 4),
        bashBlock(
          "git commit -m 'add auth module'",
          "[main def5678] add auth module",
          0,
          5,
        ),
        userBlock("prefer functional style", 6),
      ]);
      expect(result).toContain("[Session Goal]");
      expect(result).toContain("[Files & Changes]");
      expect(result).toContain("[Commits]");
      expect(result).toContain("[User Preferences]");
      expect(result).toContain("[user]");
      expect(result).toContain("[assistant]");
    });

    it("compile_full_empty", () => {
      expect(compileFull([])).toBe("");
    });
  });

  describe("section data shape", () => {
    // The Rust side serializes SectionData to JSON (`format_sections_json`);
    // the TS port keeps the same fields in memory, camelCased.
    it("json_empty_data", () => {
      const data = buildSectionData([]);
      expect(data).toEqual({
        sessionGoal: [],
        filesAndChanges: [],
        commits: [],
        userPreferences: [],
        briefTranscript: "",
      });
    });

    it("json_populated_data", () => {
      const data: SectionData = {
        sessionGoal: ["fix bug"],
        filesAndChanges: ["Read: src/main.rs"],
        commits: ["abc123: fix login"],
        userPreferences: ["prefer tabs"],
        briefTranscript: "[user]\nhello",
      };
      expect(data.sessionGoal).toEqual(["fix bug"]);
      expect(data.filesAndChanges).toEqual(["Read: src/main.rs"]);
      expect(data.commits).toEqual(["abc123: fix login"]);
      expect(data.userPreferences).toEqual(["prefer tabs"]);
      expect(data.briefTranscript).toBe("[user]\nhello");
    });
  });
});

function emptyData(): SectionData {
  return {
    sessionGoal: [],
    filesAndChanges: [],
    commits: [],
    userPreferences: [],
    briefTranscript: "",
  };
}
