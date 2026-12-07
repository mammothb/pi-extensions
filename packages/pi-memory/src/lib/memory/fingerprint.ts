import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import type { StorePaths } from "./types";

/** The state of one file in the store. */
export interface StoreFileState {
  /** Path relative to the store root. */
  path: string;
  /** Modification time in milliseconds. */
  mtimeMs: number;
  /** Size in bytes. */
  size: number;
}

/** A snapshot of the store's files. */
export interface StoreFingerprint {
  /** Per-file state, keyed by the path relative to the store root. */
  files: Map<string, StoreFileState>;
  /** A hash over (path, mtime, size) — cheap to compare. */
  hash: string;
}

/** What changed between two fingerprints. */
export interface StoreChanges {
  added: string[];
  modified: string[];
  removed: string[];
}

const listFiles = async (dir: string, root: string): Promise<string[]> => {
  try {
    const names = await readdir(dir);
    return names
      .filter((name) => !name.startsWith("."))
      .map((name) => join(dir, name))
      .filter((path) => relative(root, path).length > 0);
  } catch {
    return [];
  }
};

/**
 * Fingerprint the store: one `readdir` + one `stat` per file.
 *
 * The fingerprint covers the entries, the daily logs and the scratchpad — the
 * three things the injected block is built from. It is deliberately cheap:
 * it runs on every turn.
 */
export async function fingerprintStore(
  paths: StorePaths,
): Promise<StoreFingerprint> {
  const candidates = [
    ...(await listFiles(paths.entriesDir, paths.root)),
    ...(await listFiles(paths.dailyDir, paths.root)),
    paths.scratchpadFile,
  ];

  const files = new Map<string, StoreFileState>();
  for (const path of candidates) {
    try {
      const info = await stat(path);
      if (!info.isFile()) {
        continue;
      }
      const rel = relative(paths.root, path).split("\\").join("/");
      files.set(rel, { path: rel, mtimeMs: info.mtimeMs, size: info.size });
    } catch {
      // The file vanished between the listing and the stat — ignore it.
    }
  }

  const hash = hashFingerprint(files);

  return { files, hash };
}

/** The hash over (path, mtime, size) — cheap to compare. */
export function hashFingerprint(files: Map<string, StoreFileState>): string {
  return createHash("sha256")
    .update(
      [...files.values()]
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((file) => `${file.path}:${file.mtimeMs}:${file.size}`)
        .join("\n"),
    )
    .digest("hex")
    .slice(0, 16);
}

/** Compare two fingerprints. */
export function diffFingerprints(
  previous: StoreFingerprint | null,
  current: StoreFingerprint,
): StoreChanges {
  const changes: StoreChanges = { added: [], modified: [], removed: [] };
  if (!previous) {
    return changes;
  }

  for (const [path, file] of current.files) {
    const before = previous.files.get(path);
    if (!before) {
      changes.added.push(path);
    } else if (before.mtimeMs !== file.mtimeMs || before.size !== file.size) {
      changes.modified.push(path);
    }
  }
  for (const path of previous.files.keys()) {
    if (!current.files.has(path)) {
      changes.removed.push(path);
    }
  }

  changes.added.sort();
  changes.modified.sort();
  changes.removed.sort();
  return changes;
}

/** True when nothing changed. */
export const isEmptyChange = (changes: StoreChanges): boolean =>
  changes.added.length === 0 &&
  changes.modified.length === 0 &&
  changes.removed.length === 0;
