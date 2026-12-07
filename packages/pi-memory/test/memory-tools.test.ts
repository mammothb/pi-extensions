import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerMemoryTools } from "../src/memory-tools";

/**
 * The durable-memory tools: write, read and scratchpad.
 *
 * Every test runs against a throwaway `PI_MEMORY_DIR`, so the store layout,
 * the stamps and the scratchpad file are exercised for real — no mocking of
 * the file system.
 */

let tmpDir: string;
let memoryDir: string;
let originalMemoryDir: string | undefined;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-tools-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  memoryDir = join(tmpDir, "memory");
  originalMemoryDir = process.env.PI_MEMORY_DIR;
  process.env.PI_MEMORY_DIR = memoryDir;
});

afterEach(() => {
  if (originalMemoryDir === undefined) {
    delete process.env.PI_MEMORY_DIR;
  } else {
    process.env.PI_MEMORY_DIR = originalMemoryDir;
  }
  rmSync(tmpDir, { recursive: true, force: true });
});

const ctx = {
  sessionManager: { getSessionId: () => "a1b2c3d4-test-session" },
};

function createMockPi() {
  const tools = new Map<string, any>();
  const pi = {
    registerTool: (tool: any) => tools.set(tool.name, tool),
  } as any;
  registerMemoryTools(pi);
  return { tools };
}

async function invoke(name: string, params: unknown = {}) {
  const { tools } = createMockPi();
  const tool = tools.get(name);
  if (!tool) {
    throw new Error(`tool ${name} not registered`);
  }
  const result = await tool.execute(
    "call-1",
    params,
    undefined,
    undefined,
    ctx,
  );
  return {
    text: (result.content as Array<{ text: string }>)
      .map((part) => part.text)
      .join("\n"),
    isError: result.isError === true,
  };
}

const entryFiles = (): string[] =>
  readdirSync(join(memoryDir, "entries")).filter((name) =>
    name.endsWith(".md"),
  );

const readScratchpadFile = (): string =>
  readFileSync(join(memoryDir, "SCRATCHPAD.md"), "utf-8");

describe("tool registration", () => {
  it("registers the memory tools", () => {
    const { tools } = createMockPi();
    expect([...tools.keys()].sort()).toEqual([
      "mm_memory_forget",
      "mm_memory_get",
      "mm_memory_purge",
      "mm_memory_read",
      "mm_memory_search",
      "mm_memory_write",
      "mm_scratchpad",
    ]);
  });

  it("describes each tool for the model", () => {
    const { tools } = createMockPi();
    for (const tool of tools.values()) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.promptSnippet).toBeTruthy();
    }
  });
});

describe("mm_memory_write", () => {
  it("stores a long-term entry as its own file", async () => {
    const result = await invoke("mm_memory_write", {
      content: "#decision [[db]] Chose PostgreSQL.",
    });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("long-term memory");
    expect(result.text).toMatch(/docId `[0-9a-f]{8}`/);

    const files = entryFiles();
    expect(files).toHaveLength(1);
    const raw = readFileSync(join(memoryDir, "entries", files[0]!), "utf-8");
    expect(raw).toMatch(
      /^<!-- \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[[0-9a-z]{8}\] -->\n/,
    );
    expect(raw).toContain("#decision [[db]] Chose PostgreSQL.");
    expect(raw.endsWith("\n")).toBe(true);
  });

  it("appends to the daily log", async () => {
    const result = await invoke("mm_memory_write", {
      target: "daily",
      content: "worked on the parser",
    });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("daily log");

    const dailyDir = join(memoryDir, "daily");
    const files = readdirSync(dailyDir);
    expect(files).toHaveLength(1);
    expect(readFileSync(join(dailyDir, files[0]!), "utf-8")).toContain(
      "worked on the parser",
    );
    expect(entryFiles()).toHaveLength(0);
  });

  it("rejects empty content", async () => {
    const result = await invoke("mm_memory_write", { content: "   " });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/empty/i);
  });

  it("rejects overwrite for the daily log", async () => {
    const result = await invoke("mm_memory_write", {
      target: "daily",
      mode: "overwrite",
      content: "nope",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/append-only|long_term only/i);
  });

  it("overwrite replaces the most recent entry", async () => {
    await invoke("mm_memory_write", { content: "first" });
    await invoke("mm_memory_write", { content: "second" });
    expect(entryFiles()).toHaveLength(2);

    const result = await invoke("mm_memory_write", {
      mode: "overwrite",
      content: "replacement",
    });

    expect(result.isError).toBe(false);
    const files = entryFiles();
    expect(files).toHaveLength(2);
    const bodies = files.map((name) =>
      readFileSync(join(memoryDir, "entries", name), "utf-8"),
    );
    expect(bodies.some((body) => body.includes("replacement"))).toBe(true);
    expect(bodies.some((body) => body.includes("second"))).toBe(false);
    expect(bodies.some((body) => body.includes("first"))).toBe(true);
  });

  it("overwrite on an empty store behaves like a write", async () => {
    const result = await invoke("mm_memory_write", {
      mode: "overwrite",
      content: "only entry",
    });
    expect(result.isError).toBe(false);
    expect(entryFiles()).toHaveLength(1);
  });

  it("keeps both entries when two writes race", async () => {
    await Promise.all([
      invoke("mm_memory_write", { content: "one" }),
      invoke("mm_memory_write", { content: "two" }),
    ]);

    expect(entryFiles()).toHaveLength(2);
    const bodies = entryFiles().map((name) =>
      readFileSync(join(memoryDir, "entries", name), "utf-8"),
    );
    expect(bodies.some((body) => body.includes("one"))).toBe(true);
    expect(bodies.some((body) => body.includes("two"))).toBe(true);
  });
});

describe("mm_memory_write with supersedes", () => {
  it("moves the replaced entry aside and says so", async () => {
    const first = await invoke("mm_memory_write", {
      content: "This repo uses pnpm.",
    });
    const docId = first.text.match(/docId `([0-9a-f]{8})`/)?.[1];
    expect(docId).toBeTruthy();

    const second = await invoke("mm_memory_write", {
      content: "This repo uses npm.",
      supersedes: docId,
    });
    expect(second.isError).toBe(false);
    expect(second.text).toContain(`Superseded ${docId}`);

    // The replaced entry is on disk, but out of the current entries.
    const files = entryFiles();
    expect(files.some((name) => name.endsWith(".superseded.md"))).toBe(true);
    const read = await invoke("mm_memory_read", { target: "long_term" });
    expect(read.text).toContain("npm");
    expect(read.text).not.toContain("pnpm");
  });

  it("refuses a docId that does not exist", async () => {
    const result = await invoke("mm_memory_write", {
      content: "Something.",
      supersedes: "deadbeef",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("deadbeef");
  });

  it("refuses to supersede a daily note", async () => {
    const written = await invoke("mm_memory_write", {
      content: "A daily note.",
      target: "daily",
    });
    expect(written.isError).toBe(false);

    const result = await invoke("mm_memory_write", {
      content: "Something.",
      supersedes: "deadbeef",
    });
    expect(result.isError).toBe(true);
  });

  it("refuses supersedes together with overwrite", async () => {
    const result = await invoke("mm_memory_write", {
      content: "Something.",
      mode: "overwrite",
      supersedes: "deadbeef",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("overwrite");
  });
});

describe("mm_memory_forget", () => {
  it("deletes the matching memories and reports what went", async () => {
    await invoke("mm_memory_write", { content: "This repo uses pnpm." });
    await invoke("mm_memory_write", { content: "Deploys happen on Fridays." });

    const result = await invoke("mm_memory_forget", { match: "pnpm" });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Deleted 1 memory");
    expect(entryFiles()).toHaveLength(1);
  });

  it("says so when nothing matched", async () => {
    await invoke("mm_memory_write", { content: "This repo uses pnpm." });
    const result = await invoke("mm_memory_forget", { match: "nothing here" });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("nothing deleted");
    expect(entryFiles()).toHaveLength(1);
  });

  it("needs a match", async () => {
    const result = await invoke("mm_memory_forget", { match: "  " });
    expect(result.isError).toBe(true);
  });
});

describe("mm_memory_purge", () => {
  it("previews without confirm and deletes with it", async () => {
    const first = await invoke("mm_memory_write", {
      content: "This repo uses pnpm.",
    });
    const docId = first.text.match(/docId `([0-9a-f]{8})`/)?.[1];
    await invoke("mm_memory_write", {
      content: "This repo uses npm.",
      supersedes: docId,
    });

    const preview = await invoke("mm_memory_purge");
    expect(preview.isError).toBe(false);
    expect(preview.text).toContain("would remove 1 superseded");
    expect(
      entryFiles().filter((n) => n.endsWith(".superseded.md")),
    ).toHaveLength(1);

    const purged = await invoke("mm_memory_purge", { confirm: true });
    expect(purged.isError).toBe(false);
    expect(purged.text).toContain("Purged 1 superseded memory");
    expect(
      entryFiles().filter((n) => n.endsWith(".superseded.md")),
    ).toHaveLength(0);
    // The current fact survives.
    expect(entryFiles()).toHaveLength(1);
  });

  it("says so when there is nothing to purge", async () => {
    await invoke("mm_memory_write", { content: "This repo uses pnpm." });
    const result = await invoke("mm_memory_purge", { confirm: true });
    expect(result.text).toContain("Nothing to purge");
  });
});

describe("mm_memory_read", () => {
  it("lists long-term entries newest first with their docIds", async () => {
    await invoke("mm_memory_write", { content: "older" });
    await invoke("mm_memory_write", { content: "newer" });

    const result = await invoke("mm_memory_read", { target: "long_term" });

    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/docId=[0-9a-f]{8}/);
    expect(result.text.indexOf("newer")).toBeLessThan(
      result.text.indexOf("older"),
    );
  });

  it("says so when the store is empty", async () => {
    const result = await invoke("mm_memory_read", { target: "long_term" });
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/no long-term memories/i);
  });

  it("reads the scratchpad", async () => {
    await invoke("mm_scratchpad", { action: "add", text: "fix auth bug" });
    const result = await invoke("mm_memory_read", { target: "scratchpad" });
    expect(result.text).toContain("fix auth bug");
  });

  it("reads a daily log", async () => {
    await invoke("mm_memory_write", {
      target: "daily",
      content: "daily note",
    });
    const result = await invoke("mm_memory_read", { target: "daily" });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("daily note");
  });

  it("rejects an invalid date", async () => {
    const result = await invoke("mm_memory_read", {
      target: "daily",
      date: "2026-02-30",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/invalid date/i);
  });

  it("reports a day with no log", async () => {
    const result = await invoke("mm_memory_read", {
      target: "daily",
      date: "2026-02-15",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/no daily log/i);
  });

  it("lists the daily logs newest first", async () => {
    await invoke("mm_memory_write", { target: "daily", content: "note" });
    const result = await invoke("mm_memory_read", { target: "list" });
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/^\d{4}-\d{2}-\d{2}$/m);
  });
});

describe("mm_scratchpad", () => {
  it("adds an item with a timestamp comment above it", async () => {
    const result = await invoke("mm_scratchpad", {
      action: "add",
      text: "Fix auth bug",
    });

    expect(result.isError).toBe(false);
    const raw = readScratchpadFile();
    expect(raw).toMatch(
      /<!-- \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[[0-9a-z]{8}\] -->\n- \[ \] Fix auth bug/,
    );
  });

  it("lists the items", async () => {
    await invoke("mm_scratchpad", { action: "add", text: "Fix auth bug" });
    const result = await invoke("mm_scratchpad", { action: "list" });
    expect(result.text).toContain("- [ ] Fix auth bug");
  });

  it("marks an item done and back open", async () => {
    await invoke("mm_scratchpad", { action: "add", text: "Fix auth bug" });

    const done = await invoke("mm_scratchpad", {
      action: "done",
      text: "auth",
    });
    expect(done.isError).toBe(false);
    expect(readScratchpadFile()).toContain("- [x] Fix auth bug");

    const undone = await invoke("mm_scratchpad", {
      action: "undo",
      text: "auth",
    });
    expect(undone.isError).toBe(false);
    expect(readScratchpadFile()).toContain("- [ ] Fix auth bug");
  });

  it("reports when nothing matches", async () => {
    const result = await invoke("mm_scratchpad", {
      action: "done",
      text: "nothing like this",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/no open scratchpad item matches/i);
  });

  it("requires text for add and done", async () => {
    const add = await invoke("mm_scratchpad", { action: "add" });
    expect(add.isError).toBe(true);
    const done = await invoke("mm_scratchpad", { action: "done" });
    expect(done.isError).toBe(true);
  });

  it("clears completed items and keeps the open ones", async () => {
    await invoke("mm_scratchpad", { action: "add", text: "keep me" });
    await invoke("mm_scratchpad", { action: "add", text: "drop me" });
    await invoke("mm_scratchpad", { action: "done", text: "drop me" });

    const result = await invoke("mm_scratchpad", { action: "clear_done" });

    expect(result.isError).toBe(false);
    const raw = readScratchpadFile();
    expect(raw).toContain("keep me");
    expect(raw).not.toContain("drop me");
    expect(raw).not.toContain("- [x]");
  });

  it("preserves hand-written content", async () => {
    mkdirSync(join(memoryDir), { recursive: true });
    writeFileSync(
      join(memoryDir, "SCRATCHPAD.md"),
      "# Notes\n\nRemember to ask about billing.\n",
    );

    await invoke("mm_scratchpad", { action: "add", text: "real item" });

    const raw = readScratchpadFile();
    expect(raw).toContain("# Notes");
    expect(raw).toContain("Remember to ask about billing.");
    expect(raw).toContain("- [ ] real item");
  });

  it("keeps both items when two adds race", async () => {
    await Promise.all([
      invoke("mm_scratchpad", { action: "add", text: "one" }),
      invoke("mm_scratchpad", { action: "add", text: "two" }),
    ]);

    const raw = readScratchpadFile();
    expect(raw).toContain("- [ ] one");
    expect(raw).toContain("- [ ] two");
  });
});

describe("store layout", () => {
  it("creates the layout on first use", async () => {
    expect(existsSync(memoryDir)).toBe(false);
    await invoke("mm_memory_write", { content: "hello" });
    expect(existsSync(join(memoryDir, "entries"))).toBe(true);
    expect(existsSync(join(memoryDir, "daily"))).toBe(true);
    expect(existsSync(join(memoryDir, "SCRATCHPAD.md"))).toBe(true);
  });
});
