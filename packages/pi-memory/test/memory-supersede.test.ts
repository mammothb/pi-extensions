import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCorpus } from "../src/lib/memory/corpus.js";
import {
  ensureStoreLayout,
  parseEntryFileName,
  storePaths,
} from "../src/lib/memory/paths.js";
import { MemoryStore } from "../src/lib/memory/store.js";
import { entryDocId } from "../src/lib/memory/supersede.js";

let tmpDir: string;
let store: MemoryStore;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-supersede-${Date.now()}-${randomUUID().slice(0, 8)}`,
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

describe("supersede", () => {
  it("moves the replaced entry aside instead of deleting it", async () => {
    const old = await store.writeEntry("This repo uses pnpm.");
    const next = await store.writeEntry("This repo uses npm.", {
      supersedes: docIdOf(old),
    });

    expect(entryFiles()).toEqual([
      `${idOf(old)}.superseded.md`,
      `${idOf(next)}.md`,
    ]);
    // The replaced entry is still on disk, byte for byte.
    expect(
      readFileSync(
        join(store.paths.entriesDir, `${idOf(old)}.superseded.md`),
        "utf-8",
      ),
    ).toContain("This repo uses pnpm.");
  });

  it("leaves the replaced entry out of the current entries", async () => {
    const old = await store.writeEntry("This repo uses pnpm.");
    await store.writeEntry("This repo uses npm.", { supersedes: docIdOf(old) });

    const current = await store.listEntries();
    expect(current.map((entry) => entry.docId)).toHaveLength(1);
    expect(current[0]?.text).toContain("npm");
  });

  it("records the lineage in the successor", async () => {
    const old = await store.writeEntry("This repo uses pnpm.");
    const next = await store.writeEntry("This repo uses npm.", {
      supersedes: docIdOf(old),
    });

    expect(next.docId).not.toBe(docIdOf(old));
    const stored = await store.readEntry(idOf(next));
    expect(stored?.supersedes).toBe(old.docId);
  });

  it("keeps the replaced entry's identity — the rename does not rewrite it", async () => {
    const old = await store.writeEntry("This repo uses pnpm.");
    await store.writeEntry("This repo uses npm.", { supersedes: docIdOf(old) });

    const superseded = await store.listSuperseded();
    expect(superseded).toHaveLength(1);
    expect(superseded[0]?.docId).toBe(docIdOf(old));
    expect(superseded[0]?.superseded).toBe(true);
  });

  it("leaves the replaced entry out of the search corpus", async () => {
    const old = await store.writeEntry("The database is postgres.");
    await store.writeEntry("The database is mysql.", {
      supersedes: docIdOf(old),
    });

    const docs = await buildCorpus(store);
    expect(docs.map((doc) => doc.docId)).not.toContain(docIdOf(old));
    expect(docs).toHaveLength(1);
  });

  it("is reversible by renaming the file back", async () => {
    const old = await store.writeEntry("This repo uses pnpm.");
    await store.writeEntry("This repo uses npm.", { supersedes: docIdOf(old) });

    await rename(
      join(store.paths.entriesDir, `${idOf(old)}.superseded.md`),
      join(store.paths.entriesDir, `${idOf(old)}.md`),
    );

    const current = await store.listEntries();
    expect(current).toHaveLength(2);
    expect(current.map((entry) => entry.docId)).toContain(docIdOf(old));
  });

  it("refuses to supersede an entry that does not exist", async () => {
    const result = await store.writeEntry("Something new.", {
      supersedes: "deadbeef",
    });
    expect(result.docId).toBeTruthy();
    // Nothing was moved aside — the reference was simply ignored by the store.
    expect(entryFiles()).toEqual([`${idOf(result)}.md`]);
  });

  it("computes the docId without the marker, so it survives marking", async () => {
    const body = "This repo uses pnpm.";
    const old = await store.writeEntry(body);
    const next = await store.writeEntry(body, { supersedes: docIdOf(old) });
    // Same content, different lineage marker → same identity by content.
    expect(entryDocId(`<!-- supersedes: ${docIdOf(old)} -->\n${body}`)).toBe(
      entryDocId(body),
    );
    expect(next.docId).toBe(docIdOf(old));
  });
});

describe("parseEntryFileName", () => {
  it("reads the id and the superseded state from the file name", () => {
    const id = "2026-02-15T14-30-00-123-a1b2c3d4";
    expect(parseEntryFileName(`${id}.md`)).toEqual({
      id,
      superseded: false,
    });
    expect(parseEntryFileName(`${id}.superseded.md`)).toEqual({
      id,
      superseded: true,
    });
  });

  it("rejects anything that is not an entry file", () => {
    expect(parseEntryFileName("notes.md")).toBeNull();
    expect(parseEntryFileName("2026-02-15.md")).toBeNull();
    expect(parseEntryFileName("SCRATCHPAD.md")).toBeNull();
  });
});

describe("forget", () => {
  it("deletes the curated entries that match", async () => {
    await store.writeEntry("This repo uses pnpm.");
    const keep = await store.writeEntry("Deployments happen on Fridays.");

    const removed = await store.forget("pnpm");
    expect(removed).toHaveLength(1);
    expect(removed[0]?.docId).not.toBe(keep.docId);
    expect(entryFiles()).toEqual([`${idOf(keep)}.md`]);
  });

  it("deletes a daily block, not the whole log", async () => {
    await store.appendDaily("keep me");
    await store.appendDaily("delete me");
    const date = (await store.listDaily()).dates[0];
    expect(date).toBeTruthy();

    const removed = await store.forget("delete me");
    expect(removed).toHaveLength(1);
    const raw = readFileSync(join(store.paths.dailyDir, `${date}.md`), "utf-8");
    expect(raw).toContain("keep me");
    expect(raw).not.toContain("delete me");
  });

  it("deletes nothing when nothing matches", async () => {
    await store.writeEntry("This repo uses pnpm.");
    expect(await store.forget("nothing like this")).toHaveLength(0);
    expect(entryFiles()).toHaveLength(1);
  });

  it("removes the superseded entries too", async () => {
    const old = await store.writeEntry("This repo uses pnpm.");
    await store.writeEntry("This repo uses npm.", { supersedes: docIdOf(old) });

    const removed = await store.forget("pnpm");
    expect(removed).toHaveLength(1);
    expect(entryFiles()).toHaveLength(1);
  });
});

describe("purge", () => {
  it("removes the superseded entries and keeps the current ones", async () => {
    const old = await store.writeEntry("This repo uses pnpm.");
    const current = await store.writeEntry("This repo uses npm.", {
      supersedes: docIdOf(old),
    });

    const result = await store.purgeSuperseded();
    expect(result.removed).toBe(1);
    expect(result.bytes).toBeGreaterThan(0);
    expect(entryFiles()).toEqual([`${idOf(current)}.md`]);
  });

  it("is a no-op when nothing is superseded", async () => {
    await store.writeEntry("This repo uses pnpm.");
    const result = await store.purgeSuperseded();
    expect(result.removed).toBe(0);
    expect(result.bytes).toBe(0);
    expect(entryFiles()).toHaveLength(1);
  });

  it("leaves the current facts untouched", async () => {
    const old = await store.writeEntry("The database is postgres.");
    const current = await store.writeEntry("The database is mysql.", {
      supersedes: docIdOf(old),
    });

    await store.purgeSuperseded();
    const docs = await buildCorpus(store);
    expect(docs.map((doc) => doc.docId)).toEqual([current.docId]);
    expect(existsSync(join(store.paths.entriesDir, `${idOf(old)}.md`))).toBe(
      false,
    );
  });
});
