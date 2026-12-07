import { docIdFor } from "./entries";

/**
 * Supersede markers.
 *
 * A changed fact is *superseded*, not deleted: the old entry is moved aside
 * (`<id>.md` → `<id>.superseded.md`), so the correction is reversible by
 * construction — rename the file back and the entry comes back, contents and
 * identity untouched.
 *
 * The *state* lives in the file name, so the store knows what is superseded
 * from a directory listing, without reading and parsing every entry. The
 * *lineage* lives in the successor's marker, which points back at the entry
 * it replaced:
 *
 * ```markdown
 * <!-- 2026-02-16 09:12:44 [c3d4e5f6] -->
 * <!-- supersedes: 3f2a1b9c -->
 * #decision [[database-choice]] Switched to MySQL because of licensing.
 * ```
 *
 * Superseded entries are left out of the injected block and out of the
 * search results: a replaced fact is not a current one.
 */

const MARKER_RE = /^<!--\s*(supersedes|superseded)\s*:\s*(.*?)\s*-->\s*$/;

/** The markers found on an entry. */
export interface SupersedeMarkers {
  /** The docId of the entry this one replaces. */
  supersedes?: string;
}

/** The marker the *new* entry carries. */
export function supersedesMarker(oldDocId: string): string {
  return `<!-- supersedes: ${oldDocId} -->`;
}

/** Read the markers out of an entry body. */
export function parseSupersedeMarkers(text: string): SupersedeMarkers {
  const markers: SupersedeMarkers = {};
  for (const line of text.split("\n")) {
    const match = MARKER_RE.exec(line.trim());
    if (!match) {
      continue;
    }
    if (match[1] === "supersedes") {
      markers.supersedes = (match[2] ?? "").trim();
    }
  }
  return markers;
}

/** The entry body without the markers. */
export function stripSupersedeMarkers(text: string): string {
  return text
    .split("\n")
    .filter((line) => !MARKER_RE.test(line.trim()))
    .join("\n")
    .trim();
}

/**
 * The docId of an entry.
 *
 * The markers are metadata, not content: an entry keeps its identity when it
 * is marked as superseded, so the "superseded by" reference stays valid.
 */
export function entryDocId(text: string): string {
  return docIdFor(stripSupersedeMarkers(text));
}

/**
 * Insert a marker into an entry file, right after the stamp.
 *
 * The file is `stamp\nbody\n`; the marker goes between them, where it reads
 * as part of the entry's header.
 */
export function withMarker(content: string, marker: string): string {
  const lines = content.split("\n");
  const at = lines[0]?.trim().startsWith("<!--") ? 1 : 0;
  lines.splice(at, 0, marker);
  return lines.join("\n");
}
