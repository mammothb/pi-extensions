import { describe, expect, it } from "vitest";
import { countTokens } from "../../src/lib/compact/pipeline/stats";

/** Port of `crates/mm-cli/src/pipeline/stats.rs` tests. */
describe("pipeline/stats.rs", () => {
  it("empty_string", () => {
    expect(countTokens("")).toBe(0);
  });

  it("single_word", () => {
    expect(countTokens("hello")).toBe(1);
  });

  it("two_words", () => {
    expect(countTokens("hello world")).toBe(2);
  });

  it("code_snippet", () => {
    // fn=1, main=1, (=1, )=1, {=1, }=1 → 6
    expect(countTokens("fn main() { }")).toBe(6);
  });

  it("digits_grouped", () => {
    // 123=1, 456=1 → 2
    expect(countTokens("123 456")).toBe(2);
  });

  it("mixed_text_and_digits", () => {
    // fix=1, bug=1, #=1, 42=1 → 4
    expect(countTokens("fix bug #42")).toBe(4);
  });

  it("only_whitespace", () => {
    expect(countTokens("   \n\t  ")).toBe(0);
  });

  it("unicode_accented_chars_split", () => {
    // [a-zA-Z]+ is ASCII-only. "café résumé" →
    // caf + é + r + é + sum + é → 6 non-whitespace tokens
    expect(countTokens("café résumé")).toBe(6);
  });

  it("symbols_only", () => {
    expect(countTokens("!@#$")).toBe(4);
  });

  it("dots_and_slashes", () => {
    // src=1, /=1, main=1, .=1, rs=1 → 5
    expect(countTokens("src/main.rs")).toBe(5);
  });

  it("newlines_counted_as_whitespace", () => {
    expect(countTokens("hello\nworld")).toBe(2);
  });

  it("json_like_text", () => {
    // file_path: src/main.rs → 9 tokens
    expect(countTokens("file_path: src/main.rs")).toBe(9);
  });
});
