import type { MemoryStore } from "./store";
import { entryDocId } from "./supersede";

/**
 * One document in the searchable corpus.
 *
 * The identity contract (proposal §5.4): `docId` is the 8-hex content hash,
 * not the file stem — so any future index (FTS, vector, ANN) can key on it
 * without re-deriving identity. `source` keeps the file path (and the line of
 * the entry within it).
 */
export interface CorpusDoc {
  /** 8-hex content hash — the stable identity of the entry. */
  docId: string;
  /** The entry id (long-term) or the daily block id. */
  id: string;
  kind: "long_term" | "daily";
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string;
  /** The entry body. */
  text: string;
  /** `#tags` found in the body. */
  tags: string[];
  /** `[[links]]` found in the body. */
  links: string[];
  /** Absolute path of the file holding the entry. */
  source: string;
  /** 1-based line of the entry in `source`. */
  line: number;
  /** Local timestamp of the entry, `YYYY-MM-DDTHH:MM:SS`, when stamped. */
  createdAt: string | null;
}

/** `#tag` — a hash followed by a word, not a markdown heading. */
const TAG_RE = /(?:^|\s)#([A-Za-z][\w-]*)/g;

/** `[[link]]` — a wiki-style link. */
const LINK_RE = /\[\[([^\]]+)\]\]/g;

const unique = (values: string[]): string[] => [...new Set(values)];

/** The `#tags` in a body. */
export function extractTags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(TAG_RE)) {
    const tag = match[1];
    if (tag) {
      tags.push(tag.toLowerCase());
    }
  }
  return unique(tags);
}

/** The `[[links]]` in a body. */
export function extractLinks(text: string): string[] {
  const links: string[] = [];
  for (const match of text.matchAll(LINK_RE)) {
    const link = match[1];
    if (link) {
      links.push(link.trim().toLowerCase());
    }
  }
  return unique(links);
}

/**
 * Build the searchable corpus from the store.
 *
 * One document per curated entry file and one per stamped block in a daily
 * log. The scratchpad is not in the corpus — it is injected into the prompt
 * in full, so it does not need to be findable.
 */
export async function buildCorpus(store: MemoryStore): Promise<CorpusDoc[]> {
  const docs: CorpusDoc[] = [];

  for (const entry of await store.listEntries()) {
    docs.push({
      docId: entryDocId(entry.text),
      id: entry.id,
      kind: "long_term",
      date: entry.date,
      text: entry.text,
      tags: extractTags(entry.text),
      links: extractLinks(entry.text),
      source: entry.source,
      line: entry.line,
      createdAt: entry.createdAt,
    });
  }

  const daily = await store.listDaily();
  for (const date of daily.dates) {
    const read = await store.readDaily(date);
    if (!read) {
      continue;
    }
    for (const entry of read.entries) {
      docs.push({
        docId: entryDocId(entry.text),
        id: entry.id,
        kind: "daily",
        date: entry.date,
        text: entry.text,
        tags: extractTags(entry.text),
        links: extractLinks(entry.text),
        source: entry.source,
        line: entry.line,
        createdAt: entry.createdAt,
      });
    }
  }

  return docs;
}
