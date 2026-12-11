import type { NormalizedBlock } from "./types.js";

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "may",
  "might",
  "shall",
  "can",
  "need",
  "must",
  "to",
  "of",
  "in",
  "for",
  "on",
  "with",
  "at",
  "by",
  "from",
  "as",
  "into",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "between",
  "under",
  "over",
  "and",
  "but",
  "or",
  "nor",
  "not",
  "so",
  "yet",
  "both",
  "either",
  "neither",
  "each",
  "every",
  "all",
  "any",
  "few",
  "more",
  "most",
  "other",
  "some",
  "such",
  "no",
  "that",
  "this",
  "these",
  "those",
  "it",
  "its",
  "i",
  "me",
  "my",
  "we",
  "our",
  "you",
  "your",
  "he",
  "him",
  "his",
  "she",
  "her",
  "they",
  "them",
  "their",
  "who",
  "which",
  "what",
  "if",
  "then",
  "than",
  "when",
  "where",
  "how",
  "just",
  "also",
]);

const CD_PREFIX_RE = /^cd\s+\S+\s*&&\s*/;
const LETTER_RE = /[\p{L}\p{N}]/u;
const PIPE_TAIL_RE =
  /\s*\|\s*(?:head|tail|sort|wc|column|tr|cut|awk|uniq|python3|node|bun)(?:\s[^|]*)?$/;
const SELF_TALK_RE = /^\s*(?i:hmm|wait|actually|oh|okay|ok|well|so)[,.!\s-]+/i;
const SKILL_BLOCK_RE = /<skill\s+name="([^"]+)"[^>]*>[\s\S]*?(?:<\/skill>|$)/g;

const TOOL_SUMMARY_FIELDS: [string, string][] = [
  ["Read", "file_path"],
  ["read", "file_path"],
  ["Edit", "file_path"],
  ["edit", "file_path"],
  ["Write", "file_path"],
  ["write", "file_path"],
  ["Glob", "pattern"],
  ["Grep", "pattern"],
];

const BASH_CAP = 120;
const TRUNCATE_USER = 256;
const TRUNCATE_ASSISTANT = 200;
const TOOL_CALLS_PER_TURN = 8;

function isWord(segment: string): boolean {
  return LETTER_RE.test(segment);
}

function truncateTokens(text: string, limit: number): string {
  const flat = text.split(/\s+/).filter(Boolean).join(" ");
  if (!flat) {
    return flat;
  }

  const segmenter = new Intl.Segmenter("en", { granularity: "word" });
  let count = 0;
  let lastEnd = 0;

  for (const { segment } of segmenter.segment(flat)) {
    if (isWord(segment) && !STOP_WORDS.has(segment.toLowerCase())) {
      count++;
      if (count > limit) {
        const truncated = flat.slice(0, lastEnd).trimEnd();
        return truncated ? `${truncated}...(truncated)` : "";
      }
    }
    lastEnd += segment.length;
  }
  return flat;
}

function stripSelfTalk(text: string): string {
  let result = text;
  for (let i = 0; i < 2; i++) {
    const stripped = result.replace(SELF_TALK_RE, "");
    if (stripped === result) {
      break;
    }
    result = stripped;
  }
  return result;
}

function safeSlice(s: string, n: number): string {
  if (n >= s.length) {
    return s;
  }
  const code = s.charCodeAt(n - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    n--;
  }
  return s.slice(0, n);
}

function compressBash(raw: string): string {
  const firstLine =
    raw
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l) ?? raw;
  let cmd = firstLine.replace(CD_PREFIX_RE, "");
  for (let i = 0; i < 3; i++) {
    const stripped = cmd.replace(PIPE_TAIL_RE, "");
    if (stripped === cmd) {
      break;
    }
    cmd = stripped;
  }
  if (cmd.length > BASH_CAP) {
    return `${safeSlice(cmd, BASH_CAP - 3)}...`;
  }
  return cmd;
}

function toolOneLiner(name: string, args: unknown): string {
  const obj =
    args && typeof args === "object" ? (args as Record<string, unknown>) : {};

  for (const [tool, field] of TOOL_SUMMARY_FIELDS) {
    if (name === tool && typeof obj[field] === "string") {
      return `* ${name} "${obj[field]}"`;
    }
  }

  for (const key of ["path", "file_path", "filePath", "file"]) {
    if (typeof obj[key] === "string") {
      return `* ${name} "${obj[key]}"`;
    }
  }

  if (name === "bash" || name === "Bash") {
    const raw = (
      typeof obj.command === "string"
        ? obj.command
        : typeof obj.description === "string"
          ? obj.description
          : ""
    ) as string;
    const cmd = compressBash(raw);
    return cmd ? `* ${name} "${cmd}"` : `* ${name}`;
  }

  if (typeof obj.query === "string") {
    const q = obj.query as string;
    const clipped = q.length > 60 ? `${safeSlice(q, 57)}...` : q;
    return `* ${name} "${clipped}"`;
  }

  return `* ${name}`;
}

function collapseSkillText(text: string): string {
  return text.replace(SKILL_BLOCK_RE, (_, name: string) => `[skill: ${name}]`);
}

export interface BriefSection {
  header: string;
  lines: string[];
}

function buildBriefSections(
  blocks: NormalizedBlock[],
  truncateUser: number,
  truncateAssistant: number,
): BriefSection[] {
  const sections: BriefSection[] = [];
  let lastHeader: string | null = null;

  for (const b of blocks) {
    const item = buildItem(b, truncateUser, truncateAssistant);
    if (!item) {
      if (b.kind === "user" || b.kind === "bash") {
        lastHeader = "[user]";
      }
      continue;
    }

    const [header, line] = item;
    if (lastHeader === header && sections.length > 0) {
      sections[sections.length - 1]!.lines.push(line);
    } else {
      sections.push({ header, lines: [line] });
    }
    lastHeader = header;
  }
  return sections;
}

function buildItem(
  b: NormalizedBlock,
  truncateUser: number,
  truncateAssistant: number,
): [string, string] | null {
  switch (b.kind) {
    case "user": {
      if (!b.text.trim()) {
        return null;
      }
      const collapsed = collapseSkillText(b.text);
      const truncated = truncateTokens(collapsed, truncateUser);
      return truncated ? ["[user]", `${truncated} (#${b.sourceIndex})`] : null;
    }
    case "bash": {
      const cmd = compressBash(b.command);
      return cmd ? ["[user]", `$ ${cmd} (#${b.sourceIndex})`] : null;
    }
    case "assistant": {
      const stripped = stripSelfTalk(b.text);
      const truncated = truncateTokens(stripped, truncateAssistant);
      return truncated
        ? ["[assistant]", `${truncated} (#${b.sourceIndex})`]
        : null;
    }
    case "toolCall": {
      const name = b.name.trim();
      if (!name) {
        return null;
      }
      const summary = toolOneLiner(name, b.args);
      return ["[assistant]", `${summary} (#${b.sourceIndex})`];
    }
    case "toolResult":
      return null;
  }
}

function stripRefSuffix(line: string): [string, string] {
  const idx = line.lastIndexOf(" (#");
  if (idx >= 0 && line.endsWith(")")) {
    return [line.slice(0, idx), line.slice(idx + 3, -1)];
  }
  return [line, ""];
}

const MERGED_RE = /^(.*) \((#[\d, #]+)\) x(\d+)$/;
const SINGLE_RE = /^(.*) \(#(\d+)\)$/;

function collapseToolLines(sections: BriefSection[]): void {
  for (const sec of sections) {
    if (sec.header !== "[assistant]") {
      continue;
    }
    const out: string[] = [];

    for (const line of sec.lines) {
      if (!line.startsWith("* ")) {
        out.push(line);
        continue;
      }

      const [base, refNum] = stripRefSuffix(line);
      const last = out[out.length - 1];
      if (last) {
        const merged = MERGED_RE.exec(last);
        if (merged && merged[1] === base) {
          out[out.length - 1] =
            `${base} (${merged[2]}, #${refNum}) x${Number(merged[3]) + 1}`;
          continue;
        }
        const single = SINGLE_RE.exec(last);
        if (single && single[1] === base) {
          out[out.length - 1] = `${base} (#${single[2]}, #${refNum}) x2`;
          continue;
        }
      }
      out.push(line);
    }
    sec.lines = out;
  }
}

function capToolCallsPerTurn(sections: BriefSection[]): void {
  for (const sec of sections) {
    if (sec.header !== "[assistant]") {
      continue;
    }
    const toolIdxs = sec.lines
      .map((l, i) => (l.startsWith("* ") ? i : -1))
      .filter((i) => i >= 0);

    if (toolIdxs.length <= TOOL_CALLS_PER_TURN) {
      continue;
    }

    const dropCount = toolIdxs.length - TOOL_CALLS_PER_TURN;
    const dropSet = new Set(toolIdxs.slice(0, dropCount));
    const firstKept = toolIdxs[dropCount];

    const next: string[] = [];
    let inserted = false;
    for (let i = 0; i < sec.lines.length; i++) {
      if (dropSet.has(i)) {
        continue;
      }
      if (!inserted && i === firstKept) {
        next.push(`* (${dropCount} earlier tool-call entries omitted)`);
        inserted = true;
      }
      next.push(sec.lines[i]!);
    }
    sec.lines = next;
  }
}

export function stringifyBrief(sections: BriefSection[]): string {
  const out: string[] = [];

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i]!;
    if (i > 0) {
      const prev = sections[i - 1]!;
      const prevIsTools =
        prev.header === "[assistant]" &&
        prev.lines.every((l) => l.startsWith("* "));
      const curIsTools =
        sec.header === "[assistant]" &&
        sec.lines.every((l) => l.startsWith("* "));
      if (!(prevIsTools && curIsTools)) {
        out.push("");
      }
    }
    out.push(sec.header);
    for (const line of sec.lines) {
      out.push(line);
    }
  }
  return out.join("\n");
}

export function compileBrief(blocks: NormalizedBlock[]): string {
  return compileBriefWithLimits(blocks, TRUNCATE_USER, TRUNCATE_ASSISTANT);
}

export function compileBriefWithLimits(
  blocks: NormalizedBlock[],
  truncateUser: number,
  truncateAssistant: number,
): string {
  const sections = buildBriefSections(blocks, truncateUser, truncateAssistant);
  collapseToolLines(sections);
  capToolCallsPerTurn(sections);
  return stringifyBrief(sections);
}
