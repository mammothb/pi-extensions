import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createBeforeCompactHook } from "../src/before-compact";
import { MmBinaryNotFoundError } from "../src/lib/compact/binary";
import type { SummaryProvider } from "../src/lib/compact/summary-provider";

/**
 * Graceful degradation: when no summary provider is available (the `mm`
 * binary is missing), the compaction hook must not break the session.
 *
 *  - explicit `/mm-compact`  → notify + cancel (never silently compact
 *    differently than the user asked for)
 *  - automatic compaction     → fall back to pi core's own compaction
 */

let tmpDir: string;
let CONFIG_PATH: string;
let originalMmPath: string | undefined;

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "mm-degrade-test-"));
  CONFIG_PATH = join(tmpDir, "pi-memory.json");
  process.env.PI_MEMORY_CONFIG_PATH = CONFIG_PATH;
  originalMmPath = process.env.MM_CLI_PATH;
});

afterAll(() => {
  delete process.env.PI_MEMORY_CONFIG_PATH;
  if (originalMmPath === undefined) {
    delete process.env.MM_CLI_PATH;
  } else {
    process.env.MM_CLI_PATH = originalMmPath;
  }
  rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  // Point at a binary that does not exist → provider unavailable.
  process.env.MM_CLI_PATH = join(tmpDir, "definitely-missing-mm");
  writeFileSync(CONFIG_PATH, JSON.stringify({ debug: false }));
});

afterEach(() => {
  if (originalMmPath === undefined) {
    delete process.env.MM_CLI_PATH;
  } else {
    process.env.MM_CLI_PATH = originalMmPath;
  }
});

function createMockPi() {
  let beforeHandler: ((event: any, ctx: any) => any) | undefined;
  const notifyCalls: Array<{ msg: string; level: string }> = [];
  const ctx = {
    hasUI: true,
    ui: {
      notify: (msg: string, level: string) => {
        notifyCalls.push({ msg, level });
      },
    },
  };
  return {
    pi: {
      on: (eventName: string, h: (e: any, c: any) => any) => {
        if (eventName === "session_before_compact") {
          beforeHandler = h;
        }
      },
      sendUserMessage: () => {},
    } as any,
    invokeBefore: (event: any) => beforeHandler!(event, ctx),
    notifyCalls,
  };
}

const msg = (id: string, role: "user" | "assistant" | "toolResult") => ({
  id,
  type: "message",
  message: { role, content: "x" },
});

const entries = [
  msg("m1", "user"),
  msg("m2", "assistant"),
  msg("m3", "assistant"),
  msg("m4", "assistant"),
];

const makeEvent = (
  customInstructions?: string,
  eventContext: Record<string, unknown> = {},
) => ({
  type: "session_before_compact",
  customInstructions,
  branchEntries: entries,
  preparation: {
    previousSummary: undefined,
    fileOps: { read: [], written: [], edited: [] },
    tokensBefore: 1000,
  },
  signal: new AbortController().signal,
  ...eventContext,
});

describe("degradation without a summary provider", () => {
  it("cancels an explicit /mm-compact and explains why", async () => {
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify({ debug: false, overrideDefaultCompaction: false }),
    );
    const { pi, invokeBefore, notifyCalls } = createMockPi();
    const hook = createBeforeCompactHook();
    hook.register(pi);

    const result = await invokeBefore(makeEvent("__mm_compact__"));

    expect(result).toEqual({ cancel: true });
    // The hook does not notify on this path — the /mm-compact command
    // handler reports the recorded failure to the user.
    expect(notifyCalls).toHaveLength(0);
    expect(hook.getLastFailure()).toMatch(/mm not found/i);
  });

  it("falls back to pi core compaction on the automatic path", async () => {
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify({ debug: false, overrideDefaultCompaction: true }),
    );
    const { pi, invokeBefore, notifyCalls } = createMockPi();
    const hook = createBeforeCompactHook();
    hook.register(pi);

    const result = await invokeBefore(
      makeEvent(undefined, { reason: "overflow", willRetry: true }),
    );

    // undefined → pi core performs the compaction
    expect(result).toBeUndefined();
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]!.msg).toMatch(/mm not found/i);
    expect(hook.getLastFailure()).toMatch(/mm not found/i);
  });

  it("falls back to pi core on a threshold compaction too", async () => {
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify({ debug: false, overrideDefaultCompaction: true }),
    );
    const { pi, invokeBefore, notifyCalls } = createMockPi();
    const hook = createBeforeCompactHook();
    hook.register(pi);

    // A threshold compaction is not retried, so it must still fall back to
    // pi core — otherwise a missing binary blocks every automatic compaction.
    const result = await invokeBefore(
      makeEvent(undefined, { reason: "threshold", willRetry: false }),
    );

    expect(result).toBeUndefined();
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]!.msg).toMatch(/mm not found/i);
    expect(hook.getLastFailure()).toMatch(/mm not found/i);
  });

  it("clears the recorded failure when a later attempt succeeds", async () => {
    // A stubbed provider: the first attempt behaves like a missing binary,
    // the second one succeeds. No installed `mm` required, so the assertions
    // always run — in CI as well.
    let call = 0;
    const stub: SummaryProvider = {
      name: "stub",
      available: true,
      compile: () => {
        call += 1;
        if (call === 1) {
          throw new MmBinaryNotFoundError("mm not found — stubbed failure");
        }
        return {
          summary: "[Session Goal]\n- recovered",
          stats: {
            messagesIn: 1,
            blocksOut: 1,
            toolCalls: 0,
            toolResults: 0,
            tokenCount: 3,
          },
        };
      },
    };

    const { pi, invokeBefore } = createMockPi();
    const hook = createBeforeCompactHook({ provider: stub });
    hook.register(pi);

    // First attempt: provider unavailable → failure recorded, attempt cancelled.
    const first = await invokeBefore(makeEvent("__mm_compact__"));
    expect(first).toEqual({ cancel: true });
    expect(hook.getLastFailure()).toMatch(/stubbed failure/i);

    // Second attempt: provider works → the stale failure is cleared and the
    // compaction goes through.
    const second = await invokeBefore(makeEvent("__mm_compact__"));
    expect(hook.getLastFailure()).toBeNull();
    expect(second).toBeDefined();
    expect(second.compaction).toBeDefined();
    expect(second.compaction.summary).toContain("recovered");
  });
});
