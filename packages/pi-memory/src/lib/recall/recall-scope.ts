import { parseArchiveScope, UnknownScopeError } from "./scope";

/**
 * Which parts of the *current session* a recall covers.
 *
 * `lineage` is the active conversation path; `all` also reaches the branches
 * of turns that were edited or retried.
 */
export type BranchScope = "lineage" | "all";

/**
 * The `scope:` value of a recall.
 *
 * It selects the **sessions** to search — the current one, the whole project,
 * a date range, or everything on the machine. The branch axis is separate
 * (`branches:`).
 */
export type RecallScope = "session" | "project" | "all" | "range";

export const normalizeRecallScope = (scope?: unknown): RecallScope => {
  const value = typeof scope === "string" ? scope.toLowerCase() : "";
  if (value === "project" || value === "all" || value === "range") {
    return value as RecallScope;
  }
  return "session";
};

/** The branch scope of a recall, from the `branches:` value. */
export const normalizeBranchScope = (scope?: unknown): BranchScope =>
  typeof scope === "string" && scope.toLowerCase() === "all"
    ? "all"
    : "lineage";

const SCOPE_RE = /\bscope:([^\s]+)/i;
const BRANCH_RE = /\bbranches:(\S+)/i;

/** A parsed recall scope. */
export interface ParsedRecallScope {
  /** Which sessions to search. */
  scope: RecallScope;
  /** The range bounds, when the scope is a range. */
  from?: string;
  to?: string;
  /** Which branches of each session. */
  branches: BranchScope;
  /** The query text with the scope markers removed. */
  text: string;
}

/**
 * Parse the scope markers out of a query.
 *
 * `scope:` selects the sessions, `branches:` the branches within them. An
 * unknown scope raises {@link UnknownScopeError} rather than falling back to
 * the current session — a typo that quietly narrows the search is worse than
 * a clear failure.
 */
export const parseRecallScope = (text: string): ParsedRecallScope => {
  const scopeMatch = SCOPE_RE.exec(text);
  const branchMatch = BRANCH_RE.exec(text);
  const rawScope = scopeMatch?.[1];

  let scope: RecallScope = "session";
  let from: string | undefined;
  let to: string | undefined;
  if (rawScope) {
    const parsed = parseArchiveScope(rawScope);
    scope = parsed.kind;
    from = parsed.from;
    to = parsed.to;
  }

  const branches = branchMatch
    ? normalizeBranchScope(branchMatch[1])
    : "lineage";

  const cleaned = text
    .replace(SCOPE_RE, " ")
    .replace(BRANCH_RE, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { scope, from, to, branches, text: cleaned };
};

/**
 * The continuation prompt of a session recall.
 *
 * It has to carry the branch scope and the next page: a bare "page:" is not
 * a page number, and dropping "branches:all" would search a different
 * result set on the next page.
 */
export const sessionContinuationPrompt = (
  query: string,
  branches: BranchScope,
  page: number,
): string => `/mm-recall ${query} branches:${branches} page:${page + 1}`;

export { UnknownScopeError };
