import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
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
  formatScratchpadFile,
  formatScratchpadItems,
  formatStoredEntry,
} from "./lib/memory/format";
import {
  ensureStoreLayout,
  resolveMemoryDir,
  storePaths,
} from "./lib/memory/paths";
import {
  addScratchpadItem,
  clearScratchpadDone,
  parseScratchpad,
  setScratchpadDone,
} from "./lib/memory/scratchpad";
import { MemoryStore } from "./lib/memory/store";
import { noteMemoryWrite } from "./memory-injection";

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
      const options = { sessionId: ctx.sessionManager.getSessionId() };
      if (target === "daily") {
        const result = await store.appendDaily(content, options);
        await noteMemoryWrite();
        return textResult(formatStoredEntry(result, content));
      }

      const result =
        params.mode === "overwrite"
          ? await store.overwriteLatest(content, options)
          : await store.writeEntry(content, options);
      await noteMemoryWrite();
      return textResult(formatStoredEntry(result, content));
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
        await noteMemoryWrite();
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
        await noteMemoryWrite();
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
      await noteMemoryWrite();
      const items = parseScratchpad(content);
      return textResult(
        `Cleared ${result} completed scratchpad item${result === 1 ? "" : "s"}.\n\n${formatScratchpadItems(items)}`,
      );
    },
  });
};
