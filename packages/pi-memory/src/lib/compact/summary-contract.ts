/**
 * Frozen wire contract between the TypeScript extension and the summary
 * provider (today: the `mm` binary; tomorrow: a ported local pipeline).
 *
 * The contract has two halves:
 *   1. the request/response shape exchanged with the provider, and
 *   2. the *text* format of a compiled summary.
 *
 * Both are asserted by `test/summary-contract.test.ts`, including a golden
 * fixture. That is what makes replacing the provider a safe swap: any change
 * in behaviour shows up as a failing contract test, not as a silently
 * different summary.
 */

/** Request payload sent to a provider. */
export interface SummaryRequest {
  messages: unknown[];
  previousSummary?: string;
}

/** Normalization statistics reported by the provider. */
export interface SummaryStats {
  messagesIn: number;
  blocksOut: number;
  toolCalls: number;
  toolResults: number;
  tokenCount: number;
}

/** Response payload returned by a provider. */
export interface SummaryResponse {
  summary: string;
  stats: SummaryStats;
}

/**
 * Section headings a compiled summary may contain, in the order the provider
 * emits them. The brief transcript that follows the last heading is
 * unheaded, so it is not part of this list.
 */
export const SUMMARY_SECTIONS = [
  "Session Goal",
  "Files & Changes",
  "Commits",
  "User Preferences",
] as const;

export type SummarySection = (typeof SUMMARY_SECTIONS)[number];

/**
 * Headings used by the brief transcript that follows the section separator.
 * They are part of the summary text but are not "sections" — the brief is a
 * single unheaded block whose lines are attributed to a role.
 */
export const BRIEF_HEADINGS = ["user", "assistant"] as const;

/** Separator between the header sections and the brief transcript. */
export const SECTION_SEPARATOR = "\n\n---\n\n";

/** Raised when a provider returns something that does not match the contract. */
export class SummaryContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SummaryContractError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Read a stats counter, failing the contract when it is missing or invalid. */
const requireCount = (stats: Record<string, unknown>, key: string): number => {
  const value = stats[key];
  if (!isCount(value)) {
    throw new SummaryContractError(
      `Provider output has an invalid stats.${key}`,
    );
  }
  return value;
};

/**
 * Parse and validate a provider response. Any deviation from the contract is
 * an error rather than a best-effort guess: a summary with a missing stats
 * field means the provider changed, and that must be loud.
 */
export const parseSummaryResponse = (raw: string): SummaryResponse => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SummaryContractError(
      `Failed to parse provider output: ${raw.slice(0, 200)}`,
    );
  }

  if (!isRecord(parsed)) {
    throw new SummaryContractError("Provider output is not a JSON object");
  }
  if (typeof parsed.summary !== "string") {
    throw new SummaryContractError("Provider output is missing a summary");
  }

  const stats = parsed.stats;
  if (!isRecord(stats)) {
    throw new SummaryContractError("Provider output is missing stats");
  }

  return {
    summary: parsed.summary,
    stats: {
      messagesIn: requireCount(stats, "messagesIn"),
      blocksOut: requireCount(stats, "blocksOut"),
      toolCalls: requireCount(stats, "toolCalls"),
      toolResults: requireCount(stats, "toolResults"),
      tokenCount: requireCount(stats, "tokenCount"),
    },
  };
};

/** Extract the `[Heading]` names from a compiled summary, in order. */
export const extractSectionNames = (summary: string): string[] =>
  [...summary.matchAll(/^\[(.+?)\]/gm)]
    .map((match) => match[1])
    .filter((name): name is string => name !== undefined);

/**
 * Assert that a compiled summary only uses headings from the contract:
 * the four summary sections, or the brief transcript's role headings.
 * Unknown headings mean the provider changed the summary format.
 */
export const assertKnownSections = (summary: string): void => {
  const known = new Set<string>([...SUMMARY_SECTIONS, ...BRIEF_HEADINGS]);
  for (const name of extractSectionNames(summary)) {
    if (!known.has(name)) {
      throw new SummaryContractError(
        `Summary contains an unknown section heading: [${name}]`,
      );
    }
  }
};
