import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { expandTilde } from "@mammothb/pi-shared";
import { loadSettings } from "../compact/settings";
import { dateStr, timeStr } from "./entries";
import type { StorePaths } from "./types";

/** Env var that overrides the memory store root. */
export const MEMORY_DIR_ENV = "PI_MEMORY_DIR";

/** Directory name of the store inside the agent dir. */
export const MEMORY_DIR_NAME = "memory";

export interface MemoryDirOptions {
  /** Env to read `PI_MEMORY_DIR` from. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Settings to read `memoryDir` from. Defaults to the settings file. */
  settings?: { memoryDir?: string | null };
}

/**
 * Resolve the memory store root.
 *
 * Precedence: env override → settings file → built-in default
 * (`<agent dir>/memory`, which honours pi's `--agent-dir`).
 */
export function resolveMemoryDir(options: MemoryDirOptions = {}): string {
  const env = options.env ?? process.env;
  const fromEnv = env[MEMORY_DIR_ENV]?.trim();
  if (fromEnv) {
    return resolve(expandTilde(fromEnv));
  }

  const settings = options.settings ?? loadSettings();
  const fromSettings = settings.memoryDir?.trim();
  if (fromSettings) {
    return resolve(expandTilde(fromSettings));
  }

  return join(getAgentDir(), MEMORY_DIR_NAME);
}

/** The paths of a store rooted at `root`. */
export function storePaths(root: string): StorePaths {
  return {
    root,
    entriesDir: join(root, "entries"),
    dailyDir: join(root, "daily"),
    scratchpadFile: join(root, "SCRATCHPAD.md"),
  };
}

/**
 * Create the store layout if it is missing: `entries/`, `daily/` and an empty
 * `SCRATCHPAD.md`. Idempotent — existing files are never touched.
 */
export function ensureStoreLayout(paths: StorePaths): void {
  mkdirSync(paths.entriesDir, { recursive: true });
  mkdirSync(paths.dailyDir, { recursive: true });
  if (!existsSync(paths.scratchpadFile)) {
    writeFileSync(paths.scratchpadFile, "", "utf-8");
  }
}

/**
 * Entry id: `<YYYY-MM-DDTHH-mm-ss-SSS>-<token>`, e.g.
 * `2026-02-15T14-30-00-123-a1b2c3d4`. Unique per write and sortable by
 * creation time, which is what lets the store list entries newest-first with
 * a plain string comparison.
 */
export function formatEntryId(date: Date, token: string): string {
  const millis = String(date.getMilliseconds()).padStart(3, "0");
  return `${dateStr(date)}T${timeStr(date).replace(/:/g, "-")}-${millis}-${token}`;
}

/** Entry ids are `<date>T<time>-<millis>-<token>`. */
export const ENTRY_ID_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}-[0-9a-z]{8}$/;

/** True when `id` is a well-formed entry id (and therefore safe to join). */
export function isValidEntryId(id: string): boolean {
  return ENTRY_ID_RE.test(id);
}

/**
 * The suffix that marks a superseded entry file.
 *
 * The superseded state lives in the *file name*, not in the entry body: a
 * store can tell what is superseded from a directory listing, without
 * reading (and parsing) every entry. Marking is then a rename, which leaves
 * the entry's contents — and therefore its identity — untouched, so
 * un-marking it by hand is a rename back.
 */
export const SUPERSEDED_SUFFIX = ".superseded";

/** The file name of an entry: `<id>.md`, or `<id>.superseded.md`. */
export function entryFileName(id: string, superseded = false): string {
  return `${id}${superseded ? SUPERSEDED_SUFFIX : ""}.md`;
}

/**
 * Split an entry file name into its id and superseded state.
 *
 * Returns null for anything that is not a well-formed entry file.
 */
export function parseEntryFileName(
  name: string,
): { id: string; superseded: boolean } | null {
  if (!name.endsWith(".md")) {
    return null;
  }
  const stem = name.slice(0, -3);
  const superseded = stem.endsWith(SUPERSEDED_SUFFIX);
  const id = superseded ? stem.slice(0, -SUPERSEDED_SUFFIX.length) : stem;
  return isValidEntryId(id) ? { id, superseded } : null;
}
