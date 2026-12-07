import type { SessionArchiveEntry } from "./archive";

/** Which sessions a recall covers. */
export type ArchiveScopeKind = "session" | "project" | "range" | "all";

export interface ArchiveScope {
  kind: ArchiveScopeKind;
  /** Inclusive start day, `YYYY-MM-DD` (range scopes only). */
  from?: string;
  /** Inclusive end day, `YYYY-MM-DD` (range scopes only). */
  to?: string;
}

/** Thrown when a scope string cannot be understood. */
export class UnknownScopeError extends Error {
  constructor(value: string) {
    super(
      `Unknown scope "${value}". Use session, project, all, or range:<from>..<to> (e.g. range:2026-06-01..2026-06-30).`,
    );
    this.name = "UnknownScopeError";
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse a scope string.
 *
 * An unknown scope is an error, not a silent fallback to the current session:
 * a typo that quietly narrows the search is worse than a clear failure.
 *
 * `lineage` is accepted as a legacy alias for the current session — it is
 * what the tool took before the branch axis was split off, and scripts that
 * still send it must keep working.
 */
export function parseArchiveScope(value: string | undefined): ArchiveScope {
  const raw = (value ?? "session").trim().toLowerCase();
  if (!raw || raw === "session" || raw === "lineage") {
    return { kind: "session" };
  }
  if (raw === "project") {
    return { kind: "project" };
  }
  if (raw === "all") {
    return { kind: "all" };
  }

  if (raw.startsWith("range:")) {
    const range = raw.slice("range:".length);
    const endpoints = range.split("..");
    // Exactly two endpoints: a third one would be silently dropped and the
    // range would quietly mean something else.
    if (endpoints.length !== 2) {
      throw new UnknownScopeError(value ?? "");
    }
    const [from, to] = endpoints;
    if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to)) {
      throw new UnknownScopeError(value ?? "");
    }
    if (from > to) {
      throw new UnknownScopeError(value ?? "");
    }
    return { kind: "range", from, to };
  }

  throw new UnknownScopeError(value ?? "");
}

/**
 * The scope as it appears in a continuation prompt.
 *
 * A range scope must keep its bounds, or the suggested next-page command
 * loses them and no longer parses.
 */
export const scopeArgument = (scope: ArchiveScope): string =>
  scope.kind === "range" ? `range:${scope.from}..${scope.to}` : scope.kind;

/** The sessions a scope selects. */
export interface ScopeSelection {
  sessions: SessionArchiveEntry[];
  /** How the selection is described in the output. */
  label: string;
}

export interface ScopeContext {
  /** Every session in the archive. */
  archive: SessionArchiveEntry[];
  /** The current session file. */
  currentSessionFile?: string;
  /** The encoded project directory of the current working directory. */
  projectDir?: string;
}

/**
 * Resolve a scope into the sessions it covers.
 *
 * `session` is the current session only; `project` every session of the
 * current working directory; `range` the sessions whose local day falls in
 * the range; `all` every session on the machine.
 */
export function selectSessions(
  scope: ArchiveScope,
  context: ScopeContext,
): ScopeSelection {
  switch (scope.kind) {
    case "session": {
      const current = context.currentSessionFile
        ? context.archive.find(
            (entry) => entry.path === context.currentSessionFile,
          )
        : undefined;
      return {
        sessions: current ? [current] : [],
        label: "current session",
      };
    }
    case "project": {
      const sessions = context.projectDir
        ? context.archive.filter(
            (entry) => entry.project === context.projectDir,
          )
        : [];
      return {
        sessions,
        label: `this project (${sessions.length} sessions)`,
      };
    }
    case "range": {
      const from = scope.from ?? "";
      const to = scope.to ?? "";
      const sessions = context.archive.filter(
        (entry) => entry.date >= from && entry.date <= to,
      );
      return {
        sessions,
        label: `${from}..${to} (${sessions.length} sessions)`,
      };
    }
    case "all":
      return {
        sessions: context.archive,
        label: `all sessions (${context.archive.length})`,
      };
  }
}
