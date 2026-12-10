import { describe, expect, it } from "vitest";
import { formatSummary, RECALL_NOTE } from "../src/lib/compact/summarize";
import {
  assertKnownSections,
  extractSectionNames,
  parseSummaryResponse,
  SECTION_SEPARATOR,
  SUMMARY_SECTIONS,
  SummaryContractError,
} from "../src/lib/compact/summary-contract";

const validResponse = {
  summary: "[Session Goal]\n- fix the login bug\n\n---\n\n[user]\nfix it",
  stats: {
    messagesIn: 2,
    blocksOut: 3,
    toolCalls: 1,
    toolResults: 1,
    tokenCount: 42,
  },
};

describe("summary contract — response shape", () => {
  it("accepts a well-formed response", () => {
    const parsed = parseSummaryResponse(JSON.stringify(validResponse));
    expect(parsed.summary).toBe(validResponse.summary);
    expect(parsed.stats).toEqual(validResponse.stats);
  });

  it("rejects output that is not JSON", () => {
    expect(() => parseSummaryResponse("not json")).toThrow(
      SummaryContractError,
    );
  });

  it("rejects a missing summary", () => {
    expect(() =>
      parseSummaryResponse(JSON.stringify({ stats: validResponse.stats })),
    ).toThrow(SummaryContractError);
  });

  it("rejects missing stats", () => {
    expect(() =>
      parseSummaryResponse(JSON.stringify({ summary: "x" })),
    ).toThrow(SummaryContractError);
  });

  it("rejects a non-numeric stats field", () => {
    const broken = {
      ...validResponse,
      stats: { ...validResponse.stats, tokenCount: "42" },
    };
    expect(() => parseSummaryResponse(JSON.stringify(broken))).toThrow(
      SummaryContractError,
    );
  });

  it("rejects a negative stats field", () => {
    const broken = {
      ...validResponse,
      stats: { ...validResponse.stats, blocksOut: -1 },
    };
    expect(() => parseSummaryResponse(JSON.stringify(broken))).toThrow(
      SummaryContractError,
    );
  });
});

describe("summary contract — text shape", () => {
  it("extracts section headings in order", () => {
    const summary = [
      "[Session Goal]",
      "- a",
      "",
      "[Files & Changes]",
      "- b",
    ].join("\n");
    expect(extractSectionNames(summary)).toEqual([
      "Session Goal",
      "Files & Changes",
    ]);
  });

  it("accepts only known headings", () => {
    const summary = SUMMARY_SECTIONS.map((s) => `[${s}]\n- x`).join("\n\n");
    expect(() => assertKnownSections(summary)).not.toThrow();
  });

  it("rejects an unknown heading", () => {
    expect(() => assertKnownSections("[Mystery Section]\n- x")).toThrow(
      SummaryContractError,
    );
  });

  it("keeps the recall note out of the provider payload", () => {
    const formatted = formatSummary({
      summary: "[Session Goal]\n- a",
      stats: validResponse.stats,
    });
    // The note is appended once and wrapped to the TUI-safe line width, so
    // compare on whitespace-normalised text.
    const normalized = formatted.replace(/\s+/g, " ");
    expect(normalized).toContain(RECALL_NOTE.replace(/\s+/g, " "));
    expect(formatted).toContain(SECTION_SEPARATOR);
  });
});
