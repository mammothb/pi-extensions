import { describe, expect, it } from "vitest";
import { safeRegex } from "../src/lib/search/bm25";

/**
 * The regex guard.
 *
 * A pattern that can blow up is not compiled: it falls back to a literal
 * match. The search budget cannot be the backstop here — a running regex
 * cannot be interrupted, so the pattern has to be rejected before it runs.
 */

describe("safeRegex", () => {
  it("compiles an ordinary pattern", () => {
    expect(safeRegex("colou?r").test("color")).toBe(true);
    expect(safeRegex("auth").test("the auth middleware")).toBe(true);
  });

  it("keeps a quantified alternation with distinct branches as a regex", () => {
    expect(safeRegex("(cat|dog)+").test("catdog")).toBe(true);
    expect(safeRegex("(cat|dog)+").test("dogcat")).toBe(true);
  });

  it("rejects a nested unbounded quantifier", () => {
    // (a+)+ explodes on "aaaa...a!" — 34 characters take over a second.
    const haystack = `${"a".repeat(34)}!`;
    const started = Date.now();
    expect(safeRegex("(a+)+").test(haystack)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("rejects a quantified alternation with overlapping branches", () => {
    // (a|aa)+ is the same trap in a different shape: the engine can split
    // the input between the branches in exponentially many ways.
    const haystack = `${"a".repeat(34)}!`;
    const started = Date.now();
    expect(safeRegex("(a|aa)+$").test(haystack)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("rejects a quantified alternation with an empty branch", () => {
    expect(safeRegex("(a|)+").test("aaa")).toBe(false);
  });

  it("falls back to a literal match for a rejected pattern", () => {
    // The literal text still matches itself — the fallback is a plain
    // substring search, not a broken pattern.
    expect(safeRegex("(a|aa)+$").test("(a|aa)+$")).toBe(true);
  });

  it("falls back to a literal for an invalid pattern", () => {
    expect(safeRegex("(unclosed").test("(unclosed")).toBe(true);
  });
});
