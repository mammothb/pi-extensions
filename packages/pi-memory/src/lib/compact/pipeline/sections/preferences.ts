import type { NormalizedBlock } from "../types";
import {
  byteLength,
  byteSlice,
  charBoundaryAtOrBefore,
  lastSpaceByteOffset,
} from "../utf8";

const PREF_PATTERNS = [
  /(?:^|\b)prefer(?:s|red|ring)?\s+\w/i,
  /\bdon'?t want\b/i,
  /\balways (?:use|do|run|prefer|keep|make|format|write|add|set|put|prefix|start|include|append)\b/i,
  /\bnever (?:use|do|run|push|commit|write|ignore|add|set|put|remove|delete|include|deploy)\b/i,
  /\bplease (?:use|avoid|keep|make|don'?t|do not|format|write)\b/i,
  /\b(?:style|format|language|naming)\s*[:=]\s*\S/i,
];
const MIN_LENGTH = 5;
const MAX_LENGTH = 200;
const MAX_PER_BLOCK = 1;
const MAX_TOTAL = 10;

function clip(text: string, max: number): string {
  if (byteLength(text) <= max) {
    return text;
  }
  const limit = charBoundaryAtOrBefore(text, max);
  const space = lastSpaceByteOffset(text, limit);
  const end =
    space !== undefined && space > Math.floor((max * 6) / 10) ? space : limit;
  return byteSlice(text, end);
}

function isPreferenceLine(line: string): boolean {
  const trimmed = line.trim();
  const length = byteLength(trimmed);
  if (length < MIN_LENGTH || length > MAX_LENGTH) {
    return false;
  }
  if (trimmed.endsWith("?") || trimmed.includes("?...")) {
    return false;
  }
  return PREF_PATTERNS.some((re) => re.test(trimmed));
}

export function extractPreferences(blocks: NormalizedBlock[]): string[] {
  const prefs: string[] = [];
  const seen = new Set<string>();

  for (const b of blocks) {
    if (b.kind !== "user") {
      continue;
    }
    const lines = b.text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    let count = 0;

    for (const line of lines) {
      if (count >= MAX_PER_BLOCK) {
        break;
      }
      if (prefs.length >= MAX_TOTAL) {
        break;
      }
      if (!isPreferenceLine(line)) {
        continue;
      }

      const clipped = clip(line, MAX_LENGTH);
      const key = clipped.toLowerCase();
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      prefs.push(clipped);
      count++;
    }
  }
  return prefs;
}

export function dedupPreferencesAgainstGoals(
  prefs: string[],
  goals: string[],
): string[] {
  const goalKeys = new Set(goals.map((g) => g.toLowerCase().trim()));
  return prefs.filter((p) => !goalKeys.has(p.toLowerCase().trim()));
}
