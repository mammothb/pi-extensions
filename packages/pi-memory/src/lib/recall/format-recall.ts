import type { ArchiveHit } from "./search-archive";
import type { SearchHit } from "./search-entries";

export const formatRecallOutput = (
  entries: SearchHit[],
  query?: string,
  headerOverride?: string,
): string => {
  if (entries.length === 0) {
    return query
      ? `No matches for "${query}" in session history.`
      : "No entries in session history.";
  }

  let header: string;
  if (headerOverride) {
    header = `${headerOverride} for "${query}":`;
  } else if (query) {
    header = `Found ${entries.length} matches for "${query}":`;
  } else {
    header = `Session history (${entries.length} entries):`;
  }

  const lines = entries.map((e) => {
    const fileSuffix = e.files?.length ? ` files:[${e.files.join(", ")}]` : "";
    const body = query && e.snippet ? e.snippet : e.summary;
    return `#${e.index} [${e.role}]${fileSuffix} ${body}`;
  });

  return `${header}\n\n${lines.join("\n\n")}`;
};

/**
 * The notice shown when the archive scan ran out of budget.
 *
 * The hits are then a subset of the archive. Saying so is the difference
 * between "this is what is there" and "this is everything" — and a search
 * that says "no matches" when the scan was cut short is worse than useless.
 */
export const formatIncompleteNotice = (): string =>
  "The archive scan hit its time budget — these results are partial, not the whole archive. Narrow the scope (scope:project, scope:range:<from>..<to>) and search again.";

/** The archive hits, model-facing. Each hit names the session it came from. */
export const formatArchiveOutput = (
  hits: ArchiveHit[],
  query: string,
  label: string,
  headerOverride?: string,
): string => {
  if (hits.length === 0) {
    return `No matches for "${query}" in ${label}.`;
  }
  const header =
    headerOverride ??
    `Found ${hits.length} ${hits.length === 1 ? "match" : "matches"} for "${query}" in ${label}:`;
  const lines = hits.map((hit) => {
    const session = hit.session;
    const body = hit.snippet ?? hit.entry.summary;
    const files = hit.entry.files?.length
      ? ` files:[${hit.entry.files.join(", ")}]`
      : "";
    return `#${hit.index} [${hit.entry.role}] (${session.date} ${session.id.slice(0, 8)})${files} ${body}`;
  });
  return `${header}\n\n${lines.join("\n\n")}`;
};
