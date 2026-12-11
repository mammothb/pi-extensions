import { describe, expect, it } from "vitest";
import {
  briefOf,
  merge,
  mergeBriefTranscript,
  mergeFileLines,
  mergeHeaderSection,
  mergePrevious,
  sectionBody,
  sectionOf,
} from "../../src/lib/compact/pipeline/merge";

/** Port of `crates/mm-cli/src/pipeline/merge.rs` tests. */
describe("pipeline/merge.rs", () => {
  describe("section_of", () => {
    it("section_of_extracts_between_headers", () => {
      const text =
        "[Session Goal]\n- fix bug\n- add tests\n\n[Files & Changes]\n- read: src/main.rs\n\n---\n\n[user]\nhello";
      expect(sectionOf(text, "Session Goal")).toBe(
        "[Session Goal]\n- fix bug\n- add tests",
      );
      expect(sectionOf(text, "Files & Changes")).toBe(
        "[Files & Changes]\n- read: src/main.rs",
      );
    });

    it("section_of_missing_header_returns_empty", () => {
      expect(sectionOf("[Session Goal]\n- fix bug", "Commits")).toBe("");
    });

    it("section_of_last_section_ends_at_separator", () => {
      const text = "[User Preferences]\n- tabs\n\n---\n\n[user]\nhello";
      expect(sectionOf(text, "User Preferences")).toBe(
        "[User Preferences]\n- tabs",
      );
    });

    it("section_of_no_separator_uses_end_of_text", () => {
      const text = "[Session Goal]\n- fix bug";
      expect(sectionOf(text, "Session Goal")).toBe("[Session Goal]\n- fix bug");
    });
  });

  describe("section_body", () => {
    it("section_body_strips_header", () => {
      expect(sectionBody("[Session Goal]\n- fix bug\n- add tests")).toBe(
        "- fix bug\n- add tests",
      );
    });

    it("section_body_no_body_returns_empty", () => {
      expect(sectionBody("[Session Goal]")).toBe("");
    });

    it("section_body_empty_input_returns_empty", () => {
      expect(sectionBody("")).toBe("");
    });
  });

  describe("brief_of", () => {
    it("brief_of_extracts_after_separator", () => {
      const text =
        "[Session Goal]\n- fix bug\n\n---\n\n[user]\nhello\n\n[assistant]\nworking";
      expect(briefOf(text)).toBe("[user]\nhello\n\n[assistant]\nworking");
    });

    it("brief_of_no_separator_returns_empty", () => {
      expect(briefOf("[Session Goal]\n- fix bug")).toBe("");
    });
  });

  describe("merge_header_section", () => {
    it("merge_section_dedup_lines", () => {
      const prev = "[Session Goal]\n- fix bug\n- add tests";
      const fresh = "[Session Goal]\n- fix bug\n- refactor";
      const result = mergeHeaderSection("Session Goal", prev, fresh);
      expect(result).toContain("- fix bug");
      expect(result).toContain("- add tests");
      expect(result).toContain("- refactor");
      expect(result.match(/- fix bug/g)).toHaveLength(1);
    });

    it("merge_section_prev_empty", () => {
      const fresh = "[User Preferences]\n- tabs";
      expect(mergeHeaderSection("User Preferences", "", fresh)).toBe(fresh);
    });

    it("merge_section_fresh_empty", () => {
      const prev = "[User Preferences]\n- tabs";
      expect(mergeHeaderSection("User Preferences", prev, "")).toBe(prev);
    });

    it("merge_section_both_empty", () => {
      expect(mergeHeaderSection("Commits", "", "")).toBe("");
    });

    it("merge_section_session_goal_cap_8", () => {
      const prev = `[Session Goal]\n${Array.from(
        { length: 5 },
        (_, i) => `- goal${i}`,
      ).join("\n")}`;
      const fresh = `[Session Goal]\n${Array.from(
        { length: 7 },
        (_, i) => `- goal${i + 5}`,
      ).join("\n")}`;
      const result = mergeHeaderSection("Session Goal", prev, fresh);
      const lines = result.split("\n");
      expect(lines).toHaveLength(9); // header + 8 items
      expect(result).not.toContain("goal0");
      expect(result).toContain("goal11");
    });

    it("merge_section_user_preferences_cap_15", () => {
      const items = Array.from({ length: 20 }, (_, i) => `- pref${i}`);
      const prev = `[User Preferences]\n${items.slice(0, 10).join("\n")}`;
      const fresh = `[User Preferences]\n${items.slice(10).join("\n")}`;
      const result = mergeHeaderSection("User Preferences", prev, fresh);
      const lines = result.split("\n");
      expect(lines).toHaveLength(16); // header + 15 capped
      expect(result).toContain("pref19");
      expect(result).not.toContain("pref0");
    });
  });

  describe("merge_file_lines", () => {
    it("merge_files_combines_categories", () => {
      const prev = "[Files & Changes]\n- Modified: a.ts, b.ts\n- Read: c.ts";
      const fresh =
        "[Files & Changes]\n- Modified: b.ts, d.ts\n- Created: e.ts";
      const result = mergeFileLines(prev, fresh);
      expect(result).toContain("Modified:");
      expect(result).toContain("a.ts");
      expect(result).toContain("b.ts");
      expect(result).toContain("d.ts");
      expect(result).toContain("Created:");
      expect(result).toContain("e.ts");
      expect(result).toContain("Read:");
      expect(result).toContain("c.ts");
    });

    it("merge_files_dedup_created_if_in_modified", () => {
      const prev = "[Files & Changes]\n- Modified: a.ts";
      const fresh = "[Files & Changes]\n- Created: a.ts, b.ts";
      const result = mergeFileLines(prev, fresh);
      expect(result).toContain("Modified: a.ts");
      const createdLine = result
        .split("\n")
        .find((l) => l.includes("Created:"));
      expect(createdLine).toBeDefined();
      expect(createdLine).not.toContain("a.ts");
      expect(createdLine).toContain("b.ts");
    });

    it("merge_files_handles_overflow", () => {
      const prev = `[Files & Changes]\n${Array.from(
        { length: 12 },
        (_, i) => `- Read: file${i}.ts`,
      ).join("\n")}`;
      const result = mergeFileLines(prev, "");
      expect(result).toContain("(+2 more)");
      const readLine = result.split("\n").find((l) => l.startsWith("- Read:"));
      expect(readLine).toBeDefined();
      expect(readLine?.split(",")).toHaveLength(10);
    });

    it("merge_files_both_empty", () => {
      expect(mergeFileLines("", "")).toBe("");
    });
  });

  describe("merge_brief_transcript", () => {
    it("merge_brief_both_populated", () => {
      expect(mergeBriefTranscript("[user]\nprev", "[user]\nfresh")).toBe(
        "[user]\nprev\n\n[user]\nfresh",
      );
    });

    it("merge_brief_prev_empty", () => {
      expect(mergeBriefTranscript("", "[user]\nfresh")).toBe("[user]\nfresh");
    });

    it("merge_brief_fresh_empty", () => {
      expect(mergeBriefTranscript("[user]\nprev", "")).toBe("[user]\nprev");
    });

    it("merge_brief_both_empty", () => {
      expect(mergeBriefTranscript("", "")).toBe("");
    });
  });

  describe("merge_previous", () => {
    it("merge_previous_full_workflow", () => {
      const prev = "[Session Goal]\n- fix login bug\n\n---\n\n[user]\nold work";
      const fresh =
        "[Session Goal]\n- add auth tests\n\n[Files & Changes]\n- modified: auth.ts\n\n---\n\n[user]\nnew work\n\n[assistant]\ndone";
      const result = mergePrevious(prev, fresh);

      expect(result).toContain("fix login bug");
      expect(result).toContain("add auth tests");
      expect(result).toContain("[Files & Changes]");
      expect(result).toContain("auth.ts");
      expect(result).toContain("old work");
      expect(result).toContain("new work");
      expect(result).toContain("\n\n---\n\n");
    });

    it("merge_previous_no_prev", () => {
      const fresh = "[Session Goal]\n- fix bug\n\n---\n\n[user]\nhello";
      expect(mergePrevious("", fresh)).toBe(fresh);
    });

    it("merge_previous_no_fresh", () => {
      const prev = "[Session Goal]\n- old goal\n\n---\n\n[user]\nold";
      expect(mergePrevious(prev, "")).toBe(prev);
    });

    it("merge_previous_both_empty", () => {
      expect(mergePrevious("", "")).toBe("");
    });
  });

  describe("wrapped continuation lines", () => {
    it("rejoins indented continuation with its bullet", () => {
      const prev =
        "[Session Goal]\n- this is a very long goal that was wrapped by\n  the TUI line wrapper into a continuation";
      const fresh = "[Session Goal]\n- new goal";
      const result = mergeHeaderSection("Session Goal", prev, fresh);
      expect(result).toContain(
        "this is a very long goal that was wrapped by the TUI line wrapper into a continuation",
      );
      expect(result).toContain("new goal");
    });

    it("does not rejoin non-indented lines", () => {
      const prev = "[Session Goal]\n- goal one\nstray line\n- goal two";
      const fresh = "[Session Goal]\n- goal three";
      const result = mergeHeaderSection("Session Goal", prev, fresh);
      expect(result).toContain("goal one");
      expect(result).toContain("goal two");
      expect(result).toContain("goal three");
      expect(result).not.toContain("stray");
    });
  });

  describe("merge", () => {
    it("merge_passes_through_recall_note", () => {
      const prev =
        "[Session Goal]\n- old goal\n\n---\n\n[user]\nold\n\n---\n\nUse `mm_recall` to search for prior work, decisions, and context from before this summary. Do not redo work already completed.";
      const fresh = "[Session Goal]\n- new goal\n\n---\n\n[user]\nnew";
      const result = merge(prev, fresh);
      expect(result).toContain("mm_recall");
      expect(result).toContain("old goal");
      expect(result).toContain("new goal");
    });

    it("merge_no_previous_summary", () => {
      const fresh = "[Session Goal]\n- fix bug\n\n---\n\n[user]\nhello";
      expect(merge("", fresh)).toBe(fresh);
    });
  });
});
