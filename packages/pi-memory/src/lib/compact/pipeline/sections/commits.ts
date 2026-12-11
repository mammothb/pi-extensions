import type { NormalizedBlock } from "../types.js";

export interface CommitInfo {
  hash?: string;
  message: string;
}

const COMMIT_MSG_RE =
  /git\s+commit[^\n]*?-m\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|\$?'((?:[^'\\]|\\.)*)')/;
const HASH_RE = /\b([0-9a-fA-F]{7,12})\b/;
const BRACKET_HASH_RE = /\[\S+\s+([0-9a-fA-F]{7,12})\]/;
const RANGE_HASH_RE = /\b([0-9a-fA-F]{7,12})\.\.([0-9a-fA-F]{7,12})\b/;

export function extractCommitMessage(command: string): string | undefined {
  const caps = COMMIT_MSG_RE.exec(command);
  if (!caps) {
    return undefined;
  }
  const raw = caps[1] ?? caps[2] ?? caps[3];
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(/\\"/g, '"').replace(/\\'/g, "'").trim();
  const firstLine = cleaned.split("\n")[0]?.trim();
  return firstLine || undefined;
}

export function extractHashFromText(text: string): string | undefined {
  const bracket = BRACKET_HASH_RE.exec(text);
  if (bracket) {
    return bracket[1];
  }
  const range = RANGE_HASH_RE.exec(text);
  if (range) {
    return range[2];
  }
  const bare = HASH_RE.exec(text);
  return bare?.[1];
}

function lookAheadForHash(
  blocks: NormalizedBlock[],
  idx: number,
): string | undefined {
  const end = Math.min(idx + 4, blocks.length);
  for (let i = idx + 1; i < end; i++) {
    const b = blocks[i]!;
    if (b.kind === "toolResult" && (b.name === "Bash" || b.name === "bash")) {
      const h = extractHashFromText(b.text);
      if (h) {
        return h;
      }
    }
  }
  return undefined;
}

export function extractCommits(blocks: NormalizedBlock[]): CommitInfo[] {
  const commits: CommitInfo[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    let commit: CommitInfo | undefined;

    if (b.kind === "toolCall" && (b.name === "Bash" || b.name === "bash")) {
      const obj =
        b.args && typeof b.args === "object"
          ? (b.args as Record<string, unknown>)
          : {};
      const cmd = typeof obj.command === "string" ? obj.command : "";
      const message = extractCommitMessage(cmd);
      if (message) {
        const hash = lookAheadForHash(blocks, i);
        commit = { hash, message };
      }
    } else if (b.kind === "bash") {
      const message = extractCommitMessage(b.command);
      if (message) {
        const hash = extractHashFromText(b.output);
        commit = { hash, message };
      }
    }

    if (commit) {
      const key = `${commit.hash ?? ""}::${commit.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        commits.push(commit);
      }
    }
  }
  return commits;
}

export function formatCommits(commits: CommitInfo[], limit: number): string[] {
  const items = commits.length > limit ? commits.slice(-limit) : commits;
  return items.map((c) => (c.hash ? `${c.hash}: ${c.message}` : c.message));
}
