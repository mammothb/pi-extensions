/** Where a memory write lands. */
export type MemoryTarget = "long_term" | "daily" | "scratchpad";

/** Which corpus an entry belongs to. */
export type EntryKind = "long_term" | "daily";

/**
 * Curation priority of an entry, taken from the `!high` / `!low` markers in
 * the body. `normal` when neither marker is present.
 */
export type Curation = "high" | "normal" | "low";

/** Resolved locations of the memory store. */
export interface StorePaths {
  /** Root of the store. */
  root: string;
  /** One file per curated long-term entry. */
  entriesDir: string;
  /** One append-only log per local calendar day. */
  dailyDir: string;
  /** The scratchpad checklist. */
  scratchpadFile: string;
}

/**
 * One memory entry — a curated long-term entry (one file) or a stamped block
 * inside a daily log.
 */
export interface Entry {
  /** Stable id: the file stem for long-term entries, `<date>T<time>-<docId>` for daily blocks. */
  id: string;
  /** 8-hex content hash of the body — the identity contract for lookups. */
  docId: string;
  kind: EntryKind;
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string;
  /** The stamp comment verbatim, or null for unstamped content. */
  stamp: string | null;
  /** The stamp's label — `HANDOFF`, `SESSION` — or null. */
  label: string | null;
  /** True when a later entry replaced this one. */
  superseded: boolean;
  /** The docId of the entry that replaced this one. */
  supersededBy: string | null;
  /** The docId of the entry this one replaces. */
  supersedes: string | null;
  /** Local timestamp from the stamp, `YYYY-MM-DDTHH:MM:SS`. */
  createdAt: string | null;
  /** Session token recorded in the stamp. */
  sessionId: string | null;
  /** The body, without the stamp. */
  text: string;
  curation: Curation;
  /** Absolute path of the file backing the entry. */
  source: string;
  /** 1-based line number of the entry's first line in `source`. */
  line: number;
}

/** Result of a write. */
export interface WriteResult {
  target: MemoryTarget;
  /** Absolute path written. */
  path: string;
  /** Entry id for long-term writes, the day (`YYYY-MM-DD`) for daily writes. */
  id: string | null;
  /** Content hash of the written body. */
  docId: string | null;
  /** Bytes written. */
  bytes: number;
}

/**
 * Result of a read. Only the fields relevant to the target are populated:
 * `text` for the single-file targets, `entries` for the entry listing and the
 * daily log, `dates` for the daily log listing.
 */
export interface ReadResult {
  target: MemoryTarget | "list";
  /** Raw file contents, when the target is a single file. */
  text: string | null;
  /** Parsed entries. */
  entries: Entry[];
  /** Available daily log dates, newest first. */
  dates: string[];
}
