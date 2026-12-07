import { LIFECYCLE_LABELS, semanticSlice } from "./handoff";
import type { PreviewMode } from "./preview";
import type { Entry } from "./types";

/** Budget for one section of the injected block. */
export interface SectionBudget {
  /** Character budget for the section. */
  maxChars: number;
  /** Line budget for the section. */
  maxLines: number;
  /** Which end to keep when the budget is exceeded. */
  truncate: PreviewMode;
}

/** Per-section budgets plus the hard cap on the whole block. */
export interface ContextBudgets {
  scratchpad: SectionBudget;
  today: SectionBudget;
  longTerm: SectionBudget;
  yesterday: SectionBudget;
  /** Hard cap on the assembled block. */
  total: number;
}

export const DEFAULT_CONTEXT_BUDGETS: ContextBudgets = {
  scratchpad: { maxChars: 2000, maxLines: 120, truncate: "start" },
  today: { maxChars: 3000, maxLines: 120, truncate: "end" },
  longTerm: { maxChars: 4000, maxLines: 150, truncate: "middle" },
  yesterday: { maxChars: 3000, maxLines: 120, truncate: "end" },
  total: 16000,
};

/** The material the context block is built from. */
export interface ContextSource {
  /** Open scratchpad items, already rendered as `- [ ] text` lines. */
  scratchpad: string;
  /** Today's daily log entries, oldest first. */
  today: Entry[];
  /** Yesterday's daily log entries, oldest first. */
  yesterday: Entry[];
  /** Every curated long-term entry. */
  longTerm: Entry[];
  /** Today's local calendar day, `YYYY-MM-DD`. */
  date: string;
  /** Yesterday's local calendar day, `YYYY-MM-DD`. */
  yesterdayDate: string;
}

/** The rendered sections, keyed by name. */
export type ContextSections = Record<
  "scratchpad" | "today" | "longTerm" | "yesterday",
  string
>;

/**
 * The injected form of a daily entry.
 *
 * A lifecycle block (a handoff or a session summary) is an archive entry: its
 * file list is a file-access trace and its recent-log context repeats what
 * the daily section already injects. Only the semantic part — the goal, the
 * commits, the preferences — goes into the prompt, which is the same kind of
 * content upstream's LLM recap produced.
 */
const renderDailyBlock = (entry: Entry): string => {
  const body =
    entry.label && LIFECYCLE_LABELS.includes(entry.label)
      ? semanticSlice(entry.text)
      : entry.text;
  return entry.stamp ? `${entry.stamp}\n${body}` : body;
};

/**
 * The daily entries that carry something worth injecting.
 *
 * A lifecycle block whose semantic slice is empty (a digest with no goal, no
 * commits and no preferences) would otherwise inject its stamp and heading
 * and nothing else. Two blocks with the same slice are the same summary
 * written twice — they are injected once.
 */
const injectable = (entries: Entry[]): Entry[] => {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (!entry.label || !LIFECYCLE_LABELS.includes(entry.label)) {
      return true;
    }
    const slice = semanticSlice(entry.text);
    if (slice.length === 0) {
      return false;
    }
    if (seen.has(slice)) {
      return false;
    }
    seen.add(slice);
    return true;
  });
};

const renderLongTermEntry = (entry: Entry): string =>
  `[docId ${entry.docId}]\n${entry.text}`;

const costOf = (rendered: string): { chars: number; lines: number } => ({
  chars: rendered.length + 2,
  lines: rendered.split("\n").length + 1,
});

/**
 * Select the entries that fit the budget — whole entries only.
 *
 * An entry that does not fit is dropped, never cut in half; the search
 * continues so one oversized entry cannot empty the section.
 *
 * The entries are in the order they are displayed, and the section's
 * `truncate` mode says which part of that list survives: `start` keeps the
 * head, `end` its tail, `middle` both ends (the middle of the list is what
 * goes).
 */
export const selectEntries = (
  entries: Entry[],
  budget: SectionBudget,
  render: (entry: Entry) => string,
): Entry[] => {
  const costs = entries.map((entry) => costOf(render(entry)));
  const kept = new Set<number>();
  let chars = 0;
  let lines = 0;

  const take = (index: number): boolean => {
    const cost = costs[index];
    if (!cost) {
      return false;
    }
    if (chars + cost.chars > budget.maxChars) {
      return false;
    }
    if (lines + cost.lines > budget.maxLines) {
      return false;
    }
    chars += cost.chars;
    lines += cost.lines;
    kept.add(index);
    return true;
  };

  if (budget.truncate === "middle") {
    // Keep both ends: the head is the highest priority, the tail is what
    // the section ends with.
    let headChars = 0;
    for (let i = 0; i < entries.length; i++) {
      const cost = costs[i];
      if (!cost) {
        continue;
      }
      if (headChars + cost.chars > budget.maxChars / 2) {
        break;
      }
      headChars += cost.chars;
      take(i);
    }
    let tailChars = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const cost = costs[i];
      if (!cost) {
        continue;
      }
      if (tailChars + cost.chars > budget.maxChars / 2) {
        break;
      }
      tailChars += cost.chars;
      take(i);
    }
  } else if (budget.truncate === "end") {
    for (let i = entries.length - 1; i >= 0; i--) {
      take(i);
    }
  } else {
    for (let i = 0; i < entries.length; i++) {
      take(i);
    }
  }

  return entries.filter((_, index) => kept.has(index));
};

/**
 * Curated entries in injection order: `!high` entries first, then newest
 * first. The rest of the ordering is stable.
 */
export const orderLongTermEntries = (entries: Entry[]): Entry[] =>
  [...entries].sort((a, b) => {
    const rank = (entry: Entry): number =>
      entry.curation === "high" ? 0 : entry.curation === "low" ? 2 : 1;
    const byCuration = rank(a) - rank(b);
    if (byCuration !== 0) {
      return byCuration;
    }
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });

const renderScratchpad = (
  source: ContextSource,
  budget: SectionBudget,
): string => {
  const lines = source.scratchpad.split("\n").filter(Boolean);
  // The lines that pass the budget checks — not the first N of them: an
  // oversized first line must not swallow the budget of the ones that fit.
  const accepted: string[] = [];
  let chars = 0;
  for (const line of lines) {
    if (chars + line.length + 1 > budget.maxChars) {
      continue;
    }
    if (accepted.length + 1 > budget.maxLines) {
      continue;
    }
    chars += line.length + 1;
    accepted.push(line);
  }
  return accepted.join("\n");
};

const renderSection = (
  key: keyof ContextSections,
  source: ContextSource,
  budgets: ContextBudgets,
): string => {
  switch (key) {
    case "scratchpad":
      return renderScratchpad(source, budgets.scratchpad);
    case "today": {
      const entries = selectEntries(
        injectable(source.today),
        budgets.today,
        renderDailyBlock,
      );
      return entries.map(renderDailyBlock).join("\n\n");
    }
    case "yesterday": {
      const entries = selectEntries(
        injectable(source.yesterday),
        budgets.yesterday,
        renderDailyBlock,
      );
      return entries.map(renderDailyBlock).join("\n\n");
    }
    case "longTerm": {
      const ordered = orderLongTermEntries(source.longTerm);
      const entries = selectEntries(
        ordered,
        budgets.longTerm,
        renderLongTermEntry,
      );
      return entries.map(renderLongTermEntry).join("\n\n");
    }
  }
};

const SECTION_TITLES: Record<keyof ContextSections, string> = {
  scratchpad: "Scratchpad (open items)",
  today: "Today",
  longTerm: "Long-term memory",
  yesterday: "Yesterday",
};

/** The order the sections appear in — highest priority first. */
export const SECTION_ORDER: Array<keyof ContextSections> = [
  "scratchpad",
  "today",
  "longTerm",
  "yesterday",
];

const assemble = (sections: ContextSections, source: ContextSource): string => {
  const parts: string[] = [];
  for (const key of SECTION_ORDER) {
    const body = sections[key];
    if (!body.trim()) {
      continue;
    }
    const title =
      key === "today"
        ? `${SECTION_TITLES[key]} (${source.date})`
        : key === "yesterday"
          ? `${SECTION_TITLES[key]} (${source.yesterdayDate})`
          : SECTION_TITLES[key];
    parts.push(`### ${title}\n${body}`);
  }
  if (parts.length === 0) {
    return "";
  }
  return `## Durable memory\n\n${parts.join("\n\n")}`;
};

/**
 * Build the injected memory block.
 *
 * The block is **byte-stable**: no timestamps, no counters, nothing that
 * changes between two renders over an unchanged store. Sections are ordered
 * by priority and capped by their own budget; when the assembled block is
 * still over the hard cap, the lowest-priority section is dropped whole,
 * lowest first.
 */
export function buildContext(
  source: ContextSource,
  budgets: ContextBudgets = DEFAULT_CONTEXT_BUDGETS,
): string {
  const sections: ContextSections = {
    scratchpad: renderSection("scratchpad", source, budgets),
    today: renderSection("today", source, budgets),
    longTerm: renderSection("longTerm", source, budgets),
    yesterday: renderSection("yesterday", source, budgets),
  };

  let text = assemble(sections, source);
  if (text.length <= budgets.total) {
    return text;
  }

  // Over the hard cap: drop the lowest-priority section first.
  for (const key of [...SECTION_ORDER].reverse()) {
    if (text.length <= budgets.total) {
      break;
    }
    sections[key] = "";
    text = assemble(sections, source);
  }
  if (text.length <= budgets.total) {
    return text;
  }

  // Still over: the scratchpad alone is too big — cut its tail.
  return text.slice(0, budgets.total);
}
