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
import { resolveMmBinary } from "../src/lib/compact/binary";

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
  it("cancels an explicit /mm-compact and explains why", () => {
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify({ debug: false, overrideDefaultCompaction: false }),
    );
    const { pi, invokeBefore, notifyCalls } = createMockPi();
    const hook = createBeforeCompactHook();
    hook.register(pi);

    const result = invokeBefore(makeEvent("__mm_compact__"));

    expect(result).toEqual({ cancel: true });
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]!.level).toBe("warning");
    expect(notifyCalls[0]!.msg).toMatch(/mm not found/i);
    expect(hook.getLastFailure()).toMatch(/mm not found/i);
  });

  it("falls back to pi core compaction on the automatic path", () => {
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify({ debug: false, overrideDefaultCompaction: true }),
    );
    const { pi, invokeBefore, notifyCalls } = createMockPi();
    const hook = createBeforeCompactHook();
    hook.register(pi);

    const result = invokeBefore(
      makeEvent(undefined, { reason: "overflow", willRetry: true }),
    );

    // undefined → pi core performs the compaction
    expect(result).toBeUndefined();
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]!.msg).toMatch(/mm not found/i);
    expect(hook.getLastFailure()).toMatch(/mm not found/i);
  });

  it("clears the recorded failure on the next attempt", () => {
    const real = resolveMmBinary({
      env: { ...process.env, MM_CLI_PATH: undefined },
      platform: process.platform,
    });
    if (!real) {
      console.warn("no mm binary available — skipping failure-reset test");
      return;
    }
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify({ debug: false, overrideDefaultCompaction: false }),
    );
    const { pi, invokeBefore } = createMockPi();
    const hook = createBeforeCompactHook();
    hook.register(pi);

    invokeBefore(makeEvent("__mm_compact__"));
    expect(hook.getLastFailure()).not.toBeNull();

    process.env.MM_CLI_PATH = real;
    const result = invokeBefore(makeEvent("__mm_compact__"));

    expect(hook.getLastFailure()).toBeNull();
    expect(result).toBeDefined();
    expect(result.compaction).toBeDefined();
  });
});
