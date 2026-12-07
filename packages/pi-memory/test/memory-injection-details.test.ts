import { describe, expect, it } from "vitest";
import { selectEntries } from "../src/lib/memory/context";
import { formatStamp, sessionToken } from "../src/lib/memory/entries";
import {
  contentWithoutLifecycleBlocks,
  LIFECYCLE_LABELS,
} from "../src/lib/memory/handoff";
import type { Entry } from "../src/lib/memory/types";

/**
 * The injection and formatting details that decide what the model sees.
 */

const entry = (
  id: string,
  text: string,
  curation: Entry["curation"] = "normal",
): Entry => ({
  id,
  docId: id.slice(-8),
  kind: "long_term",
  date: "2026-12-06",
  stamp: null,
  label: null,
  superseded: false,
  supersededBy: null,
  supersedes: null,
  createdAt: null,
  sessionId: null,
  text,
  curation,
  source: `/tmp/${id}.md`,
  line: 1,
});

describe("sessionToken", () => {
  it("always produces eight characters", () => {
    expect(sessionToken("abc")).toHaveLength(8);
    expect(sessionToken("abc")).toMatch(/^[0-9a-z]{8}$/);
    expect(sessionToken("a1b2c3d4e5")).toHaveLength(8);
    expect(sessionToken("a1b2c3d4e5")).toBe("a1b2c3d4");
    expect(sessionToken()).toHaveLength(8);
  });

  it("keeps a short id recognisable", () => {
    expect(sessionToken("abc").startsWith("abc")).toBe(true);
  });
});

describe("contentWithoutLifecycleBlocks", () => {
  it("drops the lifecycle blocks the stamp parser labels", () => {
    const stamp = formatStamp(new Date(), "a1b2c3d4", "HANDOFF");
    expect(LIFECYCLE_LABELS).toContain("HANDOFF");

    const kept = contentWithoutLifecycleBlocks([
      { stamp: null, text: "an ordinary note" },
      { stamp, text: "## Session Handoff\n**Goals:**\n- fix the bug" },
    ]);
    expect(kept).toContain("an ordinary note");
    expect(kept).not.toContain("Session Handoff");
  });

  it("drops a session block too", () => {
    const stamp = formatStamp(new Date(), "a1b2c3d4", "SESSION");
    const kept = contentWithoutLifecycleBlocks([
      { stamp, text: "## Session Summary" },
    ]);
    expect(kept).toBe("");
  });

  it("keeps a block whose label is not a lifecycle one", () => {
    const stamp = formatStamp(new Date(), "a1b2c3d4", "NOTE");
    const kept = contentWithoutLifecycleBlocks([
      { stamp, text: "an ordinary note" },
    ]);
    expect(kept).toContain("an ordinary note");
  });
});

describe("selectEntries", () => {
  const entries = [
    entry("2026-12-01T10-00-00-000-aaaaaaaa", "oldest entry"),
    entry("2026-12-02T10-00-00-000-bbbbbbbb", "middle entry"),
    entry("2026-12-03T10-00-00-000-cccccccc", "newest entry"),
  ];

  const budget = (maxChars: number, truncate: "start" | "end" | "middle") => ({
    maxChars,
    maxLines: 100,
    truncate,
  });

  it("keeps the head when the section truncates at the start", () => {
    const selected = selectEntries(entries, budget(30, "start"), (e) => e.text);
    expect(selected[0]?.text).toBe("oldest entry");
  });

  it("keeps the tail when the section truncates at the end", () => {
    const selected = selectEntries(entries, budget(30, "end"), (e) => e.text);
    expect(selected[selected.length - 1]?.text).toBe("newest entry");
  });

  it("keeps both ends when the section truncates in the middle", () => {
    const selected = selectEntries(
      entries,
      budget(34, "middle"),
      (e) => e.text,
    );
    expect(selected.map((e) => e.text)).toEqual([
      "oldest entry",
      "newest entry",
    ]);
  });
});
