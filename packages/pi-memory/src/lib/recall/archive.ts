import type { Stats } from "node:fs";
import { type FileHandle, open, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** One session file in pi's archive. */
export interface SessionArchiveEntry {
  /** Absolute path of the session file. */
  path: string;
  /** The session id. */
  id: string;
  /** The encoded project directory name, e.g. `--home-mmb-code-foo--`. */
  project: string;
  /** The working directory the session ran in. */
  cwd: string;
  /** The session start timestamp (UTC, as stored). */
  timestamp: string;
  /** The local calendar day, `YYYY-MM-DD`. */
  date: string;
}

/**
 * The directory name pi encodes a cwd into.
 *
 * Mirrors pi's own encoding so the archive can be matched back to a project:
 * the leading separator is dropped, the remaining separators become dashes,
 * and the name is wrapped in `--`.
 */
export function encodeProjectDir(cwd: string): string {
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/** The root of pi's session archive. */
export function sessionArchiveRoot(): string {
  return join(getAgentDir(), "sessions");
}

/** The local calendar day of an ISO timestamp. */
const localDay = (timestamp: string): string => {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

interface CachedHeader {
  mtimeMs: number;
  size: number;
  entry: SessionArchiveEntry;
}

const headerCache = new Map<string, CachedHeader>();

/**
 * The most a session header may be.
 *
 * A header is one JSON line — the transcript follows it. The cap keeps a
 * malformed file (no newline at all) from being read into memory whole.
 */
const MAX_HEADER_BYTES = 1024 * 1024;

/**
 * Read a session file's header without parsing the transcript.
 *
 * Only the first line is read — the transcript can be megabytes. The line is
 * read in chunks, because a header can be longer than one read: a long
 * `cwd` alone can push it past 4 KB, and a truncated line is not valid JSON.
 */
async function readSessionHeader(
  path: string,
  project: string,
): Promise<SessionArchiveEntry | null> {
  let handle: FileHandle;
  try {
    handle = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const chunks: Buffer[] = [];
    const chunk = Buffer.alloc(4096);
    let size = 0;
    let newline = -1;
    while (newline < 0) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, size);
      if (bytesRead === 0) {
        break;
      }
      const slice = chunk.subarray(0, bytesRead);
      newline = slice.indexOf(0x0a);
      // Copy: the slice views the shared read buffer, and the next read
      // overwrites it.
      chunks.push(
        Buffer.from(newline >= 0 ? slice.subarray(0, newline) : slice),
      );
      size += bytesRead;
      if (size > MAX_HEADER_BYTES) {
        return null;
      }
    }
    // Decode the whole line at once: a multi-byte character split across two
    // reads would not survive being decoded twice.
    const firstLine = Buffer.concat(chunks).toString("utf-8");
    if (!firstLine) {
      return null;
    }
    const header = JSON.parse(firstLine) as {
      type?: string;
      id?: string;
      timestamp?: string;
      cwd?: string;
    };
    if (header.type !== "session" || !header.id || !header.timestamp) {
      return null;
    }
    return {
      path,
      id: header.id,
      project,
      cwd: header.cwd ?? "",
      timestamp: header.timestamp,
      date: localDay(header.timestamp),
    };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * List every session in the archive.
 *
 * The header of each file is read once and cached against its mtime and size,
 * so a repeated scan only pays for the directory listing.
 */
export async function listSessionArchive(
  root: string = sessionArchiveRoot(),
): Promise<SessionArchiveEntry[]> {
  const entries: SessionArchiveEntry[] = [];
  let projects: string[];
  try {
    projects = (await readdir(root, { withFileTypes: true }))
      .filter((dirent) => dirent.isDirectory())
      .map((dirent) => dirent.name);
  } catch {
    return entries;
  }

  for (const project of projects) {
    const projectDir = join(root, project);
    let files: string[];
    try {
      files = (await readdir(projectDir)).filter((name) =>
        name.endsWith(".jsonl"),
      );
    } catch {
      continue;
    }
    for (const name of files) {
      const path = join(projectDir, name);
      let info: Stats;
      try {
        info = await stat(path);
      } catch {
        continue;
      }
      const cached = headerCache.get(path);
      if (
        cached &&
        cached.mtimeMs === info.mtimeMs &&
        cached.size === info.size
      ) {
        entries.push(cached.entry);
        continue;
      }
      const entry = await readSessionHeader(path, project);
      if (!entry) {
        // A failed read is **not** cached: it may be transient (a permission
        // that comes back, a file still being written), and caching the
        // failure would hide the session until the file itself changes.
        continue;
      }
      headerCache.set(path, {
        mtimeMs: info.mtimeMs,
        size: info.size,
        entry,
      });
      entries.push(entry);
    }
  }

  return entries.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
}

/** The session file name pi writes for a session. */
export const sessionFileName = (id: string, timestamp: string): string =>
  `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`;

/** The display name of a session file, without the directory. */
export const sessionLabel = (entry: SessionArchiveEntry): string =>
  `${entry.date} ${basename(entry.path)}`;
