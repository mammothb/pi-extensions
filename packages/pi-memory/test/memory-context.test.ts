import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  loadSettingsReport,
  scaffoldSettings,
} from "../src/lib/compact/settings";
import {
  buildContext,
  type ContextSource,
  DEFAULT_CONTEXT_BUDGETS,
  orderLongTermEntries,
  selectEntries,
} from "../src/lib/memory/context";
import {
  diffFingerprints,
  fingerprintStore,
  isEmptyChange,
} from "../src/lib/memory/fingerprint";
import { storePaths } from "../src/lib/memory/paths";
import { MemoryStore } from "../src/lib/memory/store";
import {
  detectExternalChange,
  formatChangeNotice,
  MEMORY_SECTION,
  refreshMemorySnapshot,
  registerMemoryInjection,
} from "../src/memory-injection";
import { registerMmMemoryCommand } from "../src/mm-memory";

let tmpDir: string;
let memoryDir: string;
let configPath: string;
let originalMemoryDir: string | undefined;
let originalConfigPath: string | undefined;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-context-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  memoryDir = join(tmpDir, "memory");
  configPath = join(tmpDir, "pi-memory.json");
  originalMemoryDir = process.env.PI_MEMORY_DIR;
  originalConfigPath = process.env.PI_MEMORY_CONFIG_PATH;
  process.env.PI_MEMORY_DIR = memoryDir;
  process.env.PI_MEMORY_CONFIG_PATH = configPath;
  writeFileSync(configPath, JSON.stringify({ inject: "delta" }));
});

afterEach(() => {
  if (originalMemoryDir === undefined) {
    delete process.env.PI_MEMORY_DIR;
  } else {
    process.env.PI_MEMORY_DIR = originalMemoryDir;
  }
  if (originalConfigPath === undefined) {
    delete process.env.PI_MEMORY_CONFIG_PATH;
  } else {
    process.env.PI_MEMORY_CONFIG_PATH = originalConfigPath;
  }
  rmSync(tmpDir, { recursive: true, force: true });
});

const entry = (
  id: string,
  text: string,
  curation: "high" | "normal" | "low" = "normal",
) => ({
  id,
  docId: id.slice(-8),
  kind: "long_term" as const,
  date: id.slice(0, 10),
  stamp: `<!-- ${id.slice(0, 10)} 12:00:00 [aaaaaaaa] -->`,
  label: null,
  superseded: false,
  supersededBy: null,
  supersedes: null,
  createdAt: `${id.slice(0, 10)}T12:00:00`,
  sessionId: "aaaaaaaa",
  text,
  curation,
  source: `/tmp/${id}.md`,
  line: 1,
});

const source = (over: Partial<ContextSource> = {}): ContextSource => ({
  scratchpad: "",
  today: [],
  yesterday: [],
  longTerm: [],
  date: "2026-12-06",
  yesterdayDate: "2026-12-05",
  ...over,
});

describe("context builder", () => {
  it("renders nothing when there is no memory", () => {
    expect(buildContext(source())).toBe("");
  });

  it("orders the sections by priority", () => {
    const block = buildContext(
      source({
        scratchpad: "- [ ] open item",
        today: [entry("2026-12-06T10-00-00-000-aaaaaaaa", "today note")],
        longTerm: [entry("2026-12-01T10-00-00-000-bbbbbbbb", "long term fact")],
        yesterday: [
          entry("2026-12-05T10-00-00-000-cccccccc", "yesterday note"),
        ],
      }),
    );

    const scratchpadAt = block.indexOf("Scratchpad");
    const todayAt = block.indexOf("### Today");
    const longTermAt = block.indexOf("Long-term memory");
    const yesterdayAt = block.indexOf("Yesterday");
    expect(scratchpadAt).toBeGreaterThan(-1);
    expect(scratchpadAt).toBeLessThan(todayAt);
    expect(todayAt).toBeLessThan(longTermAt);
    expect(longTermAt).toBeLessThan(yesterdayAt);
  });

  it("is byte-stable across two renders of the same memory", () => {
    const input = source({
      scratchpad: "- [ ] open item",
      today: [entry("2026-12-06T10-00-00-000-aaaaaaaa", "today note")],
      longTerm: [entry("2026-12-01T10-00-00-000-bbbbbbbb", "long term fact")],
    });
    expect(buildContext(input)).toBe(buildContext(input));
  });

  it("carries no timestamp or count in the header", () => {
    const block = buildContext(
      source({
        longTerm: [entry("2026-12-01T10-00-00-000-bbbbbbbb", "a fact")],
      }),
    );
    const header = block.split("\n")[0];
    expect(header).toBe("## Durable memory");
    expect(header).not.toMatch(/\d/);
  });

  it("keeps only the open scratchpad items within budget", () => {
    const items = Array.from(
      { length: 50 },
      (_, i) => `- [ ] item number ${i} with some padding text`,
    ).join("\n");
    const block = buildContext(source({ scratchpad: items }));
    const section = block.split("### Scratchpad (open items)\n")[1] ?? "";
    expect(section.length).toBeLessThanOrEqual(
      DEFAULT_CONTEXT_BUDGETS.scratchpad.maxChars + 200,
    );
  });

  it("keeps the newest daily entries when the budget is tight", () => {
    const entries = Array.from({ length: 40 }, (_, i) =>
      entry(
        `2026-12-06T10-${String(i).padStart(2, "0")}-00-000-aaaaaaaa`,
        `note ${i} ${"x".repeat(200)}`,
      ),
    );
    const block = buildContext(source({ today: entries }));
    expect(block).toContain("note 39");
    expect(block).not.toContain("note 0 ");
  });

  it("drops a long-term entry that does not fit, whole", () => {
    const big = entry(
      "2026-12-01T10-00-00-000-bbbbbbbb",
      "x".repeat(DEFAULT_CONTEXT_BUDGETS.longTerm.maxChars + 500),
    );
    const small = entry("2026-12-02T10-00-00-000-dddddddd", "small fact");
    const block = buildContext(source({ longTerm: [big, small] }));
    expect(block).toContain("small fact");
    expect(block).not.toContain("x".repeat(1000));
  });

  it("puts !high entries first", () => {
    const ordered = orderLongTermEntries([
      entry("2026-12-01T10-00-00-000-bbbbbbbb", "normal", "normal"),
      entry("2026-12-02T10-00-00-000-dddddddd", "high", "high"),
      entry("2026-12-03T10-00-00-000-eeeeeeee", "low", "low"),
    ]);
    expect(ordered.map((e) => e.text)).toEqual(["high", "normal", "low"]);
  });

  it("orders long-term entries newest first within a curation band", () => {
    const ordered = orderLongTermEntries([
      entry("2026-12-01T10-00-00-000-bbbbbbbb", "older"),
      entry("2026-12-03T10-00-00-000-dddddddd", "newer"),
    ]);
    expect(ordered.map((e) => e.text)).toEqual(["newer", "older"]);
  });

  it("drops the lowest-priority section when the hard cap is hit", () => {
    const budgets = {
      ...DEFAULT_CONTEXT_BUDGETS,
      total: 200,
    };
    const block = buildContext(
      source({
        scratchpad: "- [ ] item",
        today: [entry("2026-12-06T10-00-00-000-aaaaaaaa", "today note")],
        yesterday: [
          entry("2026-12-05T10-00-00-000-cccccccc", "yesterday note"),
        ],
      }),
      budgets,
    );
    expect(block.length).toBeLessThanOrEqual(200);
    expect(block).not.toContain("yesterday note");
    expect(block).toContain("today note");
  });

  it("selects entries whole — never a partial one", () => {
    const entries = [
      entry("2026-12-01T10-00-00-000-bbbbbbbb", "aaaa", "normal"),
    ];
    const selected = selectEntries(
      entries,
      { maxChars: 5, maxLines: 10, truncate: "start" },
      (e) => e.text,
      false,
    );
    expect(selected).toEqual([]);
  });
});

describe("store fingerprint", () => {
  it("detects added, modified and removed files", async () => {
    const paths = storePaths(memoryDir);
    const store = new MemoryStore(paths);
    const before = await fingerprintStore(paths);

    await store.writeEntry("first");
    const added = diffFingerprints(before, await fingerprintStore(paths));
    expect(added.added).toHaveLength(1);
    expect(added.added[0]).toMatch(/^entries\//);

    const stable = diffFingerprints(
      await fingerprintStore(paths),
      await fingerprintStore(paths),
    );
    expect(isEmptyChange(stable)).toBe(true);

    await store.writeEntry("second");
    const both = diffFingerprints(before, await fingerprintStore(paths));
    expect(both.added).toHaveLength(2);
  });

  it("reports nothing for an untouched store", async () => {
    const paths = storePaths(memoryDir);
    const first = await fingerprintStore(paths);
    const second = await fingerprintStore(paths);
    expect(first.hash).toBe(second.hash);
    expect(isEmptyChange(diffFingerprints(first, second))).toBe(true);
  });
});

describe("settings", () => {
  it("validates per key and falls back to the default", () => {
    writeFileSync(
      configPath,
      JSON.stringify({ inject: "nonsense", contextMaxChars: "big" }),
    );
    const report = loadSettingsReport();
    expect(report.settings.inject).toBe(DEFAULT_SETTINGS.inject);
    expect(report.settings.contextMaxChars).toBe(
      DEFAULT_SETTINGS.contextMaxChars,
    );
    expect(report.warnings.length).toBe(2);
    expect(report.warnings[0]).toMatch(/inject/);
  });

  it("keeps valid nested values", () => {
    writeFileSync(
      configPath,
      JSON.stringify({
        inject: "snapshot",
        contextSections: { today: { maxChars: 111 } },
        search: { mode: "keyword", limit: 3 },
      }),
    );
    const settings = loadSettings();
    expect(settings.inject).toBe("snapshot");
    expect(settings.contextSections.today.maxChars).toBe(111);
    expect(settings.contextSections.today.maxLines).toBe(
      DEFAULT_SETTINGS.contextSections.today.maxLines,
    );
    expect(settings.search.mode).toBe("keyword");
    expect(settings.search.limit).toBe(3);
    expect(settings.search.pageSize).toBe(DEFAULT_SETTINGS.search.pageSize);
  });

  it("applies env overrides", () => {
    process.env.PI_MEMORY_INJECT = "refresh";
    process.env.PI_MEMORY_DEBUG = "0";
    const settings = loadSettings();
    expect(settings.inject).toBe("refresh");
    expect(settings.debug).toBe(false);
    delete process.env.PI_MEMORY_INJECT;
    delete process.env.PI_MEMORY_DEBUG;
  });

  it("scaffolds missing nested defaults without clobbering user values", () => {
    writeFileSync(
      configPath,
      JSON.stringify({ inject: "off", search: { mode: "keyword" } }),
    );
    scaffoldSettings();

    const raw = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(raw.inject).toBe("off");
    expect(raw.search.mode).toBe("keyword");
    expect(raw.search.limit).toBe(DEFAULT_SETTINGS.search.limit);
    expect(raw.contextSections.today.maxChars).toBe(
      DEFAULT_SETTINGS.contextSections.today.maxChars,
    );
    expect(raw.contextMaxChars).toBe(DEFAULT_SETTINGS.contextMaxChars);
  });
});

describe("injection", () => {
  const ctx = { sessionManager: { getSessionId: () => "a1b2c3d4" } };

  function createMockPi() {
    const handlers = new Map<string, (event: any, ctx: any) => any>();
    const pi = {
      on: (name: string, handler: any) => handlers.set(name, handler),
    } as any;
    registerMemoryInjection(pi);
    return {
      fire: async (name: string, event: any) =>
        handlers.get(name)?.(event, ctx),
    };
  }

  const makeEvent = () => ({
    type: "before_agent_start",
    systemPromptOptions: { sections: {} as Record<string, string> },
  });

  it("injects the rendered block as a prompt section", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("we always use pnpm");

    const { fire } = createMockPi();
    await fire("session_start", { type: "session_start", reason: "startup" });

    const event = makeEvent();
    await fire("before_agent_start", event);

    const section = event.systemPromptOptions.sections[MEMORY_SECTION];
    expect(section).toContain("we always use pnpm");
    expect(section).toContain("Long-term memory");
  });

  it("keeps the section byte-identical across turns", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("a stable fact");

    const { fire } = createMockPi();
    await fire("session_start", { type: "session_start", reason: "startup" });

    const first = makeEvent();
    await fire("before_agent_start", first);
    const second = makeEvent();
    await fire("before_agent_start", second);

    expect(first.systemPromptOptions.sections[MEMORY_SECTION]).toBe(
      second.systemPromptOptions.sections[MEMORY_SECTION],
    );
  });

  it("does not re-render the block after our own write", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("first fact");

    const { fire } = createMockPi();
    await fire("session_start", { type: "session_start", reason: "startup" });

    const before = makeEvent();
    await fire("before_agent_start", before);
    const original = before.systemPromptOptions.sections[MEMORY_SECTION];

    await store.writeEntry("second fact");
    // The tool absorbs its own write — see noteMemoryWrite in memory-tools.
    const { noteMemoryWrite } = await import("../src/memory-injection");
    await noteMemoryWrite();

    const after = makeEvent();
    const result = await fire("before_agent_start", after);
    expect(after.systemPromptOptions.sections[MEMORY_SECTION]).toBe(original);
    expect(result).toBeUndefined();
  });

  it("reports an external change exactly once, naming the file", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("first fact");

    const { fire } = createMockPi();
    await fire("session_start", { type: "session_start", reason: "startup" });

    // Another session (or a human) drops a file into the store.
    const external = await store.writeEntry("written elsewhere");

    const event = makeEvent();
    const result = await fire("before_agent_start", event);
    expect(result?.message?.display).toBe(false);
    expect(result?.message?.customType).toBe(MEMORY_SECTION);
    expect(result?.message?.content).toContain("changed outside this session");
    expect(result?.message?.content).toContain("entries/");

    const second = makeEvent();
    const again = await fire("before_agent_start", second);
    expect(again).toBeUndefined();
    expect(external.id).toBeTruthy();
  });

  it("injects nothing in off mode", async () => {
    writeFileSync(configPath, JSON.stringify({ inject: "off" }));
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("a fact");

    const { fire } = createMockPi();
    await fire("session_start", { type: "session_start", reason: "startup" });

    const event = makeEvent();
    await fire("before_agent_start", event);
    expect(event.systemPromptOptions.sections[MEMORY_SECTION]).toBeUndefined();
  });

  it("re-renders at a compaction boundary", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("before compaction");

    const { fire } = createMockPi();
    await fire("session_start", { type: "session_start", reason: "startup" });

    await store.writeEntry("after the write");
    await fire("session_before_compact", { type: "session_before_compact" });

    const event = makeEvent();
    await fire("before_agent_start", event);
    expect(event.systemPromptOptions.sections[MEMORY_SECTION]).toContain(
      "after the write",
    );
  });
});

describe("/mm-memory", () => {
  it("prints the effective configuration and the store status", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("a fact");

    let handler: ((args: string, ctx: any) => any) | undefined;
    const pi = {
      registerCommand: (_name: string, spec: any) => {
        handler = spec.handler;
      },
    } as any;
    registerMmMemoryCommand(pi);

    const notifications: string[] = [];
    await handler?.("", {
      ui: { notify: (text: string) => notifications.push(text) },
    });

    expect(notifications).toHaveLength(1);
    const text = notifications[0] ?? "";
    expect(text).toContain("mm-memory — configuration");
    expect(text).toContain(`store:         ${memoryDir}`);
    expect(text).toContain("inject:        delta");
    expect(text).toContain("mm-memory — store");
    expect(text).toContain("entries:       1");
  });
});

describe("change notice", () => {
  it("names every changed file", () => {
    const notice = formatChangeNotice({
      added: ["entries/a.md"],
      modified: ["daily/2026-12-06.md"],
      removed: [],
    });
    expect(notice).toContain("2 files changed outside this session");
    expect(notice).toContain("entries/a.md (new)");
    expect(notice).toContain("daily/2026-12-06.md (modified)");
  });
});

describe("snapshot refresh", () => {
  it("renders the block from the store", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("rendered fact");
    const block = await refreshMemorySnapshot();
    expect(block).toContain("rendered fact");
  });

  it("detects no change on an untouched store", async () => {
    const store = new MemoryStore(storePaths(memoryDir));
    await store.writeEntry("a fact");
    await refreshMemorySnapshot();
    expect(await detectExternalChange()).toBeNull();
  });
});

describe("the injected daily slice", () => {
  it("keeps the semantic parts of a lifecycle block and drops the file list", () => {
    const block = buildContext(
      source({
        today: [
          {
            ...entry("2026-12-06T10-00-00-000-aaaaaaaa", ""),
            label: "HANDOFF",
            stamp: "<!-- HANDOFF 2026-12-06 10:00:00 [aaaaaaaa] -->",
            text: [
              "## Session Handoff",
              "**Goals:**",
              "- Ship the release",
              "**Files:**",
              "- Read: /home/user/very/long/path/to/a/file.ts",
              "- Read: /home/user/another/long/path.ts",
              "**Commits:**",
              "- abc1234",
              "**Preferences:**",
              "- prefers pnpm",
              "**Open scratchpad items:**",
              "- [ ] Fix auth bug",
              "**Recent daily log context:**",
              "- some earlier note",
            ].join("\n"),
          },
        ],
      }),
    );

    expect(block).toContain("Ship the release");
    expect(block).toContain("prefers pnpm");
    expect(block).toContain("abc1234");
    // The file-access trace is archive material, not prompt material.
    expect(block).not.toContain("very/long/path");
    // The scratchpad and the log tail are injected by their own sections.
    expect(block).not.toContain("Fix auth bug");
    expect(block).not.toContain("some earlier note");
  });

  it("injects an agent-written daily note in full", () => {
    const block = buildContext(
      source({
        today: [
          {
            ...entry("2026-12-06T10-00-00-000-aaaaaaaa", ""),
            label: null,
            superseded: false,
            supersededBy: null,
            supersedes: null,
            text: "- Read: /home/user/file.ts\n- decided to use pnpm",
          },
        ],
      }),
    );

    expect(block).toContain("file.ts");
    expect(block).toContain("decided to use pnpm");
  });
});

describe("the session summary slice", () => {
  it("keeps the provider's own section labels and drops the file list", () => {
    const block = buildContext(
      source({
        today: [
          {
            ...entry("2026-12-06T10-00-00-000-aaaaaaaa", ""),
            label: "SESSION",
            stamp: "<!-- SESSION 2026-12-06 10:00:00 [aaaaaaaa] -->",
            text: [
              "## Session Summary",
              "**Session Goal:**",
              "- Ship the release",
              "**Files & Changes:**",
              "- Read: /home/user/some/very/long/path.ts",
              "**Commits:**",
              "- abc1234",
              "**User Preferences:**",
              "- prefers pnpm",
            ].join("\n"),
          },
        ],
      }),
    );

    expect(block).toContain("Ship the release");
    expect(block).toContain("abc1234");
    expect(block).toContain("prefers pnpm");
    expect(block).not.toContain("very/long/path");
    // The heading is dropped — the stamp identifies the block.
    expect(block).not.toContain("## Session Summary");
  });

  it("drops a lifecycle block that has nothing semantic left", () => {
    const block = buildContext(
      source({
        today: [
          {
            ...entry("2026-12-06T10-00-00-000-aaaaaaaa", ""),
            label: "HANDOFF",
            stamp: "<!-- HANDOFF 2026-12-06 10:00:00 [aaaaaaaa] -->",
            text: [
              "## Session Handoff",
              "**Files:**",
              "- Read: /home/user/file.ts",
            ].join("\n"),
          },
        ],
      }),
    );

    expect(block).not.toContain("Session Handoff");
    expect(block).not.toContain("file.ts");
  });
});
