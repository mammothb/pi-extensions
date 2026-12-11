import type { NormalizedBlock } from "../types";
import {
  byteLength,
  bytePrefix,
  byteSlice,
  charBoundaryAtOrBefore,
  lastSpaceByteOffset,
} from "../utf8";

const TEMPLATE_SIGNAL_RE =
  /(?:^|\n)^\s*(?:For each\b|Do NOT implement\b|Analyze and propose\b|If Task\/context\b|Output:\s*$)/i;
const NON_GOAL_RE =
  /(?:^\s*[[│├└─╭╰]|```|^\s*(?:=[A-Z]+\(|function |const |let |var |import |export |class )|^(?:https?:|file:|\/[A-Za-z])|\\n|^\s*For each\b|\bin full\b[^\n]*\b(?:comments|issue|issues|PRs?|linked)\b)/i;
const NOISE_SHORT_RE =
  /^(?:ok|yes|no|sure|yeah|yep|go|hi|hey|thx|thanks|ok\b.*|y|n|k)\s*[.!?]*$/i;
const SCOPE_CHANGE_RE =
  /\b(?:instead|actually|change of plan|forget that|new task|switch to|now I want|pivot|let'?s do|stop .* and)\b/i;
const TASK_RE =
  /\b(?:fix|implement|add|create|build|refactor|debug|investigate|update|remove|delete|migrate|deploy|test|write|set up)\b/i;
const SKILL_TAG_RE = /^-?\s*<skill\s+name="([^"]+)"/;
const SKILL_CLOSE_RE = /^-?\s*<\/skill>/;
const STRIP_BULLET_RE = /^\s*(?:[-*+]|\d+\.)\s+/;

const MAX_GOAL_CHARS = 200;
const LEADING_CHARS = 200;
const MAX_INITIAL_GOALS = 6;
const MAX_SCOPE_CHANGE_LINES = 3;
const MAX_TASK_LINES = 2;
const MAX_TOTAL_GOALS = 8;
const MIN_LINE_LENGTH = 5;
const MIN_TASK_LINE = 15;

function clip(text: string, max: number): string {
  if (byteLength(text) <= max) {
    return text;
  }
  const limit = charBoundaryAtOrBefore(text, max);
  const space = lastSpaceByteOffset(text, limit);
  const end =
    space !== undefined && space > Math.floor((limit * 6) / 10) ? space : limit;
  return byteSlice(text, end);
}

function collapseSkillLines(lines: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  let inside = false;

  for (const line of lines) {
    const tagMatch = SKILL_TAG_RE.exec(line);
    if (tagMatch) {
      const name = tagMatch[1]!;
      if (!seen.has(name)) {
        seen.add(name);
        result.push(`[skill: ${name}]`);
      }
      inside = !line.includes("</skill>");
      continue;
    }
    if (inside) {
      if (SKILL_CLOSE_RE.test(line)) {
        inside = false;
      }
      continue;
    }
    result.push(line);
  }
  return result;
}

function isSubstantiveGoal(line: string): boolean {
  const t = line.trim();
  const length = byteLength(t);
  return (
    length > MIN_LINE_LENGTH &&
    length <= MAX_GOAL_CHARS &&
    !NOISE_SHORT_RE.test(t) &&
    !NON_GOAL_RE.test(t)
  );
}

function nonEmptyLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function truncateAtTemplate(lines: string[]): string[] {
  const idx = lines.findIndex((l) => TEMPLATE_SIGNAL_RE.test(l));
  return idx >= 0 ? lines.slice(0, idx) : lines;
}

export function extractGoals(blocks: NormalizedBlock[]): string[] {
  const goals: string[] = [];
  let latestScopeChange: string[] | null = null;

  for (const b of blocks) {
    if (b.kind !== "user") {
      continue;
    }
    const text = b.text;

    const rawLines = nonEmptyLines(text);
    const truncated = truncateAtTemplate(rawLines);
    const substantive = truncated.filter(isSubstantiveGoal);
    const collapsed = collapseSkillLines(substantive);
    const lines = collapsed
      .map((l) => l.replace(STRIP_BULLET_RE, "").trim())
      .filter((l) => byteLength(l) > MIN_LINE_LENGTH);

    if (lines.length === 0) {
      continue;
    }

    if (goals.length === 0) {
      goals.push(...lines.slice(0, MAX_INITIAL_GOALS));
      continue;
    }

    const leading = bytePrefix(text, LEADING_CHARS);
    if (SCOPE_CHANGE_RE.test(leading)) {
      latestScopeChange = lines
        .slice(0, MAX_SCOPE_CHANGE_LINES)
        .map((l) => clip(l, MAX_GOAL_CHARS));
    } else if (
      TASK_RE.test(leading) &&
      lines[0] !== undefined &&
      byteLength(lines[0]) > MIN_TASK_LINE
    ) {
      latestScopeChange = lines
        .slice(0, MAX_TASK_LINES)
        .map((l) => clip(l, MAX_GOAL_CHARS));
    }
  }

  if (latestScopeChange && latestScopeChange.length > 0) {
    goals.push("[Scope change]");
    goals.push(...latestScopeChange);
  }
  return goals.slice(0, MAX_TOTAL_GOALS);
}
