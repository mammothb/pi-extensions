import { createHash, randomBytes } from "node:crypto";
import type { Curation } from "./types";

/**
 * Stamp comment that opens every generated entry:
 *
 * ```
 * <!-- 2026-02-15 14:30:00 [a1b2c3d4] -->
 * ```
 *
 * The optional leading label lets the lifecycle writers (Phase 7) mark
 * special blocks such as `<!-- HANDOFF 2026-02-15 14:30:00 [a1b2c3d4] -->`.
 */
const STAMP_RE =
  /^<!--\s*(?:([A-Z][A-Z0-9 _-]*)\s+)?(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s+\[([^\]]*)\]\s*-->$/;

/** A parsed stamp comment. */
export interface Stamp {
  /** The comment line verbatim. */
  raw: string;
  /** The optional label — `HANDOFF`, `SESSION`. */
  label: string | null;
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string;
  /** Local wall time, `HH:MM:SS`. */
  time: string;
  /** Session token (usually the first 8 chars of the session id). */
  token: string;
  /** Local timestamp, `YYYY-MM-DDTHH:MM:SS`. */
  timestamp: string;
}

/** A contiguous run of lines between two stamps. */
export interface Block {
  /** The opening stamp, or null for content before the first stamp. */
  stamp: Stamp | null;
  /** The body, trailing whitespace trimmed. */
  text: string;
  /** 1-based line number of the block's first line. */
  startLine: number;
  /** 1-based line number of the block's last line. */
  endLine: number;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

/**
 * Strip a UTF-8 BOM and normalize CRLF / CR line endings to LF.
 * Hand-edited files carry both, and the store must not care.
 */
export function normalizeText(content: string): string {
  const withoutBom = content.startsWith("\uFEFF") ? content.slice(1) : content;
  return withoutBom.replace(/\r\n?/g, "\n");
}

/** Normalize an entry body: no BOM, LF endings, no surrounding blank space. */
export function normalizeBody(content: string): string {
  return normalizeText(content).trim();
}

/** Local calendar day of `date` — never UTC. */
export function dateStr(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Local wall time of `date`. */
export function timeStr(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** Today's local calendar day, `YYYY-MM-DD`. */
export function todayStr(now: Date = new Date()): string {
  return dateStr(now);
}

/** Yesterday's local calendar day, `YYYY-MM-DD`. */
export function yesterdayStr(now: Date = new Date()): string {
  const shifted = new Date(now.getTime());
  shifted.setDate(shifted.getDate() - 1);
  return dateStr(shifted);
}

/**
 * True when `value` is a `YYYY-MM-DD` string naming a day that exists.
 * `2026-02-30` is rejected — the date must survive a real calendar check.
 */
export function isValidDateStr(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const probe = new Date(year, month - 1, day);
  return (
    probe.getFullYear() === year &&
    probe.getMonth() === month - 1 &&
    probe.getDate() === day
  );
}

/**
 * The 8-character token that identifies the session inside a stamp.
 * Falls back to random hex when no usable session id is supplied, so the
 * caller must compute the token once and reuse it for the stamp and the id.
 *
 * A shorter session id is padded: the token is part of the entry id, and
 * the id pattern requires eight characters.
 */
export function sessionToken(sessionId?: string): string {
  const cleaned = (sessionId ?? "").toLowerCase().replace(/[^0-9a-z]/g, "");
  return cleaned.slice(0, 8).padEnd(8, "0") || randomBytes(4).toString("hex");
}

/** Format the stamp comment for `date` and `token`. */
/**
 * Format the stamp comment for `date` and `token`.
 *
 * `label` marks a special block — the lifecycle writers use `HANDOFF` and
 * `SESSION` — and is parsed back out of the stamp.
 */
export function formatStamp(date: Date, token: string, label?: string): string {
  return label
    ? `<!-- ${label} ${dateStr(date)} ${timeStr(date)} [${token}] -->`
    : `<!-- ${dateStr(date)} ${timeStr(date)} [${token}] -->`;
}

/** Parse a stamp comment. Returns null when the line is not a stamp. */
export function parseStamp(line: string): Stamp | null {
  const match = STAMP_RE.exec(line.trim());
  if (!match) {
    return null;
  }
  const [, label, date, time, token] = match;
  return {
    raw: line,
    label: label ?? null,
    date: date as string,
    time: time as string,
    token: token as string,
    timestamp: `${date}T${time}`,
  };
}

/**
 * Split stamped content into blocks. The block boundaries are the stamps:
 * an entry runs from its stamp to the next one. Content before the first
 * stamp becomes an unstamped block so hand-written preambles survive.
 */
export function splitBlocks(content: string): Block[] {
  const lines = normalizeText(content).split("\n");
  const blocks: Block[] = [];

  let stamp: Stamp | null = null;
  let startLine = 1;
  let body: string[] = [];

  const flush = (): void => {
    const trimmed = trimTrailingBlank(body);
    const text = trimmed.join("\n").trim();
    if (stamp || text.length > 0) {
      blocks.push({
        stamp,
        text,
        startLine,
        endLine: stamp ? startLine + trimmed.length : trimmed.length,
      });
    }
    stamp = null;
    body = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const parsed = parseStamp(line);
    if (parsed) {
      flush();
      stamp = parsed;
      startLine = i + 1;
      continue;
    }
    body.push(line);
  }
  flush();

  return blocks;
}

const trimTrailingBlank = (lines: string[]): string[] => {
  let end = lines.length;
  while (end > 0 && (lines[end - 1] ?? "").trim() === "") {
    end--;
  }
  return lines.slice(0, end);
};

/**
 * Curation priority of an entry body: `!high` promotes, `!low` demotes.
 * Both are plain tokens, so they are visible in the raw markdown.
 */
export function parseCuration(text: string): Curation {
  if (/(?:^|\s)!high(?=\s|$)/i.test(text)) {
    return "high";
  }
  if (/(?:^|\s)!low(?=\s|$)/i.test(text)) {
    return "low";
  }
  return "normal";
}

/**
 * The docid of an entry: the first 8 hex chars of the SHA-256 of its body.
 * Content-derived, so it survives a move and dedupes identical content.
 */
export function docIdFor(text: string): string {
  return createHash("sha256")
    .update(normalizeBody(text), "utf-8")
    .digest("hex")
    .slice(0, 8);
}
