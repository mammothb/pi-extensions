import { compileBrief } from "./brief.js";
import { extractCommits, formatCommits } from "./sections/commits.js";
import { extractFiles } from "./sections/files.js";
import { extractGoals } from "./sections/goals.js";
import {
  dedupPreferencesAgainstGoals,
  extractPreferences,
} from "./sections/preferences";
import type { NormalizedBlock } from "./types.js";

export interface SectionData {
  sessionGoal: string[];
  filesAndChanges: string[];
  commits: string[];
  userPreferences: string[];
  briefTranscript: string;
}

const SECTION_SEPARATOR = "\n\n---\n\n";

function renderSection(header: string, lines: string[]): string {
  if (lines.length === 0) {
    return "";
  }
  return `[${header}]\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

export function formatSections(data: SectionData): string {
  const headerParts: string[] = [];

  if (data.sessionGoal.length > 0) {
    headerParts.push(renderSection("Session Goal", data.sessionGoal));
  }
  if (data.filesAndChanges.length > 0) {
    headerParts.push(renderSection("Files & Changes", data.filesAndChanges));
  }
  if (data.commits.length > 0) {
    headerParts.push(
      `[Commits]\n${data.commits.map((c) => `- ${c}`).join("\n")}`,
    );
  }
  if (data.userPreferences.length > 0) {
    headerParts.push(renderSection("User Preferences", data.userPreferences));
  }

  const parts: string[] = [];
  if (headerParts.length > 0) {
    parts.push(headerParts.join("\n\n"));
  }
  if (data.briefTranscript) {
    parts.push(data.briefTranscript);
  }

  return parts.join(SECTION_SEPARATOR);
}

export function buildSectionData(blocks: NormalizedBlock[]): SectionData {
  const goals = extractGoals(blocks);
  const fileActivity = extractFiles(blocks);

  const filesAndChanges: string[] = [];
  filesAndChanges.push(...fileActivity.read.map((p) => `Read: ${p}`));
  filesAndChanges.push(...fileActivity.modified.map((p) => `Modified: ${p}`));
  filesAndChanges.push(...fileActivity.created.map((p) => `Created: ${p}`));
  filesAndChanges.sort();

  const seen = new Set<string>();
  const deduped = filesAndChanges.filter((f) => {
    if (seen.has(f)) {
      return false;
    }
    seen.add(f);
    return true;
  });

  const rawCommits = extractCommits(blocks);
  const commitLines = formatCommits(rawCommits, 8);

  const rawPrefs = extractPreferences(blocks);
  const prefs = dedupPreferencesAgainstGoals(rawPrefs, goals);

  const brief = compileBrief(blocks);

  return {
    sessionGoal: goals,
    filesAndChanges: deduped,
    commits: commitLines,
    userPreferences: prefs,
    briefTranscript: brief,
  };
}

export function compileFull(blocks: NormalizedBlock[]): string {
  return formatSections(buildSectionData(blocks));
}
