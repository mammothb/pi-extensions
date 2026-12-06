import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dateStr,
  docIdFor,
  formatStamp,
  isValidDateStr,
  normalizeBody,
  parseCuration,
  parseStamp,
  sessionToken,
  splitBlocks,
  todayStr,
  yesterdayStr,
} from "../src/lib/memory/entries.js";
import {
  ensureStoreLayout,
  formatEntryId,
  isValidEntryId,
  resolveMemoryDir,
  storePaths,
} from "../src/lib/memory/paths.js";
import { MemoryStore } from "../src/lib/memory/store.js";

let tmpDir: string;
let store: MemoryStore;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-store-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  const paths = storePaths(join(tmpDir, "memory"));
  ensureStoreLayout(paths);
  store = new MemoryStore(paths);
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("resolveMemoryDir", () => {
  it("prefers the env override", () => {
    const dir = resolveMemoryDir({
      env: { PI_MEMORY_DIR: "/tmp/from-env" },
      settings: { memoryDir: "/tmp/from-settings" },
    });
    expect(dir).toBe("/tmp/from-env");
  });

  it("falls back to the settings value", () => {
    const dir = resolveMemoryDir({
      env: {},
      settings: { memoryDir: "/tmp/from-settings" },
    });
    expect(dir).toBe("/tmp/from-settings");
  });

  it("expands a leading tilde", () => {
    const dir = resolveMemoryDir({
      env: { PI_MEMORY_DIR: "~/mem" },
      settings: {},
    });
    expect(dir.startsWith("~")).toBe(false);
    expect(dir.endsWith("/mem")).toBe(true);
  });

  it("defaults to the agent dir", () => {
    const dir = resolveMemoryDir({ env: {}, settings: {} });
    expect(dir.endsWith("/memory")).toBe(true);
  });
});

describe("ensureStoreLayout", () => {
  it("creates entries/, daily/ and SCRATCHPAD.md", () => {
    const root = join(tmpDir, "fresh");
    const paths = storePaths(root);
    ensureStoreLayout(paths);
    expect(existsSync(paths.entriesDir)).toBe(true);
    expect(existsSync(paths.dailyDir)).toBe(true);
    expect(existsSync(paths.scratchpadFile)).toBe(true);
    expect(readFileSync(paths.scratchpadFile, "utf-8")).toBe("");
  });

  it("is idempotent and keeps existing content", () => {
    const paths = storePaths(join(tmpDir, "fresh"));
    ensureStoreLayout(paths);
    writeFileSync(paths.scratchpadFile, "- [ ] keep me\n");
    ensureStoreLayout(paths);
    expect(readFileSync(paths.scratchpadFile, "utf-8")).toBe("- [ ] keep me\n");
  });
});

describe("stamp format", () => {
  it("formats and parses a stamp", () => {
    const date = new Date(2026, 1, 15, 14, 30, 0);
    const stamp = formatStamp(date, "a1b2c3d4");
    expect(stamp).toBe("<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->");

    const parsed = parseStamp(stamp);
    expect(parsed?.date).toBe("2026-02-15");
    expect(parsed?.time).toBe("14:30:00");
    expect(parsed?.token).toBe("a1b2c3d4");
    expect(parsed?.timestamp).toBe("2026-02-15T14:30:00");
  });

  it("rejects non-stamp lines", () => {
    expect(parseStamp("#decision [[db]] PostgreSQL")).toBeNull();
    expect(parseStamp("")).toBeNull();
  });

  it("tolerates a lifecycle label", () => {
    const parsed = parseStamp(
      "<!-- HANDOFF 2026-02-15 14:30:00 [a1b2c3d4] -->",
    );
    expect(parsed?.date).toBe("2026-02-15");
  });
});

describe("local calendar helpers", () => {
  it("uses the local day, not UTC", () => {
    // 23:30 local — in a UTC+2 zone this is the next day in UTC.
    const late = new Date(2026, 1, 15, 23, 30, 0);
    expect(dateStr(late)).toBe("2026-02-15");
    expect(todayStr(late)).toBe("2026-02-15");
  });

  it("computes yesterday across a month boundary", () => {
    expect(yesterdayStr(new Date(2026, 2, 1, 12, 0, 0))).toBe("2026-02-28");
  });

  it("validates real calendar dates", () => {
    expect(isValidDateStr("2026-02-15")).toBe(true);
    expect(isValidDateStr("2024-02-29")).toBe(true);
    expect(isValidDateStr("2026-02-30")).toBe(false);
    expect(isValidDateStr("2026-13-01")).toBe(false);
    expect(isValidDateStr("2026-2-1")).toBe(false);
    expect(isValidDateStr("not-a-date")).toBe(false);
  });
});

describe("session token", () => {
  it("keeps the first 8 alphanumerics, lowercased", () => {
    expect(sessionToken("A1B2C3D4E5F6")).toBe("a1b2c3d4");
    expect(sessionToken("a-b-c-d-e-f-g-h")).toBe("abcdefgh");
  });

  it("falls back to random hex without a session id", () => {
    expect(sessionToken()).toMatch(/^[0-9a-f]{8}$/);
    expect(sessionToken("")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("entry ids", () => {
  it("formats a sortable id", () => {
    const id = formatEntryId(new Date(2026, 1, 15, 14, 30, 0, 123), "a1b2c3d4");
    expect(id).toBe("2026-02-15T14-30-00-123-a1b2c3d4");
    expect(isValidEntryId(id)).toBe(true);
  });

  it("rejects malformed ids", () => {
    expect(isValidEntryId("../escape")).toBe(false);
    expect(isValidEntryId("2026-02-15")).toBe(false);
    expect(isValidEntryId("")).toBe(false);
  });
});

describe("splitBlocks", () => {
  it("splits on stamp boundaries", () => {
    const content = [
      "<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->",
      "first entry",
      "",
      "<!-- 2026-02-15 15:00:00 [a1b2c3d4] -->",
      "second entry",
      "",
    ].join("\n");

    const blocks = splitBlocks(content);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.text).toBe("first entry");
    expect(blocks[0]?.startLine).toBe(1);
    expect(blocks[0]?.endLine).toBe(2);
    expect(blocks[1]?.text).toBe("second entry");
    expect(blocks[1]?.startLine).toBe(4);
  });

  it("keeps an unstamped preamble as its own block", () => {
    const content = [
      "# Handwritten notes",
      "",
      "<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->",
      "entry",
      "",
    ].join("\n");

    const blocks = splitBlocks(content);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.stamp).toBeNull();
    expect(blocks[0]?.text).toBe("# Handwritten notes");
    expect(blocks[1]?.stamp).not.toBeNull();
  });

  it("tolerates a BOM and CRLF endings", () => {
    const content =
      "\uFEFF<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->\r\nentry\r\n";
    const blocks = splitBlocks(content);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.text).toBe("entry");
    expect(blocks[0]?.stamp?.date).toBe("2026-02-15");
  });
});

describe("docid", () => {
  it("is 8 hex chars and stable for identical content", () => {
    const a = docIdFor("Chose PostgreSQL.");
    const b = docIdFor("  Chose PostgreSQL.  ");
    const c = docIdFor("Chose MySQL.");
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("curation markers", () => {
  it("detects !high and !low", () => {
    expect(parseCuration("remember this !high")).toBe("high");
    expect(parseCuration("noise !low")).toBe("low");
    expect(parseCuration("plain note")).toBe("normal");
    expect(parseCuration("not!high")).toBe("normal");
  });
});

describe("normalizeBody", () => {
  it("trims and normalizes line endings", () => {
    expect(normalizeBody("\r\n  hello  \r\n")).toBe("hello");
  });
});

describe("MemoryStore.writeEntry", () => {
  it("writes a stamped entry file", async () => {
    const now = new Date(2026, 1, 15, 14, 30, 0, 123);
    const result = await store.writeEntry(
      "#decision [[db]] Chose PostgreSQL.",
      {
        now,
        sessionId: "a1b2c3d4",
      },
    );

    expect(result.target).toBe("long_term");
    expect(result.id).toBe("2026-02-15T14-30-00-123-a1b2c3d4");
    expect(result.path).toBe(join(store.paths.entriesDir, `${result.id}.md`));

    const raw = readFileSync(result.path, "utf-8");
    expect(raw).toBe(
      "<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->\n#decision [[db]] Chose PostgreSQL.\n",
    );
  });

  it("round-trips through readEntry", async () => {
    const written = await store.writeEntry("Chose PostgreSQL.");
    const entry = await store.readEntry(written.id as string);

    expect(entry).not.toBeNull();
    expect(entry?.text).toBe("Chose PostgreSQL.");
    expect(entry?.docId).toBe(written.docId);
    expect(entry?.kind).toBe("long_term");
    expect(entry?.date).toBe(written.id?.slice(0, 10));
    expect(entry?.sessionId).toMatch(/^[0-9a-z]{8}$/);
    expect(entry?.source).toBe(written.path);
  });

  it("leaves earlier entries byte-identical", async () => {
    const first = await store.writeEntry("first");
    const before = readFileSync(first.path);
    await store.writeEntry("second");
    expect(readFileSync(first.path)).toEqual(before);
  });

  it("gives every write its own file", async () => {
    await store.writeEntry("one");
    await store.writeEntry("two");
    const files = readdirSync(store.paths.entriesDir).filter((f) =>
      f.endsWith(".md"),
    );
    expect(files).toHaveLength(2);
  });

  it("returns null for an unknown or malformed id", async () => {
    expect(
      await store.readEntry("2026-02-15T14-30-00-123-a1b2c3d4"),
    ).toBeNull();
    expect(await store.readEntry("../../etc/passwd")).toBeNull();
  });

  it("lists entries newest first", async () => {
    const early = new Date(2026, 1, 15, 9, 0, 0, 0);
    const late = new Date(2026, 1, 15, 18, 0, 0, 0);
    await store.writeEntry("older", { now: early, sessionId: "a1b2c3d4" });
    await store.writeEntry("newer", { now: late, sessionId: "a1b2c3d4" });

    const entries = await store.listEntries();
    expect(entries.map((e) => e.text)).toEqual(["newer", "older"]);
  });

  it("keeps both entries when two writes race", async () => {
    const now = new Date(2026, 1, 15, 14, 30, 0, 123);
    await Promise.all([
      store.writeEntry("one", { now, sessionId: "a1b2c3d4" }),
      store.writeEntry("two", { now, sessionId: "a1b2c3d4" }),
    ]);

    const files = readdirSync(store.paths.entriesDir).filter((f) =>
      f.endsWith(".md"),
    );
    expect(files).toHaveLength(2);
    const texts = (await store.listEntries()).map((e) => e.text).sort();
    expect(texts).toEqual(["one", "two"]);
  });

  it("leaves no temp files behind", async () => {
    await store.writeEntry("content");
    const files = readdirSync(store.paths.entriesDir);
    expect(files.every((f) => f.endsWith(".md"))).toBe(true);
  });
});

describe("MemoryStore.appendDaily", () => {
  it("appends a stamped block to today's log", async () => {
    const now = new Date(2026, 1, 15, 14, 30, 0);
    const result = await store.appendDaily("worked on the parser", {
      now,
      sessionId: "a1b2c3d4",
    });

    expect(result.target).toBe("daily");
    expect(result.id).toBe("2026-02-15");
    expect(result.path).toBe(join(store.paths.dailyDir, "2026-02-15.md"));

    const raw = readFileSync(result.path, "utf-8");
    expect(raw).toBe(
      "<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->\nworked on the parser\n",
    );
  });

  it("appends to an existing log", async () => {
    const now = new Date(2026, 1, 15, 14, 30, 0);
    await store.appendDaily("first", { now, sessionId: "a1b2c3d4" });
    await store.appendDaily("second", {
      now: new Date(2026, 1, 15, 15, 0, 0),
      sessionId: "a1b2c3d4",
    });

    const read = await store.readDaily("2026-02-15");
    expect(read?.entries.map((e) => e.text)).toEqual(["first", "second"]);
    expect(read?.entries[0]?.kind).toBe("daily");
  });

  it("keeps both blocks when two appends race", async () => {
    const now = new Date(2026, 1, 15, 14, 30, 0);
    await Promise.all([
      store.appendDaily("one", { now, sessionId: "a1b2c3d4" }),
      store.appendDaily("two", { now, sessionId: "a1b2c3d4" }),
    ]);

    const read = await store.readDaily("2026-02-15");
    expect(read?.entries).toHaveLength(2);
  });

  it("returns null for an unknown or invalid date", async () => {
    expect(await store.readDaily("2026-02-15")).toBeNull();
    expect(await store.readDaily("2026-02-30")).toBeNull();
  });

  it("lists daily logs newest first", async () => {
    await store.appendDaily("a", { now: new Date(2026, 1, 14, 9, 0, 0) });
    await store.appendDaily("b", { now: new Date(2026, 1, 15, 9, 0, 0) });
    const listed = await store.listDaily();
    expect(listed.dates).toEqual(["2026-02-15", "2026-02-14"]);
  });
});

describe("MemoryStore scratchpad", () => {
  it("reads and writes the scratchpad", async () => {
    expect(await store.readScratchpad()).toBe("");
    await store.writeScratchpad("- [ ] Fix auth bug");
    expect(await store.readScratchpad()).toBe("- [ ] Fix auth bug\n");
  });

  it("preserves hand-written lines", async () => {
    await writeFile(store.paths.scratchpadFile, "# Notes\n\n- [ ] keep me\n");
    await store.writeScratchpad("- [ ] Fix auth bug");
    expect(await store.readScratchpad()).toBe("- [ ] Fix auth bug\n");
  });
});

describe("MemoryStore degradation", () => {
  it("reports an empty store without throwing", async () => {
    const empty = new MemoryStore(storePaths(join(tmpDir, "empty")));
    expect(await empty.listEntries()).toEqual([]);
    expect((await empty.listDaily()).dates).toEqual([]);
    expect(
      await empty.readEntry("2026-02-15T14-30-00-123-a1b2c3d4"),
    ).toBeNull();
    expect(await empty.readDaily("2026-02-15")).toBeNull();
    expect(await empty.readScratchpad()).toBe("");
  });
});

describe("store file reads", () => {
  it("reads a hand-written entry file", async () => {
    const path = join(
      store.paths.entriesDir,
      "2026-02-15T14-30-00-123-a1b2c3d4.md",
    );
    await writeFile(
      path,
      "<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->\nhand written\n",
    );

    const entry = await store.readEntry("2026-02-15T14-30-00-123-a1b2c3d4");
    expect(entry?.text).toBe("hand written");
    expect(entry?.docId).toBe(docIdFor("hand written"));
  });

  it("reads a raw file through the fs API for verification", async () => {
    const result = await store.writeEntry("verify me");
    expect(await readFile(result.path, "utf-8")).toContain("verify me");
  });
});
