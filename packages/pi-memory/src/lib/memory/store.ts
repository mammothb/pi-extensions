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
  formatStamp,
  isValidDateStr,
  normalizeBody,
  normalizeText,
  parseCuration,
  parseStamp,
  sessionToken,
  splitBlocks,
} from "./entries";
import {
  entryFileName,
  formatEntryId,
  isValidEntryId,
  parseEntryFileName,
} from "./paths";
import {
  entryDocId,
  parseSupersedeMarkers,
  supersedesMarker,
  withMarker,
} from "./supersede";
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
  /**
   * The docId of the entry this one replaces. The marker is written into the
   * new entry; the old entry is marked separately (see `markSuperseded`).
   */
  supersedes?: string;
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
  meta: {
    kind: EntryKind;
    date: string;
    source: string;
    id: string;
    superseded?: boolean;
  },
): Entry => ({
  id: meta.id,
  docId: entryDocId(block.text),
  kind: meta.kind,
  date: block.stamp?.date ?? meta.date,
  stamp: block.stamp?.raw ?? null,
  label: block.stamp?.label ?? null,
  superseded: meta.superseded ?? false,
  supersededBy: null,
  supersedes: parseSupersedeMarkers(block.text).supersedes ?? null,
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
   * a fresh entry takes its place and the old one is removed. When the store
   * is empty this behaves like `writeEntry`.
   *
   * The replacement is written **first**: if the write fails (a full disk,
   * for instance) the previous entry is still there. The removal and the
   * write happen under one queue slot, so no writer can slip in between them.
   */
  async overwriteLatest(
    content: string,
    options: WriteOptions = {},
  ): Promise<WriteResult> {
    return withFileMutationQueue(this.paths.entriesDir, async () => {
      const latest = await this.latestEntryId();
      const result = await this.writeEntryLocked(content, options);
      if (latest) {
        await rm(join(this.paths.entriesDir, `${latest}.md`), { force: true });
      }
      return result;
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

    // The predecessor is resolved *before* the successor is written: with
    // the same content both share a docId, and afterwards the lookup would
    // find the successor and mark it superseded instead.
    const predecessor = options.supersedes
      ? await this.findByDocId(options.supersedes)
      : null;

    const stamp = formatStamp(now, token);
    const marker = options.supersedes
      ? supersedesMarker(options.supersedes)
      : null;
    const entry = body ? `${stamp}\n${body}\n` : `${stamp}\n`;
    const file = marker ? withMarker(entry, marker) : entry;
    await writeFileAtomic(path, file);

    const docId = entryDocId(body);
    if (predecessor) {
      // Two-sided: the new entry points back, the old one points forward.
      // Without the second half the lineage is one-sided and the old entry
      // would still be injected as if it were current.
      await this.markEntrySuperseded(predecessor);
    }

    return {
      target: "long_term" as const,
      path,
      id,
      docId,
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
      docId: entryDocId(body),
      bytes: Buffer.byteLength(block, "utf-8"),
    };
  }

  /** Read one long-term entry by id. Returns null when it does not exist. */
  async readEntry(id: string, superseded = false): Promise<Entry | null> {
    if (!isValidEntryId(id)) {
      return null;
    }
    const path = join(this.paths.entriesDir, entryFileName(id, superseded));
    const raw = await readFileIfExists(path);
    if (raw === null) {
      return null;
    }
    // A curated entry is an opening header line plus a body. The body may
    // contain a line that looks like a stamp ("Investigation:\\n<!-- ... -->"),
    // so only the first line is the header — the rest is the body.
    const normalized = normalizeText(raw);
    const newline = normalized.indexOf("\n");
    const headerLine =
      newline === -1 ? normalized : normalized.slice(0, newline);
    const body = newline === -1 ? "" : normalized.slice(newline + 1);
    const block: Block = {
      stamp: parseStamp(headerLine),
      text: body.trim(),
      startLine: 1,
      endLine: normalized.split("\n").length,
    };
    return entryFromBlock(block, {
      kind: "long_term",
      date: id.slice(0, 10),
      source: path,
      id,
      superseded,
    });
  }

  /**
   * The current curated entries, newest first.
   *
   * Superseded entries are not listed: their file name says so, so they are
   * skipped without ever being read.
   */
  async listEntries(): Promise<Entry[]> {
    const names = await readdir(this.paths.entriesDir).catch(
      () => [] as string[],
    );
    const entries: Entry[] = [];
    for (const name of names) {
      const parsed = parseEntryFileName(name);
      if (!parsed || parsed.superseded) {
        continue;
      }
      const entry = await this.readEntry(parsed.id);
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

  /**
   * Mark an entry as superseded by a newer one.
   *
   * A rename: `<id>.md` becomes `<id>.superseded.md`. The contents — and
   * therefore the entry's identity — are untouched, so un-marking it by hand
   * (renaming it back) restores it exactly.
   */
  async markSuperseded(docId: string, _newDocId: string): Promise<boolean> {
    const entry = await this.findByDocId(docId);
    if (!entry) {
      return false;
    }
    return this.markEntrySuperseded(entry);
  }

  /** Move a curated entry aside, under its own file's queue. */
  private async markEntrySuperseded(entry: Entry): Promise<boolean> {
    if (entry.kind !== "long_term") {
      return false;
    }
    if (entry.superseded) {
      return true;
    }
    const from = entry.source;
    const to = join(this.paths.entriesDir, entryFileName(entry.id, true));
    await withFileMutationQueue(from, async () => {
      await rename(from, to);
    });
    return true;
  }

  /** Find an entry by its docId, in the curated store or in a daily log. */
  async findByDocId(docId: string): Promise<Entry | null> {
    for (const entry of await this.listEntries()) {
      if (entry.docId === docId) {
        return entry;
      }
    }
    for (const entry of await this.listSuperseded()) {
      if (entry.docId === docId) {
        return entry;
      }
    }
    const daily = await this.listDaily();
    for (const date of daily.dates) {
      const read = await this.readDaily(date);
      for (const entry of read?.entries ?? []) {
        if (entry.docId === docId) {
          return entry;
        }
      }
    }
    return null;
  }

  /** The curated entries that were replaced by a later one. */
  async listSuperseded(): Promise<Entry[]> {
    const names = await readdir(this.paths.entriesDir).catch(
      () => [] as string[],
    );
    const superseded: Entry[] = [];
    for (const name of names) {
      const parsed = parseEntryFileName(name);
      if (!parsed?.superseded) {
        continue;
      }
      const entry = await this.readEntry(parsed.id, true);
      if (entry) {
        superseded.push(entry);
      }
    }
    return superseded.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }

  /**
   * Delete every entry whose text contains `match` (case-insensitive).
   *
   * A hard delete: the curated file is removed, or the stamped block is cut
   * out of its daily log. Nothing is kept — unless the user keeps their own
   * backups.
   */
  async forget(match: string): Promise<Entry[]> {
    const needle = match.trim().toLowerCase();
    if (!needle) {
      return [];
    }
    const removed: Entry[] = [];

    for (const entry of await this.listEntries()) {
      if (entry.text.toLowerCase().includes(needle)) {
        await this.deleteEntryFile(entry.source);
        removed.push(entry);
      }
    }
    for (const entry of await this.listSuperseded()) {
      if (entry.text.toLowerCase().includes(needle)) {
        await this.deleteEntryFile(entry.source);
        removed.push(entry);
      }
    }
    const daily = await this.listDaily();
    for (const date of daily.dates) {
      const read = await this.readDaily(date);
      for (const entry of read?.entries ?? []) {
        if (!entry.text.toLowerCase().includes(needle)) {
          continue;
        }
        if (await this.deleteDailyBlock(date, entry.docId)) {
          removed.push(entry);
        }
      }
    }
    return removed;
  }

  /**
   * Delete every superseded entry.
   *
   * Safe by construction: the fact survives in the entry that replaced it —
   * only the old wording goes.
   */
  async purgeSuperseded(): Promise<{ removed: number; bytes: number }> {
    const entries = await this.listSuperseded();
    let bytes = 0;
    for (const entry of entries) {
      const raw = await readFileIfExists(entry.source);
      bytes += raw ? Buffer.byteLength(raw, "utf-8") : 0;
      await this.deleteEntryFile(entry.source);
    }
    return { removed: entries.length, bytes };
  }

  /** Delete an entry — a curated file, or a block inside a daily log. */
  async deleteEntry(docId: string): Promise<boolean> {
    const entry = await this.findByDocId(docId);
    if (!entry) {
      return false;
    }
    if (entry.kind === "long_term") {
      await this.deleteEntryFile(entry.source);
      return true;
    }
    return this.deleteDailyBlock(entry.date, docId);
  }

  /** Remove one entry file. */
  async deleteEntryFile(path: string): Promise<void> {
    await withFileMutationQueue(path, async () => {
      // `force` ignores a missing file; anything else (a permission
      // problem, a busy mount) is a real failure and must not be reported
      // as a deletion.
      await rm(path, { force: true });
    });
  }

  /** Remove one stamped block from a daily log. */
  async deleteDailyBlock(date: string, docId: string): Promise<boolean> {
    const path = join(this.paths.dailyDir, `${date}.md`);
    // The read, the removal and the rewrite happen under the same queue
    // slot as `appendDaily`: reading outside it would let a concurrent
    // append land between the read and the rewrite, and the rewrite would
    // drop it.
    return withFileMutationQueue(path, async () => {
      const raw = await readFileIfExists(path);
      if (raw === null) {
        return false;
      }
      // Both operations work on the same normalized text, so the block
      // offsets and the line offsets agree (CR-only endings included).
      const normalized = normalizeText(raw);
      const lines = normalized.split("\n");
      const blocks = splitBlocks(normalized);
      const target = blocks.find((block) => entryDocId(block.text) === docId);
      if (!target) {
        return false;
      }

      // Drop the block's lines (the stamp and the body).
      const start = target.startLine - 1;
      const end = target.endLine;
      const kept = [...lines.slice(0, start), ...lines.slice(end)];
      const next = `${kept
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trimEnd()}\n`;
      await writeFileAtomic(path, next);
      return true;
    });
  }

  /** Replace a file's contents, under that file's mutation queue. */
  async replaceEntryFile(path: string, content: string): Promise<void> {
    await withFileMutationQueue(path, async () => {
      await writeFileAtomic(path, content);
    });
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
      docId: entryDocId(body),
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
  return `${date}T${time.replace(/:/g, "-")}-${entryDocId(block.text)}`;
};
