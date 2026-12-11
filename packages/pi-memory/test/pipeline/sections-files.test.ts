import { describe, expect, it } from "vitest";
import {
  extractFiles,
  extractPath,
  longestCommonDirPrefix,
} from "../../src/lib/compact/pipeline/sections/files";
import { toolCall, userBlock } from "./helpers";

/** Port of `crates/mm-cli/src/pipeline/sections/files.rs` tests. */
describe("pipeline/sections/files.rs", () => {
  describe("extract_path", () => {
    it.each([
      ["path", { path: "src/main.rs" }, "src/main.rs"],
      ["file_path", { file_path: "src/lib.rs" }, "src/lib.rs"],
      ["filePath", { filePath: "src/mod.rs" }, "src/mod.rs"],
      ["file", { file: "src/util.rs" }, "src/util.rs"],
    ])("path_key_extraction: %s", (_name, args, expected) => {
      expect(extractPath(args)).toBe(expected);
    });

    it("extract_path_returns_none_for_unknown_keys", () => {
      expect(extractPath({ query: "foo" })).toBeUndefined();
    });

    it("extract_path_returns_none_for_empty_string", () => {
      expect(extractPath({ file_path: "" })).toBeUndefined();
    });

    it("extract_path_returns_none_for_non_object", () => {
      expect(extractPath("nope")).toBeUndefined();
    });
  });

  describe("longest_common_dir_prefix", () => {
    it("common_prefix_two_absolute_paths", () => {
      expect(
        longestCommonDirPrefix([
          "/home/user/project/src/a.rs",
          "/home/user/project/src/b.rs",
        ]),
      ).toBe("/home/user/project/src/");
    });

    it("common_prefix_single_path_returns_empty", () => {
      expect(longestCommonDirPrefix(["/home/user/project/src/a.rs"])).toBe("");
    });

    it("common_prefix_only_root_shared_returns_empty", () => {
      expect(longestCommonDirPrefix(["/a/foo.rs", "/b/bar.rs"])).toBe("");
    });

    it("common_prefix_no_absolute_paths_returns_empty", () => {
      expect(longestCommonDirPrefix(["src/a.rs", "src/b.rs"])).toBe("");
    });

    it("common_prefix_divergent_at_root", () => {
      expect(longestCommonDirPrefix(["/a/b/c.txt", "/x/y/z.txt"])).toBe("");
    });
  });

  describe("extract_files", () => {
    it("read_tool_classified_as_read", () => {
      const fa = extractFiles([
        toolCall("Read", { file_path: "src/main.rs" }, 0),
      ]);
      expect(fa.read).toEqual(["src/main.rs"]);
      expect(fa.modified).toEqual([]);
      expect(fa.created).toEqual([]);
    });

    it("edit_tool_classified_as_modified", () => {
      const fa = extractFiles([
        toolCall("Edit", { file_path: "src/lib.rs" }, 0),
      ]);
      expect(fa.modified).toEqual(["src/lib.rs"]);
      expect(fa.read).toEqual([]);
      expect(fa.created).toEqual([]);
    });

    it("write_tool_classified_as_modified_and_created", () => {
      const fa = extractFiles([toolCall("Write", { path: "new.rs" }, 0)]);
      expect(fa.modified).toEqual(["new.rs"]);
      expect(fa.created).toEqual(["new.rs"]);
      expect(fa.read).toEqual([]);
    });

    it("multi_edit_claude_code_tool", () => {
      const fa = extractFiles([
        toolCall("MultiEdit", { file_path: "src/main.rs" }, 0),
      ]);
      expect(fa.modified).toEqual(["src/main.rs"]);
      expect(fa.read).toEqual([]);
      expect(fa.created).toEqual([]);
    });

    it("anthropic_api_tools", () => {
      const fa = extractFiles([
        toolCall("read_file", { file_path: "a.rs" }, 0),
        toolCall("edit_file", { file_path: "b.rs" }, 1),
        toolCall("write_file", { file_path: "c.rs" }, 2),
      ]);
      expect(fa.read).toEqual(["a.rs"]);
      expect(fa.modified).toEqual(["b.rs", "c.rs"]);
      expect(fa.created).toEqual(["c.rs"]);
    });

    it("view_tool_classified_as_read", () => {
      const fa = extractFiles([
        toolCall("View", { file_path: "README.md" }, 0),
      ]);
      expect(fa.read).toEqual(["README.md"]);
      expect(fa.modified).toEqual([]);
    });

    it("unknown_tool_ignored", () => {
      const fa = extractFiles([toolCall("Bash", { command: "ls" }, 0)]);
      expect(fa.read).toEqual([]);
      expect(fa.modified).toEqual([]);
      expect(fa.created).toEqual([]);
    });

    it("no_file_path_ignored", () => {
      const fa = extractFiles([toolCall("Read", { query: "foo" }, 0)]);
      expect(fa.read).toEqual([]);
    });

    it("duplicate_paths_deduplicated", () => {
      const fa = extractFiles([
        toolCall("Read", { file_path: "a.rs" }, 0),
        toolCall("Read", { file_path: "a.rs" }, 1),
      ]);
      expect(fa.read).toEqual(["a.rs"]);
    });

    it("common_prefix_stripped", () => {
      const fa = extractFiles([
        toolCall("Read", { file_path: "/home/user/project/src/a.rs" }, 0),
        toolCall("Read", { file_path: "/home/user/project/src/b.rs" }, 1),
      ]);
      expect(fa.read).toEqual(["a.rs", "b.rs"]);
    });

    it("common_prefix_applied_across_categories", () => {
      const fa = extractFiles([
        toolCall("Read", { file_path: "/proj/src/read.rs" }, 0),
        toolCall("Edit", { file_path: "/proj/src/edit.rs" }, 1),
        toolCall("Write", { file_path: "/proj/src/write.rs" }, 2),
      ]);
      expect(fa.read).toEqual(["read.rs"]);
      expect(fa.modified).toEqual(["edit.rs", "write.rs"]);
      expect(fa.created).toEqual(["write.rs"]);
    });

    it("non_tool_call_blocks_ignored", () => {
      const fa = extractFiles([
        userBlock("read src/main.rs please", 0),
        toolCall("Read", { file_path: "src/main.rs" }, 1),
      ]);
      expect(fa.read).toEqual(["src/main.rs"]);
    });

    it("lower_case_tool_names", () => {
      const fa = extractFiles([
        toolCall("read", { file_path: "a.rs" }, 0),
        toolCall("edit", { file_path: "b.rs" }, 1),
        toolCall("write", { file_path: "c.rs" }, 2),
      ]);
      expect(fa.read).toEqual(["a.rs"]);
      expect(fa.modified).toEqual(["b.rs", "c.rs"]);
      expect(fa.created).toEqual(["c.rs"]);
    });

    it("results_sorted_alphabetically", () => {
      const fa = extractFiles([
        toolCall("Read", { file_path: "c.rs" }, 0),
        toolCall("Read", { file_path: "a.rs" }, 1),
        toolCall("Read", { file_path: "b.rs" }, 2),
      ]);
      expect(fa.read).toEqual(["a.rs", "b.rs", "c.rs"]);
    });

    it("empty_blocks_returns_empty", () => {
      const fa = extractFiles([]);
      expect(fa.read).toEqual([]);
      expect(fa.modified).toEqual([]);
      expect(fa.created).toEqual([]);
    });

    it("mixed_case_tool_names", () => {
      const fa = extractFiles([
        toolCall("READ", { file_path: "a.rs" }, 0),
        toolCall("EDIT", { file_path: "b.rs" }, 1),
        toolCall("WRITE", { file_path: "c.rs" }, 2),
      ]);
      expect(fa.read).toEqual(["a.rs"]);
      expect(fa.modified).toEqual(["b.rs", "c.rs"]);
      expect(fa.created).toEqual(["c.rs"]);
    });
  });
});
