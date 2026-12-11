import { describe, expect, it } from "vitest";
import {
  dedupPreferencesAgainstGoals,
  extractPreferences,
} from "../../src/lib/compact/pipeline/sections/preferences";
import { assistantBlock, userBlock } from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/sections/preferences.rs` tests. */
describe("pipeline/sections/preferences.rs", () => {
  describe("extract_preferences", () => {
    it("prefer_tabs", () => {
      expect(
        extractPreferences([userBlock("I prefer tabs over spaces", 0)]),
      ).toEqual(["I prefer tabs over spaces"]);
    });

    it("dont_want_linting", () => {
      expect(
        extractPreferences([
          userBlock("don't want linting in this project", 0),
        ]),
      ).toEqual(["don't want linting in this project"]);
    });

    it("always_use_gitmoji", () => {
      expect(
        extractPreferences([userBlock("always use gitmoji for commits", 0)]),
      ).toEqual(["always use gitmoji for commits"]);
    });

    it("never_push_to_main", () => {
      expect(
        extractPreferences([userBlock("never push to main branch", 0)]),
      ).toEqual(["never push to main branch"]);
    });

    it("style_colon_functional", () => {
      expect(extractPreferences([userBlock("style: functional", 0)])).toEqual([
        "style: functional",
      ]);
    });

    it("please_use_typescript", () => {
      expect(
        extractPreferences([
          userBlock("please use TypeScript for new files", 0),
        ]),
      ).toEqual(["please use TypeScript for new files"]);
    });

    it("question_rejected", () => {
      expect(extractPreferences([userBlock("what time is it?", 0)])).toEqual(
        [],
      );
    });

    it("short_line_rejected", () => {
      expect(extractPreferences([userBlock("ok", 0)])).toEqual([]);
    });

    it("per_block_cap_one", () => {
      const prefs = extractPreferences([
        userBlock("I prefer tabs\nstyle: functional\nplease use TypeScript", 0),
      ]);
      expect(prefs).toHaveLength(1);
    });

    it("global_cap_ten", () => {
      // 11 user blocks, each with one preference → only 10 kept
      const blocks = Array.from({ length: 11 }, (_, i) =>
        userBlock(`always use tool_${i}`, i),
      );
      expect(extractPreferences(blocks)).toHaveLength(10);
    });

    it("extract_case_insensitive_dedup", () => {
      const prefs = extractPreferences([
        userBlock("I prefer Rust", 0),
        userBlock("i prefer rust", 1),
      ]);
      expect(prefs).toHaveLength(1);
      expect(prefs[0]).toBe("I prefer Rust");
    });

    it("non_user_blocks_ignored", () => {
      expect(
        extractPreferences([
          assistantBlock("I'll use tabs", 0),
          userBlock("I prefer tabs", 1),
        ]),
      ).toEqual(["I prefer tabs"]);
    });

    it("empty_blocks_returns_empty", () => {
      expect(extractPreferences([])).toEqual([]);
    });

    it("prefer_red", () => {
      expect(
        extractPreferences([
          userBlock("preferred approach is functional style", 0),
        ]),
      ).toEqual(["preferred approach is functional style"]);
    });

    it("preferring", () => {
      expect(
        extractPreferences([userBlock("preferring dark mode for all UIs", 0)]),
      ).toEqual(["preferring dark mode for all UIs"]);
    });
  });

  describe("dedup_preferences_against_goals", () => {
    it("dedup_no_overlap", () => {
      expect(
        dedupPreferencesAgainstGoals(["use tabs"], ["implement tabs"]),
      ).toEqual(["use tabs"]);
    });

    it("dedup_exact_overlap", () => {
      expect(dedupPreferencesAgainstGoals(["use tabs"], ["use tabs"])).toEqual(
        [],
      );
    });

    it("dedup_case_insensitive", () => {
      expect(dedupPreferencesAgainstGoals(["Use Tabs"], ["use tabs"])).toEqual(
        [],
      );
    });

    it("dedup_whitespace_insensitive", () => {
      expect(
        dedupPreferencesAgainstGoals(["  use tabs  "], ["use tabs"]),
      ).toEqual([]);
    });
  });
});
