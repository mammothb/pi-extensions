import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import {
  type Block,
  dateStr,
  docIdFor,
  formatStamp,
  isValidDateStr,
  normalizeBody,
  parseCuration,
  sessionToken,
  splitBlocks,
} from "./entries";
import { formatEntryId, isValidEntryId } from "./paths";
import type {
  Entry,
  EntryKind,
  ReadResult,
  StorePaths,
  WriteResult,
} from "./types";

export interface WriteOptions {
  /** Clock — injected in tests. */
  now?: Date;
  /** Session id recorded in the stamp. Random when absent. */
  sessionId?: string;
  /** A label for the stamp, e.g. `HANDOFF`. */
  label?: string;
}

const readFileIfExists = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
};

/** Write `content` to `path` via a temp file and a rename — never a partial file. */
export const writeFileAtomic = async (
  path: string,
  content: string,
): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  const temp = join(
    dirname(path),
    `.${basename(path)}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`,
  );
  try {
    await writeFile(temp, content, "utf-8");
    await rename(temp, path);
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
};

const entryFromBlock = (
  block: Block,
  meta: { kind: EntryKind; date: string; source: string; id: string },
): Entry => ({
  id: meta.id,
  docId: docIdFor(block.text),
  kind: meta.kind,
  date: block.stamp?.date ?? meta.date,
  stamp: block.stamp?.raw ?? null,
  label: block.stamp?.label ?? null,
  createdAt: block.stamp?.timestamp ?? null,
  sessionId: block.stamp?.token ?? null,
  text: block.text,
  curation: parseCuration(block.text),
  source: meta.source,
  line: block.startLine,
});

/**
 * The durable memory store: plain markdown under `entries/`, `daily/` and
 * `SCRATCHPAD.md`.
 *
 * Every mutation goes through pi's per-file mutation queue and lands via an
 * atomic rename, so two concurrent writers cannot lose each other's update.
 */
export class MemoryStore {
  readonly paths: StorePaths;

  constructor(paths: StorePaths) {
    this.paths = paths;
  }

  /**
   * Write a curated long-term entry as a **new file**. A write never touches
   * an existing entry, so a hand edit and an agent write cannot clobber one
   * another.
   */
  async writeEntry(
    content: string,
    options: WriteOptions = {},
  ): Promise<WriteResult> {
    // All entry writes share one queue: the id is derived from the clock, so
    // two writes in the same millisecond must not race for the same name.
    return withFileMutationQueue(this.paths.entriesDir, () =>
      this.writeEntryLocked(content, options),
    );
  }

  /**
   * Replace the most recent long-term entry with `content`.
   *
   * The store keeps one file per entry, so "overwrite" means the newest one:
   * it is removed and a fresh entry takes its place. When the store is empty
   * this behaves like `writeEntry`. The removal and the write happen under one
   * queue slot, so no writer can slip in between them.
   */
  async overwriteLatest(
    content: string,
    options: WriteOptions = {},
  ): Promise<WriteResult> {
    return withFileMutationQueue(this.paths.entriesDir, async () => {
      const latest = await this.latestEntryId();
      if (latest) {
        await rm(join(this.paths.entriesDir, `${latest}.md`), { force: true });
      }
      return this.writeEntryLocked(content, options);
    });
  }

  /** Write an entry. The caller must hold the entries-dir queue. */
  private async writeEntryLocked(
    content: string,
    options: WriteOptions = {},
  ): Promise<WriteResult> {
    const body = normalizeBody(content);
    const token = sessionToken(options.sessionId);
    const base = options.now ?? new Date();

    let now = base;
    let id = formatEntryId(now, token);
    let path = join(this.paths.entriesDir, `${id}.md`);
    while (await pathExists(path)) {
      now = new Date(now.getTime() + 1);
      id = formatEntryId(now, token);
      path = join(this.paths.entriesDir, `${id}.md`);
    }

    const stamp = formatStamp(now, token);
    const file = body ? `${stamp}\n${body}\n` : `${stamp}\n`;
    await writeFileAtomic(path, file);

    return {
      target: "long_term" as const,
      path,
      id,
      docId: docIdFor(body),
      bytes: Buffer.byteLength(file, "utf-8"),
    };
  }

  /** The id of the newest entry, without reading its contents. */
  private async latestEntryId(): Promise<string | null> {
    const names = await readdir(this.paths.entriesDir).catch(
      () => [] as string[],
    );
    const ids = names
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3))
      .filter((id) => isValidEntryId(id))
      .sort();
    return ids.length > 0 ? (ids[ids.length - 1] ?? null) : null;
  }

  /** Append a stamped block to today's daily log. */
  async appendDaily(
    content: string,
    options: WriteOptions = {},
  ): Promise<WriteResult> {
    const body = normalizeBody(content);
    const token = sessionToken(options.sessionId);
    const now = options.now ?? new Date();
    const date = dateStr(now);
    const path = join(this.paths.dailyDir, `${date}.md`);
    const stamp = formatStamp(now, token, options.label);
    const block = body ? `${stamp}\n${body}\n` : `${stamp}\n`;

    await withFileMutationQueue(path, async () => {
      const existing = await readFileIfExists(path);
      const separator = existing && !existing.endsWith("\n") ? "\n" : "";
      await writeFileAtomic(path, `${existing ?? ""}${separator}${block}`);
    });

    return {
      target: "daily" as const,
      path,
      id: date,
      docId: docIdFor(body),
      bytes: Buffer.byteLength(block, "utf-8"),
    };
  }

  /** Read one long-term entry by id. Returns null when it does not exist. */
  async readEntry(id: string): Promise<Entry | null> {
    if (!isValidEntryId(id)) {
      return null;
    }
    const path = join(this.paths.entriesDir, `${id}.md`);
    const raw = await readFileIfExists(path);
    if (raw === null) {
      return null;
    }
    const block = splitBlocks(raw)[0];
    if (!block) {
      return null;
    }
    return entryFromBlock(block, {
      kind: "long_term",
      date: id.slice(0, 10),
      source: path,
      id,
    });
  }

  /** List the curated entries, newest first. */
  async listEntries(): Promise<Entry[]> {
    const names = await readdir(this.paths.entriesDir).catch(
      () => [] as string[],
    );
    const entries: Entry[] = [];
    for (const name of names) {
      if (!name.endsWith(".md")) {
        continue;
      }
      const id = name.slice(0, -3);
      if (!isValidEntryId(id)) {
        continue;
      }
      const entry = await this.readEntry(id);
      if (entry) {
        entries.push(entry);
      }
    }
    return entries.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }

  /** Read one daily log. Returns null when the day has no log. */
  async readDaily(date: string): Promise<ReadResult | null> {
    if (!isValidDateStr(date)) {
      return null;
    }
    const path = join(this.paths.dailyDir, `${date}.md`);
    const raw = await readFileIfExists(path);
    if (raw === null) {
      return null;
    }
    const entries = splitBlocks(raw).map((block) =>
      entryFromBlock(block, {
        kind: "daily",
        date,
        source: path,
        id: dailyBlockId(date, block),
      }),
    );
    return { target: "daily", text: raw, entries, dates: [] };
  }

  /** List the daily logs, newest first. */
  async listDaily(): Promise<ReadResult> {
    const names = await readdir(this.paths.dailyDir).catch(
      () => [] as string[],
    );
    const dates = names
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3))
      .filter((name) => isValidDateStr(name))
      .sort()
      .reverse();
    return { target: "list", text: null, entries: [], dates };
  }

  /** Read the scratchpad checklist. */
  async readScratchpad(): Promise<string> {
    return (await readFileIfExists(this.paths.scratchpadFile)) ?? "";
  }

  /**
   * Read → mutate → write the scratchpad under a single queue slot, so two
   * concurrent checklist edits cannot lose each other.
   *
   * `update` receives the current file contents and returns the new contents
   * plus whatever the caller wants back.
   */
  async updateScratchpad<T>(
    update: (current: string) => { content: string; result: T },
  ): Promise<{ content: string; changed: boolean; result: T }> {
    return withFileMutationQueue(this.paths.scratchpadFile, async () => {
      const current = (await readFileIfExists(this.paths.scratchpadFile)) ?? "";
      const next = update(current);
      const body = next.content.replace(/\s+$/, "");
      const file = body ? `${body}\n` : "";
      if (file !== current) {
        await writeFileAtomic(this.paths.scratchpadFile, file);
        return { content: next.content, changed: true, result: next.result };
      }
      return { content: current, changed: false, result: next.result };
    });
  }

  /** Replace the scratchpad checklist. */
  async writeScratchpad(content: string): Promise<WriteResult> {
    const body = normalizeBody(content);
    const file = body ? `${body}\n` : "";
    await withFileMutationQueue(this.paths.scratchpadFile, async () => {
      await writeFileAtomic(this.paths.scratchpadFile, file);
    });
    return {
      target: "scratchpad",
      path: this.paths.scratchpadFile,
      id: null,
      docId: docIdFor(body),
      bytes: Buffer.byteLength(file, "utf-8"),
    };
  }
}

const pathExists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw err;
  }
};

const dailyBlockId = (date: string, block: Block): string => {
  const time = block.stamp?.time ?? "00-00-00";
  return `${date}T${time.replace(/:/g, "-")}-${docIdFor(block.text)}`;
};
