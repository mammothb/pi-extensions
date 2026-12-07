import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expandTilde } from "@mammothb/pi-shared";
import { Type } from "typebox";
import { loadSettings } from "./lib/compact/settings";
import { loadAliases } from "./lib/memory/aliases";
import { buildCorpus } from "./lib/memory/corpus";
import {
  formatStamp,
  isValidDateStr,
  sessionToken,
  todayStr,
} from "./lib/memory/entries";
import {
  formatDailyDates,
  formatDailyEntries,
  formatLongTermEntries,
  formatMemoryGet,
  formatScratchpadFile,
  formatScratchpadItems,
  formatSearchResults,
  formatStoredEntry,
} from "./lib/memory/format";
import {
  ensureStoreLayout,
  resolveMemoryDir,
  storePaths,
} from "./lib/memory/paths";
import {
  type AliasTable,
  expandAliases,
  lexicalVariants,
  parseQueryDocument,
} from "./lib/memory/query";
import {
  buildSignals,
  filterNegated,
  fuse,
  type RankContext,
} from "./lib/memory/rank";
import {
  addScratchpadItem,
  clearScratchpadDone,
  parseScratchpad,
  setScratchpadDone,
} from "./lib/memory/scratchpad";
import { MemoryStore, type WriteOptions } from "./lib/memory/store";
import { noteMemoryWrite, refreshMemorySnapshot } from "./memory-injection";

/** Open the memory store for the current environment. */
const openStore = (): MemoryStore => {
  const paths = storePaths(resolveMemoryDir());
  ensureStoreLayout(paths);
  return new MemoryStore(paths);
};

const textResult = (text: string) => ({
  content: [{ type: "text" as const, text }],
  details: undefined,
});

const errorResult = (text: string) => ({
  content: [{ type: "text" as const, text }],
  details: undefined,
  isError: true,
});

/** The alias table for the current configuration. */
const loadAliasTable = (memoryDir: string): AliasTable => {
  const settings = loadSettings();
  if (!settings.aliases.enabled) {
    return {};
  }
  const file = settings.aliases.file
    ? expandTilde(settings.aliases.file)
    : `${memoryDir}/aliases.json`;
  return loadAliases(file);
};

export const registerMemoryTools = (pi: ExtensionAPI) => {
  pi.registerTool({
    name: "mm_memory_write",
    label: "Memory Write",
    description:
      "Write a durable memory that survives across sessions — decisions, preferences, " +
      "project conventions, constraints the user wants remembered later. Not for transient " +
      "chatter or anything already obvious from the repo. " +
      "target 'long_term' (default) stores a curated memory: one entry per write, newest first. " +
      "target 'daily' appends a timestamped note to today's work log. " +
      "mode 'overwrite' (long_term only) replaces the most recent long-term entry instead of " +
      "adding a new one. Returns the entry id and docId — keep the docId, it is how an entry is " +
      "looked up or superseded later.",
    promptSnippet:
      "mm_memory_write: record a decision, preference or constraint so it survives into future sessions.",
    parameters: Type.Object({
      target: Type.Optional(
        Type.Union([Type.Literal("long_term"), Type.Literal("daily")], {
          description:
            "Where to store it. 'long_term' (default) = curated memory, one entry per write. 'daily' = append a note to today's work log.",
        }),
      ),
      content: Type.String({
        description:
          "The memory itself. Plain text; markdown, #tags and [[links]] are allowed and make it easier to find later.",
      }),
      mode: Type.Optional(
        Type.Union([Type.Literal("append"), Type.Literal("overwrite")], {
          description:
            "'append' (default) adds a new long-term entry. 'overwrite' replaces the most recent long-term entry with this content. Long-term only.",
        }),
      ),
      supersedes: Type.Optional(
        Type.String({
          description:
            "The docId of the curated memory this one replaces (8 hex characters, from mm_memory_search or mm_memory_write). The old entry is kept on disk but leaves the prompt and the search results. Cannot be combined with mode 'overwrite'.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const target = params.target ?? "long_term";
      const content = params.content?.trim() ?? "";
      if (!content) {
        return errorResult("Nothing to store: `content` is empty.");
      }
      if (target === "daily" && params.mode === "overwrite") {
        return errorResult(
          "mode 'overwrite' applies to long_term only — the daily log is append-only.",
        );
      }

      const store = openStore();
      const options: WriteOptions = {
        sessionId: ctx.sessionManager.getSessionId(),
      };
      if (target === "daily") {
        if (params.supersedes) {
          return errorResult(
            "`supersedes` applies to curated memories — the daily log is append-only. Use mm_memory_forget to remove a daily note.",
          );
        }
        const result = await store.appendDaily(content, options);
        await noteMemoryWrite([result.path]);
        return textResult(formatStoredEntry(result, content));
      }

      if (params.supersedes) {
        if (params.mode === "overwrite") {
          return errorResult(
            "`supersedes` cannot be combined with mode 'overwrite' — a superseding entry is a new entry, not a replacement of the newest one.",
          );
        }
        const docId = params.supersedes.trim().toLowerCase();
        const replaced = await store.findByDocId(docId);
        if (!replaced) {
          return errorResult(
            `No memory with docId "${docId}" to supersede. Use mm_memory_search to find the right one.`,
          );
        }
        if (replaced.kind !== "long_term") {
          return errorResult(
            `"${docId}" is a daily log entry — only curated memories can be superseded. Use mm_memory_forget to remove it.`,
          );
        }
        if (replaced.superseded) {
          return errorResult(
            `"${docId}" is already superseded — it has been replaced by a later entry.`,
          );
        }
        options.supersedes = docId;
      }

      const result =
        params.mode === "overwrite"
          ? await store.overwriteLatest(content, options)
          : await store.writeEntry(content, options);
      if (options.supersedes) {
        // A superseding write changes what the prompt should say — the
        // replaced entry has to leave the injected block. The snapshot is
        // refreshed (the prompt-cache prefix moves) because the tool tells
        // the model that the entry left the prompt.
        await refreshMemorySnapshot();
      } else {
        await noteMemoryWrite([result.path]);
      }
      const suffix = options.supersedes
        ? `\n\nSuperseded ${options.supersedes}. It stays on disk, out of the prompt and out of the search results.`
        : "";
      return textResult(`${formatStoredEntry(result, content)}${suffix}`);
    },
  });

  pi.registerTool({
    name: "mm_memory_read",
    label: "Memory Read",
    description:
      "Read the durable memory store — the facts and decisions that survive across sessions. " +
      "target 'long_term' (default) lists the curated memories newest first with their docIds " +
      "and full text. target 'scratchpad' shows the open checklist. target 'daily' shows one " +
      "day's work log (defaults to today; pass date 'YYYY-MM-DD' for another day). " +
      "target 'list' lists the available daily logs newest first. " +
      "Use it to answer 'what did we decide' or 'what do we use' instead of guessing or re-asking.",
    promptSnippet:
      "mm_memory_read: look up what was decided or remembered in earlier sessions.",
    parameters: Type.Object({
      target: Type.Optional(
        Type.Union(
          [
            Type.Literal("long_term"),
            Type.Literal("scratchpad"),
            Type.Literal("daily"),
            Type.Literal("list"),
          ],
          {
            description:
              "What to read. 'long_term' (default) = curated memories. 'scratchpad' = the checklist. 'daily' = one day's work log. 'list' = the available daily logs.",
          },
        ),
      ),
      date: Type.Optional(
        Type.String({
          description:
            "Day to read, 'YYYY-MM-DD'. Only used by target 'daily'; defaults to today.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const target = params.target ?? "long_term";
      const store = openStore();

      if (target === "list") {
        const listed = await store.listDaily();
        return textResult(formatDailyDates(listed.dates));
      }

      if (target === "scratchpad") {
        return textResult(formatScratchpadFile(await store.readScratchpad()));
      }

      if (target === "daily") {
        const date = params.date?.trim() ?? todayStr();
        if (!isValidDateStr(date)) {
          return errorResult(
            `Invalid date "${date}" — expected YYYY-MM-DD on a real day (e.g. 2026-02-15).`,
          );
        }
        const daily = await store.readDaily(date);
        if (!daily) {
          return textResult(`No daily log for ${date}.`);
        }
        return textResult(
          formatDailyEntries(daily.entries, daily.text ?? undefined),
        );
      }

      const entries = await store.listEntries();
      return textResult(formatLongTermEntries(entries));
    },
  });

  pi.registerTool({
    name: "mm_memory_search",
    label: "Memory Search",
    description:
      "Search the durable memory — the decisions, preferences and facts that survive across " +
      "sessions. Use it instead of guessing or re-asking. " +
      "The query may be a plain question ('what did we decide about the database?') or a " +
      "query document: 'lex:' for the search terms, 'hyde:' for a hypothetical answer passage " +
      "you write yourself, 'vec:' for concepts in other words, 'intent:' for disambiguation. " +
      "mode 'hybrid' (default) fuses several signals; 'keyword' is plain BM25. " +
      "Each hit carries a docId — pass it to mm_memory_get to read the whole entry.",
    promptSnippet:
      "mm_memory_search: find what was decided or remembered in earlier sessions.",
    parameters: Type.Object({
      query: Type.String({
        description:
          "What to look for. Plain words work; a query document ('lex:', 'hyde:', 'vec:', 'intent:') is more precise.",
      }),
      mode: Type.Optional(
        Type.Union([Type.Literal("keyword"), Type.Literal("hybrid")], {
          description:
            "'hybrid' (default) fuses BM25 with tag, link, recency and kind signals. 'keyword' is plain BM25.",
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "How many hits to return (1-25). Default: 5.",
        }),
      ),
      page: Type.Optional(
        Type.Number({
          description: "Page number (1-based) of the results. Default: 1.",
        }),
      ),
      explain: Type.Optional(
        Type.Boolean({
          description:
            "Show the per-signal score trace for every hit (which signal matched, its rank and weight).",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const settings = loadSettings();
      const mode = params.mode ?? settings.search.mode;
      const limit = Math.min(
        25,
        Math.max(1, Math.round(params.limit ?? settings.search.limit)),
      );
      const page = Math.max(1, Math.round(params.page ?? 1));

      const paths = storePaths(resolveMemoryDir());
      const store = new MemoryStore(paths);
      const documents = await buildCorpus(store);
      if (documents.length === 0) {
        return textResult("No memories stored yet.");
      }

      const query = parseQueryDocument(params.query ?? "");
      const aliases = loadAliasTable(paths.root);
      const corpusTags = new Set(documents.flatMap((doc) => doc.tags));
      const corpusLinks = new Set(documents.flatMap((doc) => doc.links));
      const variants = lexicalVariants(query, corpusTags, corpusLinks).map(
        (terms) => expandAliases(terms, aliases),
      );

      const ctx: RankContext = {
        documents,
        query,
        variants,
        aliases,
        now: new Date(),
      };

      const signals = buildSignals(settings.search.signals, ctx).filter(
        (signal) =>
          mode === "hybrid" ||
          signal.name.startsWith("bm25") ||
          signal.name === "hyde",
      );
      const results = filterNegated(fuse(signals, ctx), query);

      const start = (page - 1) * limit;
      const paged = results.slice(start, start + limit);
      if (paged.length === 0) {
        return textResult(
          results.length === 0
            ? "No matching memories."
            : `No results on page ${page}.`,
        );
      }

      const terms = variants.flat();
      const header = `Found ${results.length} ${results.length === 1 ? "memory" : "memories"}${results.length > limit ? ` (page ${page} of ${Math.ceil(results.length / limit)})` : ""}.`;
      const continuation =
        start + limit < results.length
          ? `\nUse page:${page + 1} for more results.`
          : "";
      return textResult(
        `${header}\n\n${formatSearchResults(paged, terms, { explain: params.explain === true })}${continuation}`,
      );
    },
  });

  pi.registerTool({
    name: "mm_memory_get",
    label: "Memory Get",
    description:
      "Read one memory entry in full by its docId — the id mm_memory_search returns. Use it " +
      "when a search hit looks relevant but the snippet is not enough.",
    promptSnippet: "mm_memory_get: read one memory entry in full by docId.",
    parameters: Type.Object({
      docid: Type.String({
        description:
          "The docId of the entry (8 hex characters), as returned by mm_memory_search.",
      }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const docid = (params.docid ?? "").trim().toLowerCase();
      if (!docid) {
        return errorResult("`docid` is required.");
      }

      const paths = storePaths(resolveMemoryDir());
      const store = new MemoryStore(paths);
      const documents = await buildCorpus(store);
      const found =
        documents.find((doc) => doc.docId === docid) ??
        documents.find((doc) => doc.id.toLowerCase() === docid);
      if (!found) {
        return errorResult(
          `No memory with docId "${docid}". Use mm_memory_search to find the right one.`,
        );
      }
      return textResult(formatMemoryGet(found));
    },
  });

  pi.registerTool({
    name: "mm_memory_forget",
    label: "Memory Forget",
    description:
      "Delete memories containing a given text — a hard delete, not a correction. " +
      "Use mm_memory_write with `supersedes` when a fact changed: that keeps the old entry " +
      "on disk but takes it out of the prompt and the search results, so nothing is lost. " +
      "Forget is for the things that should not be there at all.",
    promptSnippet:
      "mm_memory_forget: delete memories that should not be there (a hard delete).",
    parameters: Type.Object({
      match: Type.String({
        description:
          "The text to match (case-insensitive substring). Every matching memory is deleted.",
      }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const match = params.match?.trim() ?? "";
      if (!match) {
        return errorResult("`match` is required.");
      }
      const store = openStore();
      const removed = await store.forget(match);
      if (removed.length === 0) {
        return textResult(`No memory matched "${match}" — nothing deleted.`);
      }
      // A deletion changes what the prompt should say: refresh the block.
      await refreshMemorySnapshot();
      const lines = removed
        .slice(0, 10)
        .map(
          (entry) =>
            `- [${entry.kind}] ${entry.text.replace(/\s+/g, " ").trim()}`,
        );
      const more =
        removed.length > 10 ? `\n…and ${removed.length - 10} more.` : "";
      return textResult(
        `Deleted ${removed.length} ${removed.length === 1 ? "memory" : "memories"} matching "${match}".${more}\n\n${lines.join("\n")}`,
      );
    },
  });

  pi.registerTool({
    name: "mm_memory_purge",
    label: "Memory Purge",
    description:
      "Bulk-remove superseded memories — the entries a later entry replaced. " +
      "Safe by construction: the current fact survives in the entry that replaced it, " +
      "only the old wording goes. Without confirm: true it only previews what would go.",
    promptSnippet:
      "mm_memory_purge: bulk-remove superseded memories (needs confirm: true).",
    parameters: Type.Object({
      scope: Type.Optional(
        Type.Literal("superseded", {
          description:
            "What to purge. 'superseded' (default) = the entries that were replaced by a later one.",
        }),
      ),
      confirm: Type.Optional(
        Type.Boolean({
          description:
            "Must be true to actually delete. Without it, the call previews what would be removed.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const scope = params.scope ?? "superseded";
      if (scope !== "superseded") {
        return errorResult(
          `Unknown purge scope "${scope}". The only scope is "superseded".`,
        );
      }
      const store = openStore();
      const superseded = await store.listSuperseded();
      if (superseded.length === 0) {
        return textResult("Nothing to purge — no superseded memories.");
      }
      const preview = superseded
        .slice(0, 10)
        .map(
          (entry) =>
            `- ${entry.text.replace(/\s+/g, " ").trim().slice(0, 160)}`,
        );
      const more =
        superseded.length > 10 ? `\n…and ${superseded.length - 10} more.` : "";
      if (params.confirm !== true) {
        return textResult(
          `mm_memory_purge would remove ${superseded.length} superseded ${superseded.length === 1 ? "memory" : "memories"} — the current facts stay untouched.\n\n${preview.join("\n")}${more}\n\nCall again with confirm: true to delete them.`,
        );
      }
      const result = await store.purgeSuperseded();
      await refreshMemorySnapshot();
      return textResult(
        `Purged ${result.removed} superseded ${result.removed === 1 ? "memory" : "memories"} (${result.bytes} bytes freed).`,
      );
    },
  });

  pi.registerTool({
    name: "mm_scratchpad",
    label: "Scratchpad",
    description:
      "Manage the scratchpad — a short checklist of open work that is injected into every " +
      "session, so it is the right place for 'remember to do this', not for facts. " +
      "action 'add' appends an item (timestamped). action 'done' / 'undo' flip the checkbox of " +
      "the first item whose text contains `text`. action 'clear_done' removes completed items. " +
      "action 'list' (default) shows the checklist. Notes you wrote by hand in the file are kept.",
    promptSnippet: "mm_scratchpad: track open work items across sessions.",
    parameters: Type.Object({
      action: Type.Optional(
        Type.Union(
          [
            Type.Literal("add"),
            Type.Literal("done"),
            Type.Literal("undo"),
            Type.Literal("clear_done"),
            Type.Literal("list"),
          ],
          {
            description:
              "What to do. 'list' (default) = show the checklist. 'add' = append an item. 'done'/'undo' = tick/untick the item matching `text`. 'clear_done' = remove completed items.",
          },
        ),
      ),
      text: Type.Optional(
        Type.String({
          description:
            "The item text. Required for 'add' (the new item). For 'done'/'undo' it is the substring that identifies the item.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const action = params.action ?? "list";
      const store = openStore();
      const text = params.text?.trim() ?? "";

      if (action === "list") {
        const items = parseScratchpad(await store.readScratchpad());
        return textResult(formatScratchpadItems(items));
      }

      if (action === "add") {
        if (!text) {
          return errorResult("action 'add' needs `text` — the item to add.");
        }
        const stamp = formatStamp(
          new Date(),
          sessionToken(ctx.sessionManager.getSessionId()),
        );
        const { content } = await store.updateScratchpad((current) => ({
          content: addScratchpadItem(current, text, stamp),
          result: null,
        }));
        await noteMemoryWrite([store.paths.scratchpadFile]);
        const items = parseScratchpad(content);
        return textResult(
          `Added to the scratchpad.\n\n${formatScratchpadItems(items)}`,
        );
      }

      if (action === "done" || action === "undo") {
        if (!text) {
          return errorResult(
            `action '${action}' needs \`text\` — the substring identifying the item.`,
          );
        }
        const done = action === "done";
        const { content, result } = await store.updateScratchpad((current) => {
          const updated = setScratchpadDone(current, text, done);
          return { content: updated.content, result: updated.item };
        });
        await noteMemoryWrite([store.paths.scratchpadFile]);
        if (!result) {
          return errorResult(
            `No ${done ? "open" : "completed"} scratchpad item matches "${text}".`,
          );
        }
        const items = parseScratchpad(content);
        return textResult(
          `${done ? "Marked done" : "Marked open"}: ${result.text}\n\n${formatScratchpadItems(items)}`,
        );
      }

      // clear_done
      const { content, result } = await store.updateScratchpad((current) => {
        const cleared = clearScratchpadDone(current);
        return { content: cleared.content, result: cleared.removed };
      });
      await noteMemoryWrite([store.paths.scratchpadFile]);
      const items = parseScratchpad(content);
      return textResult(
        `Cleared ${result} completed scratchpad item${result === 1 ? "" : "s"}.\n\n${formatScratchpadItems(items)}`,
      );
    },
  });
};
