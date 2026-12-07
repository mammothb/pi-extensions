import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureStoreLayout, storePaths } from "../src/lib/memory/paths.js";
import { MemoryStore } from "../src/lib/memory/store.js";

/**
 * The store's write and delete paths.
 *
 * Every mutation has to leave the store consistent: a failed write must not
 * destroy what was there, a deletion must not drop more than it should, and
 * a deletion that fails must not be reported as a deletion.
 */

let tmpDir: string;
let store: MemoryStore;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-integrity-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  const paths = storePaths(join(tmpDir, "memory"));
  ensureStoreLayout(paths);
  store = new MemoryStore(paths);
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

const entryFiles = (): string[] => readdirSync(store.paths.entriesDir).sort();

/** The id of a written entry (the store types it as nullable). */
const idOf = (result: { id: string | null }): string => {
  if (!result.id) {
    throw new Error("the entry has no id");
  }
  return result.id;
};

/** The docId of a written entry (the store types it as nullable). */
const docIdOf = (result: { docId: string | null }): string => {
  if (!result.docId) {
    throw new Error("the entry has no docId");
  }
  return result.docId;
};

describe("overwriteLatest", () => {
  it("replaces the newest entry", async () => {
    await store.writeEntry("The first memory.");
    await store.writeEntry("The second memory.");
    expect(entryFiles()).toHaveLength(2);

    const result = await store.overwriteLatest("The replacement.");
    expect(result.target).toBe("long_term");

    const current = await store.listEntries();
    expect(current).toHaveLength(2);
    expect(current.map((entry) => entry.text)).toContain("The replacement.");
    expect(current.map((entry) => entry.text)).not.toContain(
      "The second memory.",
    );
  });
});

describe("superseding", () => {
  it("supersedes the predecessor, not the successor, when both share a docId", async () => {
    const first = await store.writeEntry("The same body.");
    const second = await store.writeEntry("The same body.", {
      supersedes: docIdOf(first),
    });

    // The predecessor was moved aside; the successor stayed current.
    const current = await store.listEntries();
    expect(current.map((entry) => entry.id)).toEqual([idOf(second)]);
    expect(
      existsSync(join(store.paths.entriesDir, `${idOf(first)}.superseded.md`)),
    ).toBe(true);
    expect(existsSync(join(store.paths.entriesDir, `${idOf(second)}.md`))).toBe(
      true,
    );
  });
});

describe("readEntry", () => {
  it("reads a body that contains a stamp-shaped line", async () => {
    const body =
      "Investigation:\n<!-- 2026-02-15 14:30:00 [a1b2c3d4] -->\nUse pnpm.";
    const written = await store.writeEntry(body);

    const read = await store.readEntry(idOf(written));
    expect(read?.text).toContain("Use pnpm.");
    expect(read?.docId).toBe(docIdOf(written));
    // The entry is still findable by its docId.
    expect((await store.findByDocId(docIdOf(written)))?.id).toBe(idOf(written));
  });
});

describe("deleteDailyBlock", () => {
  it("deletes one block without dropping the others", async () => {
    await store.appendDaily("first note");
    await store.appendDaily("second note");
    const date = (await store.listDaily()).dates[0];
    expect(date).toBeTruthy();

    const entries = (await store.readDaily(date ?? ""))?.entries ?? [];
    const first = entries[0];
    expect(first).toBeTruthy();

    expect(await store.deleteDailyBlock(date ?? "", first?.docId ?? "")).toBe(
      true,
    );
    const raw = readFileSync(join(store.paths.dailyDir, `${date}.md`), "utf-8");
    expect(raw).toContain("second note");
    expect(raw).not.toContain("first note");
  });

  it("keeps the other blocks of a CR-only daily log", async () => {
    const date = "2026-12-07";
    const path = join(store.paths.dailyDir, `${date}.md`);
    writeFileSync(
      path,
      "<!-- 2026-12-07 10:00:00 [a1b2c3d4] -->\rfirst note\r" +
        "<!-- 2026-12-07 11:00:00 [a1b2c3d4] -->\rsecond note\r",
      "utf-8",
    );
    const entries = (await store.readDaily(date))?.entries ?? [];
    expect(entries).toHaveLength(2);

    expect(await store.deleteDailyBlock(date, entries[0]?.docId ?? "")).toBe(
      true,
    );
    const raw = readFileSync(path, "utf-8");
    expect(raw).toContain("second note");
    expect(raw).not.toContain("first note");
  });
});

describe("deleteEntryFile", () => {
  it("propagates a failure instead of reporting a deletion", async () => {
    const entry = await store.writeEntry("A memory.");
    // A directory where the file should be: removing it fails.
    await rm(entry.path, { force: true });
    mkdirSync(entry.path, { recursive: true });
    await expect(store.deleteEntryFile(entry.path)).rejects.toThrow();
  });
});
