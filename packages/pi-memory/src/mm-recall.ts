import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  encodeProjectDir,
  listSessionArchive,
  sessionArchiveRoot,
} from "./lib/recall/archive";
import {
  formatArchiveOutput,
  formatIncompleteNotice,
} from "./lib/recall/format-recall";
import { getActiveLineageEntryIds } from "./lib/recall/lineage";
import { runRecallPipeline } from "./lib/recall/recall-pipeline";
import {
  parseRecallScope,
  sessionContinuationPrompt,
  UnknownScopeError,
} from "./lib/recall/recall-scope";
import { scopeArgument, selectSessions } from "./lib/recall/scope";
import { searchArchive } from "./lib/recall/search-archive";

const PAGE_SIZE = 5;

export const registerMmRecallCommand = (pi: ExtensionAPI) => {
  pi.registerCommand("mm-recall", {
    description:
      "Recall earlier parts of this session, or older sessions. Plain keywords work best; " +
      "add scope:project for this project's other sessions, scope:all for every session on this machine, " +
      "or scope:range:2026-06-01..2026-06-30 for a date range.",
    handler: async (args: string, ctx) => {
      const sessionFile = ctx.sessionManager.getSessionFile();

      const raw = args.trim();
      const parsed = parseRecallScope(raw);
      const branches = parsed.branches;

      // Parse page:N from the query
      const pageMatch = /\bpage:(\d+)\b/i.exec(parsed.text);
      const page = pageMatch?.[1]
        ? Math.max(1, parseInt(pageMatch[1], 10))
        : undefined;
      const query =
        parsed.text.replace(/\bpage:\d+\b/i, "").trim() || undefined;

      // The archive path: more than the current session.
      if (parsed.scope !== "session") {
        await runArchiveCommand({
          pi,
          ctx,
          scope: parsed.scope,
          from: parsed.from,
          to: parsed.to,
          query,
          page: page ?? 1,
          cwd: ctx.cwd,
          currentSessionFile: sessionFile ?? undefined,
        });
        return;
      }

      if (!sessionFile) {
        ctx.ui.notify("No session file available.", "error");
        return;
      }

      const lineageEntryIds =
        branches === "lineage"
          ? getActiveLineageEntryIds(ctx.sessionManager)
          : undefined;

      const continuationPrompt = query
        ? sessionContinuationPrompt(query, branches, page ?? 1)
        : undefined;

      const { text } = runRecallPipeline({
        sessionFile,
        query,
        branches,
        lineageEntryIds,
        page,
        expand: undefined,
        continuationPrompt,
      });

      pi.sendMessage(
        {
          customType: "mm-recall",
          content: text,
          display: true,
        },
        { triggerTurn: true },
      );
    },
  });
};

interface ArchiveCommandInput {
  pi: ExtensionAPI;
  ctx: {
    cwd: string;
    ui: { notify: (msg: string, level: "info" | "warning" | "error") => void };
  };
  scope: "project" | "all" | "range";
  from?: string;
  to?: string;
  query?: string;
  page: number;
  cwd: string;
  currentSessionFile?: string;
}

/** The cross-session path of `/mm-recall`. */
async function runArchiveCommand(input: ArchiveCommandInput) {
  const { pi, ctx, scope, from, to, query, page, cwd, currentSessionFile } =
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

  if (!query?.trim()) {
    ctx.ui.notify(
      `Give a query to search ${selection.label} (${selection.sessions.length} sessions).`,
      "warning",
    );
    return;
  }

  if (selection.sessions.length === 0) {
    ctx.ui.notify(`No sessions match ${selection.label}.`, "warning");
    return;
  }

  const { hits, complete } = await searchArchive(selection.sessions, query);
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

  pi.sendMessage(
    {
      customType: "mm-recall",
      content:
        formatArchiveOutput(paged, query, selection.label, header) +
        continuation +
        (complete ? "" : `\n\n${formatIncompleteNotice()}`),
      display: true,
    },
    { triggerTurn: true },
  );
}

export { UnknownScopeError };
