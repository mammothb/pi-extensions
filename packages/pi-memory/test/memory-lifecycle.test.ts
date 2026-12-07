import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SummaryProvider } from "../src/lib/compact/summary-provider";
import { todayStr } from "../src/lib/memory/entries";
import {
  formatExitSummary,
  isTrivialSummary,
  shouldSummarize,
  writeExitSummary,
} from "../src/lib/memory/exit-summary";
import {
  formatHandoff,
  HANDOFF_LABEL,
  resetHandoffState,
  splitSummarySections,
  tailLines,
  writeHandoff,
} from "../src/lib/memory/handoff";
import { ensureStoreLayout, storePaths } from "../src/lib/memory/paths";
import { MemoryStore } from "../src/lib/memory/store";

let tmpDir: string;
let store: MemoryStore;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-lifecycle-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  const paths = storePaths(join(tmpDir, "memory"));
  ensureStoreLayout(paths);
  store = new MemoryStore(paths);
  resetHandoffState();
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

const SUMMARY = `# mm-cli 0.5.3
[Session Goal]
- Fix the login bug in auth.ts

[Files & Changes]
- Read: auth.ts
- Edited: auth.ts

[Commits]
- none.

[User Preferences]
- prefers pnpm

---

[user]
Fix the login bug in auth.ts (#0)
`;

/** A minimal message — the provider never looks at the content here. */
const msg = () =>
  ({
    role: "user",
    content: [{ type: "text", text: "hello" }],
    timestamp: 0,
  }) as unknown as Message;

const stubProvider = (summary: string): SummaryProvider => ({
  name: "stub",
  available: true,
  compile: () => ({
    summary,
    stats: {
      messagesIn: 2,
      blocksOut: 1,
      toolCalls: 0,
      toolResults: 0,
      tokenCount: 10,
    },
  }),
});

describe("splitSummarySections", () => {
  it("splits the provider's sections", () => {
    const sections = splitSummarySections(SUMMARY);
    expect(sections.get("Session Goal")).toBe("- Fix the login bug in auth.ts");
    expect(sections.get("Files & Changes")).toContain("Edited: auth.ts");
    expect(sections.has("user")).toBe(false);
  });
});

describe("the handoff", () => {
  it("renders the summary sections and the scratchpad", () => {
    const body = formatHandoff(
      { summary: SUMMARY, sessionId: "a1b2c3d4" },
      { scratchpad: ["Fix auth bug"], logTail: ["earlier note"] },
    );

    expect(body).toContain("## Session Handoff");
    expect(body).toContain("**Goals:**");
    expect(body).toContain("Fix the login bug in auth.ts");
    expect(body).toContain("**Files:**");
    expect(body).toContain("**Commits:**");
    expect(body).toContain("**Preferences:**");
    expect(body).toContain("prefers pnpm");
    expect(body).toContain("**Open scratchpad items:**");
    expect(body).toContain("- [ ] Fix auth bug");
    expect(body).toContain("**Recent daily log context:**");
    expect(body).toContain("earlier note");
  });

  it("writes a labelled block into today's daily log", async () => {
    await store.writeScratchpad(
      "<!-- 2026-12-06 10:00:00 [a1b2c3d4] -->\n- [ ] Fix auth bug",
    );

    const result = await writeHandoff(store, {
      summary: SUMMARY,
      sessionId: "a1b2c3d4",
      now: new Date(2026, 11, 6, 14, 30, 0),
      cutId: "cut-1",
    });

    expect(result).not.toBeNull();
    const raw = await store.readDaily("2026-12-06");
    const text = raw?.text ?? "";
    expect(text).toContain(`<!-- ${HANDOFF_LABEL} 2026-12-06 14:30:00 [`);
    expect(text).toContain("## Session Handoff");
    expect(text).toContain("Fix the login bug in auth.ts");
    expect(text).toContain("- [ ] Fix auth bug");
  });

  it("does not write the same cut twice", async () => {
    const input = {
      summary: SUMMARY,
      sessionId: "a1b2c3d4",
      now: new Date(2026, 11, 6, 14, 30, 0),
      cutId: "cut-1",
    };

    expect(await writeHandoff(store, input)).not.toBeNull();
    expect(await writeHandoff(store, input)).toBeNull();

    const raw = await store.readDaily("2026-12-06");
    const handoffs = (raw?.text ?? "").split("## Session Handoff").length - 1;
    expect(handoffs).toBe(1);
  });

  it("writes a different cut again", async () => {
    const base = {
      summary: SUMMARY,
      sessionId: "a1b2c3d4",
      now: new Date(2026, 11, 6, 14, 30, 0),
    };
    expect(
      await writeHandoff(store, { ...base, cutId: "cut-1" }),
    ).not.toBeNull();
    expect(
      await writeHandoff(store, { ...base, cutId: "cut-2" }),
    ).not.toBeNull();
  });

  it("carries the tail of today's log", async () => {
    await store.appendDaily("first note");
    await store.appendDaily("second note");

    const today = todayStr();
    await writeHandoff(store, {
      summary: SUMMARY,
      sessionId: "a1b2c3d4",
      now: new Date(),
      logLines: 2,
      cutId: "cut-1",
    });

    const raw = await store.readDaily(today);
    expect(raw?.text).toContain("second note");
  });
});

describe("tailLines", () => {
  it("keeps the last lines without the trailing blanks", () => {
    expect(tailLines("a\nb\nc\n\n", 2)).toEqual(["b", "c"]);
    expect(tailLines("a", 0)).toEqual([]);
  });
});

describe("the exit summary", () => {
  it("writes a session summary block", async () => {
    const result = await writeExitSummary(store, stubProvider(SUMMARY), {
      messages: [msg(), msg(), msg(), msg()],
      sessionId: "a1b2c3d4",
      now: new Date(2026, 11, 6, 16, 0, 0),
    });

    expect(result).not.toBeNull();
    const raw = await store.readDaily("2026-12-06");
    expect(raw?.text).toContain("## Session Summary");
    expect(raw?.text).toContain("Fix the login bug in auth.ts");
  });

  it("skips a session that was too short to summarize", async () => {
    const result = await writeExitSummary(store, stubProvider(SUMMARY), {
      messages: [msg(), msg()],
      sessionId: "a1b2c3d4",
      now: new Date(2026, 11, 6, 16, 0, 0),
    });
    expect(result).toBeNull();
    expect(await store.readDaily("2026-12-06")).toBeNull();
  });

  it("skips a summary that says nothing", async () => {
    const empty = `# mm-cli 0.5.3
[Session Goal]
- None.

[Files & Changes]
- None.

[Commits]
- None.

[User Preferences]
- None.
`;
    const result = await writeExitSummary(store, stubProvider(empty), {
      messages: [],
      sessionId: "a1b2c3d4",
      now: new Date(2026, 11, 6, 16, 0, 0),
    });

    expect(result).toBeNull();
    expect(await store.readDaily("2026-12-06")).toBeNull();
  });

  it("skips when the provider is unavailable", async () => {
    const unavailable: SummaryProvider = {
      name: "unavailable",
      available: false,
      compile: () => {
        throw new Error("nope");
      },
    };
    const result = await writeExitSummary(store, unavailable, {
      messages: [],
      sessionId: "a1b2c3d4",
    });
    expect(result).toBeNull();
  });

  it("skips when the provider fails", async () => {
    const failing: SummaryProvider = {
      name: "failing",
      available: true,
      compile: () => {
        throw new Error("boom");
      },
    };
    const result = await writeExitSummary(store, failing, {
      messages: [],
      sessionId: "a1b2c3d4",
    });
    expect(result).toBeNull();
  });

  it("skips a summary that took longer than the budget", async () => {
    const slow: SummaryProvider = {
      name: "slow",
      available: true,
      compile: () => {
        const until = Date.now() + 30;
        while (Date.now() < until) {
          // burn a little time
        }
        return {
          summary: SUMMARY,
          stats: {
            messagesIn: 2,
            blocksOut: 1,
            toolCalls: 0,
            toolResults: 0,
            tokenCount: 10,
          },
        };
      },
    };
    const result = await writeExitSummary(store, slow, {
      messages: [],
      sessionId: "a1b2c3d4",
      timeoutMs: 0,
    });
    expect(result).toBeNull();
  });
});

describe("isTrivialSummary", () => {
  it("rejects an all-None summary", () => {
    expect(isTrivialSummary("[Session Goal]\n- None.\n")).toBe(true);
    expect(isTrivialSummary("[Session Goal]\n\n[Files & Changes]\n")).toBe(
      true,
    );
    expect(isTrivialSummary("")).toBe(true);
  });

  it("accepts a summary with content", () => {
    expect(isTrivialSummary("[Session Goal]\n- Did a thing\n")).toBe(false);
  });
});

describe("formatExitSummary", () => {
  it("skips the empty sections", () => {
    const body = formatExitSummary(SUMMARY);
    expect(body).toContain("**Session Goal:**");
    expect(body).not.toContain("**Commits:**");
  });
});

describe("shouldSummarize", () => {
  it("summarizes a clean quit", () => {
    expect(shouldSummarize("quit", false)).toBe(true);
  });

  it("skips the transitions unless configured", () => {
    for (const reason of ["reload", "new", "resume", "fork"]) {
      expect(shouldSummarize(reason, false)).toBe(false);
      expect(shouldSummarize(reason, true)).toBe(true);
    }
  });
});
