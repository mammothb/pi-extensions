const HEADER_NAMES = [
  "Session Goal",
  "Files & Changes",
  "Commits",
  "User Preferences",
] as const;
const SECTION_SEPARATOR = "\n\n---\n\n";

/**
 * Extract a named section from summary text. Returns the full section
 * including the `[Header]` line, or empty if the section is absent.
 */
export function sectionOf(text: string, header: string): string {
  const tag = `[${header}]`;
  const start = text.indexOf(tag);
  if (start < 0) {
    return "";
  }

  const after = text.slice(start);
  const nextHeader = HEADER_NAMES.filter((h) => h !== header)
    .map((h) => after.indexOf(`[${h}]`))
    .filter((i) => i > 0);
  const nextSep = after.indexOf(SECTION_SEPARATOR);

  const candidates = [...nextHeader];
  if (nextSep > 0) {
    candidates.push(nextSep);
  }
  const end = candidates.length > 0 ? Math.min(...candidates) : after.length;

  return after.slice(0, end).trim();
}

export function sectionBody(section: string): string {
  const idx = section.indexOf("\n");
  return idx >= 0 ? section.slice(idx + 1).trim() : "";
}

export function briefOf(text: string): string {
  const idx = text.indexOf(SECTION_SEPARATOR);
  return idx >= 0 ? text.slice(idx + SECTION_SEPARATOR.length).trim() : "";
}

function unwrapContinuations(lines: string[]): string[] {
  const result: string[] = [];
  for (const line of lines) {
    if (line.startsWith("- ")) {
      result.push(line);
    } else if (result.length > 0 && /^\s+\S/.test(line)) {
      result[result.length - 1] += ` ${line.trim()}`;
    }
  }
  return result;
}

function parseSectionLines(text: string): string[] {
  const raw = text.split(/\r?\n/);
  return unwrapContinuations(raw)
    .filter((l) => l.startsWith("- "))
    .filter((l) => !l.includes("<skill") && !l.includes("</skill"))
    .map((l) => l.replace(/^(?:- )+/, ""));
}

type FileCategory = "Modified" | "Created" | "Read";

function parseFileEntries(text: string): Map<FileCategory, Set<string>> {
  const map = new Map<FileCategory, Set<string>>();
  const prefixes: [FileCategory, string][] = [
    ["Modified", "- Modified: "],
    ["Created", "- Created: "],
    ["Read", "- Read: "],
  ];

  for (const line of text.split(/\r?\n/)) {
    for (const [cat, prefix] of prefixes) {
      if (line.startsWith(prefix)) {
        let rest = line.slice(prefix.length);
        rest = rest.split(" (+")[0] ?? rest;
        for (const path of rest.split(",")) {
          const trimmed = path.trim();
          if (trimmed) {
            if (!map.has(cat)) {
              map.set(cat, new Set());
            }
            map.get(cat)!.add(trimmed);
          }
        }
      }
    }
  }
  return map;
}

function formatCappedPaths(set: Set<string>, limit: number): string {
  const arr = [...set].sort();
  if (arr.length <= limit) {
    return arr.join(", ");
  }
  return `${arr.slice(0, limit).join(", ")} (+${arr.length - limit} more)`;
}

function formatFileSection(merged: Map<FileCategory, Set<string>>): string {
  const lines: string[] = [];
  for (const [cat, label] of [
    ["Modified", "Modified"],
    ["Created", "Created"],
    ["Read", "Read"],
  ] as [FileCategory, string][]) {
    const set = merged.get(cat);
    if (set && set.size > 0) {
      lines.push(`- ${label}: ${formatCappedPaths(set, 10)}`);
    }
  }
  return lines.length > 0 ? `[Files & Changes]\n${lines.join("\n")}` : "";
}

export function mergeFileLines(prev: string, fresh: string): string {
  const merged = parseFileEntries(sectionBody(prev));
  for (const [cat, paths] of parseFileEntries(sectionBody(fresh))) {
    if (!merged.has(cat)) {
      merged.set(cat, new Set());
    }
    for (const p of paths) {
      merged.get(cat)!.add(p);
    }
  }

  const modified = merged.get("Modified");
  const created = merged.get("Created");
  if (modified && created) {
    for (const p of modified) {
      created.delete(p);
    }
  }
  return formatFileSection(merged);
}

export function mergeHeaderSection(
  header: string,
  prev: string,
  fresh: string,
): string {
  if (!prev) {
    return fresh;
  }
  if (!fresh) {
    return prev;
  }
  if (header === "Files & Changes") {
    return mergeFileLines(prev, fresh);
  }

  const prevLines = parseSectionLines(sectionBody(prev));
  const freshLines = parseSectionLines(sectionBody(fresh));

  const combined: string[] = [];
  for (const l of prevLines) {
    if (!combined.includes(l)) {
      combined.push(l);
    }
  }
  for (const l of freshLines) {
    if (!combined.includes(l)) {
      combined.push(l);
    }
  }

  const cap = header === "Session Goal" || header === "Commits" ? 8 : 15;
  const capped = combined.length > cap ? combined.slice(-cap) : combined;
  if (capped.length === 0) {
    return "";
  }
  return `[${header}]\n${capped.map((l) => `- ${l}`).join("\n")}`;
}

/**
 * Concatenate previous and fresh brief transcripts.
 */
export function mergeBriefTranscript(prev: string, fresh: string): string {
  if (!prev && !fresh) {
    return "";
  }
  if (!prev) {
    return fresh;
  }
  if (!fresh) {
    return prev;
  }
  return `${prev}\n\n${fresh}`;
}

/**
 * Top-level merge: extract sections from both summaries, merge each, and
 * re-join with the separator.
 */
export function mergePrevious(prev: string, fresh: string): string {
  const headers: string[] = [];
  for (const header of HEADER_NAMES) {
    const merged = mergeHeaderSection(
      header,
      sectionOf(prev, header),
      sectionOf(fresh, header),
    );
    if (merged) {
      headers.push(merged);
    }
  }

  const mergedBrief = mergeBriefTranscript(briefOf(prev), briefOf(fresh));

  const parts: string[] = [];
  if (headers.length > 0) {
    parts.push(headers.join("\n\n"));
  }
  if (mergedBrief) {
    parts.push(mergedBrief);
  }

  return parts.join(SECTION_SEPARATOR);
}

export function merge(previousSummary: string, fresh: string): string {
  if (!previousSummary) {
    return fresh;
  }
  return mergePrevious(previousSummary, fresh);
}
