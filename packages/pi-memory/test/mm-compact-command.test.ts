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
import { registerBeforeCompactHook } from "../src/before-compact";
import { registerMmCompactCommand } from "../src/mm-compact";

/**
 * The `/mm-compact` command must only report a failure that belongs to the
 * current attempt. pi can reject a compaction ("Already compacted", "Nothing
 * to compact") before the `session_before_compact` hook runs, so a failure
 * stored by an earlier attempt must not be shown for the new one.
 */

let tmpDir: string;
let CONFIG_PATH: string;
let originalMmPath: string | undefined;

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "mm-cmd-test-"));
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
  process.env.MM_CLI_PATH = join(tmpDir, "definitely-missing-mm");
  writeFileSync(
    CONFIG_PATH,
    JSON.stringify({ debug: false, overrideDefaultCompaction: true }),
  );
});

afterEach(() => {
  if (originalMmPath === undefined) {
    delete process.env.MM_CLI_PATH;
  } else {
    process.env.MM_CLI_PATH = originalMmPath;
  }
});

const msg = (id: string, role: "user" | "assistant") => ({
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

const makeEvent = (customInstructions?: string) => ({
  type: "session_before_compact",
  customInstructions,
  branchEntries: entries,
  preparation: {
    previousSummary: undefined,
    fileOps: { read: [], written: [], edited: [] },
    tokensBefore: 1000,
  },
  signal: new AbortController().signal,
});

/**
 * Minimal pi + ctx mock: the compact call runs the registered
 * `session_before_compact` hook, then reports the outcome the way pi does.
 */
function createMockPi(options: { preHookError?: string } = {}) {
  let beforeHandler: ((event: any, ctx: any) => any) | undefined;
  let commandHandler: ((args: string, ctx: any) => any) | undefined;
  const notifyCalls: Array<{ msg: string; level: string }> = [];

  const ctx = {
    hasUI: true,
    ui: {
      notify: (msg: string, level: string) => {
        notifyCalls.push({ msg, level });
      },
    },
    compact: async (compactOptions: any) => {
      if (options.preHookError) {
        // pi rejects before the hook runs.
        compactOptions.onError?.(new Error(options.preHookError));
        return;
      }
      // The hook is async (it awaits the handoff write) — pi awaits it too.
      const result = await beforeHandler?.(makeEvent("__mm_compact__"), ctx);
      if (result?.cancel) {
        compactOptions.onError?.(new Error("Compaction cancelled"));
        return;
      }
      compactOptions.onComplete?.();
    },
  };

  const pi = {
    on: (eventName: string, h: (e: any, c: any) => any) => {
      if (eventName === "session_before_compact") {
        beforeHandler = h;
      }
    },
    registerCommand: (_name: string, spec: any) => {
      commandHandler = spec.handler;
    },
    sendUserMessage: () => {},
  } as any;

  registerBeforeCompactHook(pi);
  registerMmCompactCommand(pi);

  return {
    pi,
    invokeCommand: async (args = "") => commandHandler!(args, ctx),
    invokeBefore: (event: any) => beforeHandler!(event, ctx),
    notifyCalls,
  };
}

describe("/mm-compact error reporting", () => {
  it("reports the missing binary when the hook cancels the attempt", async () => {
    const { invokeCommand, notifyCalls } = createMockPi();

    await invokeCommand();

    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]!.msg).toMatch(/mm not found/i);
  });

  it("does not report a stale failure for an attempt pi rejected early", async () => {
    const rejecting = createMockPi({ preHookError: "Already compacted" });

    // An earlier automatic attempt recorded a failure in the shared state.
    rejecting.invokeBefore(makeEvent(undefined));

    const before = rejecting.notifyCalls.length;
    await rejecting.invokeCommand();
    const commandMessages = rejecting.notifyCalls
      .slice(before)
      .map((call) => call.msg);

    expect(commandMessages.some((m) => /Nothing to compact/i.test(m))).toBe(
      true,
    );
    expect(commandMessages.every((m) => !/mm not found/i.test(m))).toBe(true);
  });
});
