import { describe, expect, it } from "vitest";
import {
  normalizeBranchScope,
  normalizeRecallScope,
  parseRecallScope,
  sessionContinuationPrompt,
} from "../src/lib/recall/recall-scope";
import { parseArchiveScope } from "../src/lib/recall/scope";

describe("normalizeRecallScope", () => {
  it("defaults to the current session", () => {
    expect(normalizeRecallScope()).toBe("session");
    expect(normalizeRecallScope("session")).toBe("session");
    expect(normalizeRecallScope("unknown")).toBe("session");
    expect(normalizeRecallScope(123)).toBe("session");
  });

  it("accepts the archive scopes", () => {
    expect(normalizeRecallScope("project")).toBe("project");
    expect(normalizeRecallScope("all")).toBe("all");
    expect(normalizeRecallScope("ALL")).toBe("all");
    expect(normalizeRecallScope("range")).toBe("range");
  });
});

describe("normalizeBranchScope", () => {
  it("defaults to the active lineage", () => {
    expect(normalizeBranchScope()).toBe("lineage");
    expect(normalizeBranchScope("lineage")).toBe("lineage");
    expect(normalizeBranchScope("nonsense")).toBe("lineage");
  });

  it("accepts all", () => {
    expect(normalizeBranchScope("all")).toBe("all");
    expect(normalizeBranchScope("ALL")).toBe("all");
  });
});

describe("sessionContinuationPrompt", () => {
  it("carries the next page and the branch scope", () => {
    expect(sessionContinuationPrompt("redis", "all", 1)).toBe(
      "/mm-recall redis branches:all page:2",
    );
    expect(sessionContinuationPrompt("redis", "lineage", 3)).toBe(
      "/mm-recall redis branches:lineage page:4",
    );
  });

  it("parses back to the same query, branches and page", () => {
    const prompt = sessionContinuationPrompt("auth middleware", "all", 2);
    const parsed = parseRecallScope(prompt.replace("/mm-recall ", ""));
    expect(parsed.branches).toBe("all");
    expect(parsed.text).toBe("auth middleware page:3");
    const page = /\bpage:(\d+)\b/i.exec(parsed.text)?.[1];
    expect(page).toBe("3");
    expect(parsed.text.replace(/\bpage:\d+\b/i, "").trim()).toBe(
      "auth middleware",
    );
  });
});

describe("parseRecallScope", () => {
  it("removes the scope token from the command text", () => {
    expect(parseRecallScope("license scope:all page:2")).toEqual({
      scope: "all",
      from: undefined,
      to: undefined,
      branches: "lineage",
      text: "license page:2",
    });
  });

  it("defaults to the current session when no scope token is present", () => {
    expect(parseRecallScope("license page:2")).toEqual({
      scope: "session",
      from: undefined,
      to: undefined,
      branches: "lineage",
      text: "license page:2",
    });
  });

  it("parses a date range", () => {
    const parsed = parseRecallScope(
      "redis scope:range:2026-06-01..2026-06-30 page:2",
    );
    expect(parsed.scope).toBe("range");
    expect(parsed.from).toBe("2026-06-01");
    expect(parsed.to).toBe("2026-06-30");
    expect(parsed.text).toBe("redis page:2");
  });

  it("parses the branch scope", () => {
    const parsed = parseRecallScope("license scope:session branches:all");
    expect(parsed.scope).toBe("session");
    expect(parsed.branches).toBe("all");
    expect(parsed.text).toBe("license");
  });

  it("treats the legacy scope:lineage as the current session", () => {
    const parsed = parseRecallScope("license scope:lineage");
    expect(parsed.scope).toBe("session");
    expect(parsed.text).toBe("license");
  });

  it("accepts the legacy scope:lineage as the current session", () => {
    // The tool took "lineage" before the branch axis was split off; scripts
    // that still send it must keep working.
    expect(parseArchiveScope("lineage")).toEqual({ kind: "session" });
    expect(parseArchiveScope("LINEAGE")).toEqual({ kind: "session" });
  });

  it("still rejects an unknown scope", () => {
    expect(() => parseArchiveScope("bogus")).toThrow(/Unknown scope/);
  });

  it("rejects a range with more than two endpoints", () => {
    // The third endpoint would be dropped silently, and the range would
    // quietly mean something else.
    expect(() =>
      parseArchiveScope("range:2026-06-01..2026-06-30..2026-07-31"),
    ).toThrow(/Unknown scope/);
    expect(() => parseArchiveScope("range:2026-06-01..")).toThrow(
      /Unknown scope/,
    );
    expect(() => parseArchiveScope("range:..2026-06-30")).toThrow(
      /Unknown scope/,
    );
  });

  it("accepts a two-endpoint range", () => {
    expect(parseArchiveScope("range:2026-06-01..2026-06-30")).toEqual({
      kind: "range",
      from: "2026-06-01",
      to: "2026-06-30",
    });
  });

  it("rejects an unknown scope", () => {
    expect(() => parseRecallScope("license scope:bogus")).toThrow(
      /Unknown scope/,
    );
  });
});
