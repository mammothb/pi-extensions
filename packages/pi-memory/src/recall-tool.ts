import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  encodeProjectDir,
  listSessionArchive,
  sessionArchiveRoot,
} from "./lib/recall/archive";
import { formatArchiveOutput } from "./lib/recall/format-recall";
import { getActiveLineageEntryIds } from "./lib/recall/lineage";
import { runRecallPipeline } from "./lib/recall/recall-pipeline";
import {
  normalizeBranchScope,
  UnknownScopeError,
} from "./lib/recall/recall-scope";
import {
  parseArchiveScope,
  scopeArgument,
  selectSessions,
} from "./lib/recall/scope";
import { expandArchiveHits, searchArchive } from "./lib/recall/search-archive";

const PAGE_SIZE = 5;

export const registerRecallTool = (pi: ExtensionAPI) => {
  pi.registerTool({
    name: "mm_recall",
    label: "Memory Recall",
    description:
      "Recall earlier parts of a session — decisions made, files touched, commands run, " +
      "including anything dropped by compaction. Reach for this before telling the user you no longer " +
      "have the context. Plain keywords work best; a regex pattern is also accepted. Results are paged " +
      "(page); pass expand with entry indices to read full untruncated content. " +
      "scope picks which sessions to search: 'session' (default, this session), 'project' (every " +
      "session of this project), 'all' (every session on this machine), or a date range " +
      "'range:2026-06-01..2026-06-30'. branches:'all' also reaches turns that were edited or retried.",
    promptSnippet:
      "mm_recall: recall earlier parts of this session before saying the context is gone. " +
      "Plain keywords work best; scope:'project' reaches other sessions of this project, scope:'all' the whole machine.",
    parameters: Type.Object({
      query: Type.Optional(
        Type.String({
          description:
            "What to recall, in plain keywords (e.g. 'redis cache decision'). Multi-word queries are ranked by relevance. A regex pattern also works.",
        }),
      ),
      expand: Type.Optional(
        Type.Array(Type.Number(), {
          description: "Entry indices to return full untruncated content for",
        }),
      ),
      page: Type.Optional(
        Type.Number({
          description:
            "Page number (1-based) for paginated search results. Default: 1.",
        }),
      ),
      scope: Type.Optional(
        Type.Union(
          [
            Type.Literal("session"),
            Type.Literal("project"),
            Type.Literal("all"),
            Type.String({
              description:
                "A date range: 'range:2026-06-01..2026-06-30' (YYYY-MM-DD..YYYY-MM-DD).",
            }),
          ],
          {
            description:
              "Which sessions to search. 'session' (default) = this session. 'project' = every session of this project. 'all' = every session on this machine.",
          },
        ),
      ),
      branches: Type.Optional(
        Type.Union([Type.Literal("lineage"), Type.Literal("all")], {
          description:
            "Default 'lineage' covers the active conversation path. Use 'all' to also reach messages from other branches, such as turns that were edited or retried.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const sessionFile = ctx.sessionManager.getSessionFile();
      const branches = normalizeBranchScope(params.branches);

      let scope: "session" | "project" | "all" | "range" = "session";
      let from: string | undefined;
      let to: string | undefined;
      try {
        const parsed = parseArchiveScope(params.scope);
        scope = parsed.kind;
        from = parsed.from;
        to = parsed.to;
      } catch (err) {
        if (err instanceof UnknownScopeError) {
          return {
            content: [{ type: "text", text: err.message }],
            details: undefined,
            isError: true,
          };
        }
        throw err;
      }

      // The archive path: more than the current session.
      if (scope !== "session") {
        return runArchiveRecall({
          scope,
          from,
          to,
          query: params.query,
          page: params.page ?? 1,
          expand: params.expand,
          cwd: ctx.cwd,
          currentSessionFile: sessionFile ?? undefined,
        });
      }

      if (!sessionFile) {
        return {
          content: [{ type: "text", text: "No session file available." }],
          details: undefined,
        };
      }

      const lineageEntryIds =
        branches === "lineage"
          ? getActiveLineageEntryIds(ctx.sessionManager)
          : undefined;
      const page = params.page ?? 1;

      let continuationPrompt: string | undefined;
      if (params.query && page) {
        continuationPrompt = `/mm-recall ${params.query} page:`;
      }

      const { text } = runRecallPipeline({
        sessionFile,
        query: params.query,
        branches,
        lineageEntryIds,
        page,
        expand: params.expand,
        continuationPrompt,
      });

      return {
        content: [{ type: "text", text }],
        details: undefined,
      };
    },
  });
};

interface ArchiveRecallInput {
  scope: "session" | "project" | "all" | "range";
  from?: string;
  to?: string;
  query?: string;
  page: number;
  expand?: number[];
  cwd: string;
  currentSessionFile?: string;
}

/** The cross-session path: search pi's own session archive. */
async function runArchiveRecall(input: ArchiveRecallInput) {
  const { scope, from, to, query, page, expand, cwd, currentSessionFile } =
    input;

  const archive = await listSessionArchive(sessionArchiveRoot());
  const selection = selectSessions(
    scope === "range" ? { kind: "range", from, to } : { kind: scope },
    {
      archive,
      currentSessionFile,
      projectDir: encodeProjectDir(cwd),
    },
  );

  if (selection.sessions.length === 0) {
    return {
      content: [
        {
          type: "text" as const,
          text: `No sessions match ${selection.label}.`,
        },
      ],
      details: undefined,
    };
  }

  if (!query?.trim()) {
    return {
      content: [
        {
          type: "text" as const,
          text: `Give a query to search ${selection.label} (${selection.sessions.length} sessions).`,
        },
      ],
      details: undefined,
    };
  }

  if (expand && expand.length > 0) {
    const expanded = await expandArchiveHits(selection.sessions, query, expand);
    return {
      content: [
        {
          type: "text" as const,
          text: formatArchiveOutput(expanded, query, selection.label),
        },
      ],
      details: undefined,
    };
  }

  const hits = await searchArchive(selection.sessions, query);
  const start = (page - 1) * PAGE_SIZE;
  const scopeArg = scopeArgument(
    scope === "range" ? { kind: "range", from, to } : { kind: scope },
  );
  const paged = hits.slice(start, start + PAGE_SIZE);
  const totalPages = Math.ceil(hits.length / PAGE_SIZE);
  const header =
    totalPages > 1
      ? `Page ${page}/${totalPages} (${hits.length} total matches in ${selection.label})`
      : undefined;
  const continuation =
    start + PAGE_SIZE < hits.length
      ? `\n--- /mm-recall ${query} scope:${scopeArg} page:${page + 1} ---`
      : "";

  return {
    content: [
      {
        type: "text" as const,
        text:
          formatArchiveOutput(paged, query, selection.label, header) +
          continuation,
      },
    ],
    details: undefined,
  };
}
