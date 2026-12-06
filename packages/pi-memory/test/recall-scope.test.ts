import { describe, expect, it } from "vitest";
import {
  normalizeBranchScope,
  normalizeRecallScope,
  parseRecallScope,
} from "../src/lib/recall/recall-scope";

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

  it("rejects an unknown scope", () => {
    expect(() => parseRecallScope("license scope:bogus")).toThrow(
      /Unknown scope/,
    );
  });
});
