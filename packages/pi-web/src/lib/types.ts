import type { Static } from "typebox";
import Type, { type TUnsafe, Unsafe } from "typebox";

/**
 * A string enum schema: `{ type: "string", enum: [...] }`.
 *
 * Providers such as Google's API reject `anyOf`/`const` patterns, so a plain
 * union of literals is not an option. pi-ai's `StringEnum` builds this shape
 * but returns a `@earendil-works/pi-schema` type, which cannot be composed
 * with this package's `typebox` schemas — `Static` degrades to `unknown` and
 * `Type.Optional` stops being optional. `Type.Unsafe` keeps the same JSON
 * shape with a precise static type.
 */
const StringEnum = <T extends readonly string[]>(
  values: T,
  options?: { description?: string },
): TUnsafe<T[number]> =>
  Unsafe<T[number]>({
    type: "string",
    enum: [...values],
    ...(options?.description ? { description: options.description } : {}),
  });

// ── webfetch types ──────────────────────────────────────────────────────

export const FormatSchema = StringEnum(["text", "markdown", "html"] as const, {
  description:
    "The format to return the content in - text, markdown, or html (default: 'markdown')",
});
export type Format = Static<typeof FormatSchema>;

export type Header = Record<
  "User-Agent" | "Accept" | "Accept-Language",
  string
>;

// ── websearch types ─────────────────────────────────────────────────────

/**
 * A search provider implementation.
 *
 * Each provider encapsulates the logic for calling a specific search backend
 * (MCP server, REST API, etc.) and returns the search results as a text string.
 */
export interface SearchProvider {
  /** Human-readable provider name (e.g. "exa-mcp", "brave", "tavily"). */
  readonly name: string;

  /** Usage notes shown in the tool description for the LLM. */
  readonly usageNotes: string;

  /**
   * Execute a search and return the result text.
   * Returns undefined if the search returned no results.
   */
  search(args: SearchArgs, signal?: AbortSignal): Promise<string | undefined>;
}

export const WebsearchParameters = Type.Object({
  query: Type.String({ description: "Web search query" }),
  numResults: Type.Optional(
    Type.Number({
      description: "Number of search results to return (default: 8)",
    }),
  ),
  livecrawl: Type.Optional(
    StringEnum(["fallback", "preferred"] as const, {
      description:
        "Live crawl mode - 'fallback': use live crawling as backup if cached content unavailable, 'preferred': prioritize live crawling (default: 'fallback')",
    }),
  ),
  type: Type.Optional(
    StringEnum(["auto", "fast", "deep"] as const, {
      description:
        "Search type - 'auto': balanced search, 'fast': quick results, 'deep': comprehensive search (default: 'auto')",
    }),
  ),
  contextMaxCharacters: Type.Optional(
    Type.Number({
      description:
        "Maximum characters for context string optimized for LLMs (default: 10000)",
    }),
  ),
});

export type SearchArgs = Static<typeof WebsearchParameters>;

export const McpResultPayload = Type.Object({
  result: Type.Object({
    content: Type.Array(
      Type.Object({
        type: Type.String(),
        text: Type.String(),
      }),
    ),
  }),
});
