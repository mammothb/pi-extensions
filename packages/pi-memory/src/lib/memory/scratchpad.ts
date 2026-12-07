import { parseStamp } from "./entries";

/**
 * A checklist item: `- [ ] text` or `- [x] text`.
 *
 * The scratchpad is mutated on **raw lines**. Hand-written headings, notes and
 * sub-bullets are not checklist items and survive every operation untouched —
 * upstream's parse→mutate→serialize round-trip deleted them.
 */
export interface ScratchpadItem {
  /** The item text, without the checkbox. */
  text: string;
  /** Whether the checkbox is ticked. */
  done: boolean;
  /** 1-based line number of the checkbox line. */
  line: number;
  /** The stamp comment directly above the item, when there is one. */
  stamp: string | null;
  /** 1-based line number of that stamp comment. */
  stampLine: number | null;
}

const ITEM_RE = /^(\s*)([-*])\s+\[([ xX])\]\s*(.*)$/;

/**
 * Parse the checklist items out of a scratchpad file.
 *
 * A stamp comment belongs to the item directly below it. Blank lines do not
 * break that association; any other non-item line does.
 */
export function parseScratchpad(content: string): ScratchpadItem[] {
  const lines = content.split("\n");
  const items: ScratchpadItem[] = [];
  let stamp: string | null = null;
  let stampLine: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (parseStamp(line)) {
      stamp = line.trim();
      stampLine = i + 1;
      continue;
    }
    const match = ITEM_RE.exec(line);
    if (!match) {
      if (line.trim() !== "") {
        stamp = null;
        stampLine = null;
      }
      continue;
    }
    items.push({
      text: (match[4] ?? "").trim(),
      done: (match[3] ?? " ").toLowerCase() === "x",
      line: i + 1,
      stamp,
      stampLine,
    });
    stamp = null;
    stampLine = null;
  }

  return items;
}

/**
 * Append a new item, stamped with `stamp`.
 * Existing content is preserved verbatim apart from trailing blank lines.
 */
export function addScratchpadItem(
  content: string,
  text: string,
  stamp: string,
): string {
  const body = text.trim();
  if (!body) {
    return content;
  }
  const base = content.replace(/\s+$/, "");
  const entry = `${stamp}\n- [ ] ${body}`;
  return base ? `${base}\n${entry}\n` : `${entry}\n`;
}

/**
 * Flip the checkbox of the first item whose text contains `match`.
 * Only the checkbox token on that one line changes.
 */
export function setScratchpadDone(
  content: string,
  match: string,
  done: boolean,
): { content: string; item: ScratchpadItem | null } {
  const needle = match.trim().toLowerCase();
  if (!needle) {
    return { content, item: null };
  }

  const items = parseScratchpad(content);
  // Only an item that is not already in the target state can be flipped.
  const target = items.find(
    (item) => item.done !== done && item.text.toLowerCase().includes(needle),
  );
  if (!target) {
    return { content, item: null };
  }

  const lines = content.split("\n");
  const index = target.line - 1;
  const line = lines[index] ?? "";
  lines[index] = line.replace(/\[([ xX])\]/, done ? "[x]" : "[ ]");
  return {
    content: lines.join("\n"),
    item: { ...target, done },
  };
}

/**
 * Remove every completed item, together with the stamp comment above it.
 */
export function clearScratchpadDone(content: string): {
  content: string;
  removed: number;
} {
  const items = parseScratchpad(content).filter((item) => item.done);
  if (items.length === 0) {
    return { content, removed: 0 };
  }

  const drop = new Set<number>();
  for (const item of items) {
    drop.add(item.line);
    if (item.stampLine !== null) {
      drop.add(item.stampLine);
    }
  }

  const kept = content
    .split("\n")
    .filter((_, index) => !drop.has(index + 1))
    .join("\n");

  return { content: kept.replace(/\n{3,}$/, "\n\n"), removed: items.length };
}
