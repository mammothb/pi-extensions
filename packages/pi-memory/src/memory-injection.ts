import { relative } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadSettings, type MmCompactSettings } from "./lib/compact/settings";
import {
  buildContext,
  type ContextBudgets,
  type ContextSource,
} from "./lib/memory/context";
import { todayStr, yesterdayStr } from "./lib/memory/entries";
import {
  diffFingerprints,
  fingerprintStore,
  hashFingerprint,
  isEmptyChange,
  type StoreChanges,
  type StoreFingerprint,
} from "./lib/memory/fingerprint";
import { resolveMemoryDir, storePaths } from "./lib/memory/paths";
import { parseScratchpad } from "./lib/memory/scratchpad";
import { MemoryStore } from "./lib/memory/store";

/** The prompt section the memory block is contributed under. */
export const MEMORY_SECTION = "mm_memory";

/**
 * Session state for the injection.
 *
 * The rendered block is **byte-stable**: it is rendered at session start (and
 * at compaction boundaries) and then re-used verbatim, so pi's prompt-section
 * diff stays empty and the provider's cached prefix survives.
 */
interface InjectionState {
  /** The rendered snapshot. */
  block: string;
  /** The store fingerprint the snapshot was rendered from. */
  fingerprint: StoreFingerprint | null;
}

const state: InjectionState = { block: "", fingerprint: null };

const budgetsFrom = (settings: MmCompactSettings): ContextBudgets => ({
  scratchpad: settings.contextSections.scratchpad,
  today: settings.contextSections.today,
  longTerm: settings.contextSections.longTerm,
  yesterday: settings.contextSections.yesterday,
  total: settings.contextMaxChars,
});

const buildSource = async (
  store: MemoryStore,
  settings: MmCompactSettings,
): Promise<ContextSource> => {
  const scratchpad = settings.scratchpad.enabled
    ? parseScratchpad(await store.readScratchpad())
        .filter((item) => !item.done)
        .map((item) => `- [ ] ${item.text}`)
        .join("\n")
    : "";
  const today = (await store.readDaily(todayStr()))?.entries ?? [];
  const yesterday = (await store.readDaily(yesterdayStr()))?.entries ?? [];

  return {
    scratchpad,
    today,
    yesterday,
    longTerm: await store.listEntries(),
    date: todayStr(),
    yesterdayDate: yesterdayStr(),
  };
};

/** Render the memory block from the store and remember the fingerprint. */
export const refreshMemorySnapshot = async (): Promise<string> => {
  const settings = loadSettings();
  const paths = storePaths(resolveMemoryDir({ settings }));
  const store = new MemoryStore(paths);
  // The baseline is taken **before** the content is read: a write that
  // lands between the two then stays visible to the next change detection
  // instead of being swallowed by the snapshot.
  const fingerprint = await fingerprintStore(paths);
  const block = buildContext(
    await buildSource(store, settings),
    budgetsFrom(settings),
  );
  state.block = block;
  state.fingerprint = fingerprint;
  return block;
};

/**
 * Absorb a write this session made.
 *
 * The fingerprint is updated so the change is not mistaken for an external
 * one at the next turn. The rendered block is deliberately **not** refreshed:
 * the write is already in the model's tool-call history, and re-rendering
 * would break the prompt-cache prefix.
 *
 * Only the files this session wrote are acknowledged. Another session's
 * change must stay visible for the next notice — otherwise it would be
 * absorbed here and never reported.
 */
export const noteMemoryWrite = async (written?: string[]): Promise<void> => {
  const settings = loadSettings();
  const paths = storePaths(resolveMemoryDir({ settings }));
  const current = await fingerprintStore(paths);
  if (!written || written.length === 0) {
    state.fingerprint = current;
    return;
  }
  const mine = new Set(written.map((path) => relative(paths.root, path)));
  const files = new Map(current.files);
  for (const [path, file] of state.fingerprint?.files ?? []) {
    // Keep the old baseline for the files this session did not touch.
    if (!mine.has(path) && !files.has(path)) {
      files.set(path, file);
    }
  }
  state.fingerprint = { files, hash: hashFingerprint(files) };
};

/** The block currently injected. */
export const currentMemoryBlock = (): string => state.block;

/** The notice shown when the store changed outside this session. */
export const formatChangeNotice = (changes: StoreChanges): string => {
  const parts = [
    ...changes.added.map((path) => `${path} (new)`),
    ...changes.modified.map((path) => `${path} (modified)`),
    ...changes.removed.map((path) => `${path} (removed)`),
  ];
  const count = parts.length;
  return `mm_memory: ${count} ${count === 1 ? "file" : "files"} changed outside this session — ${parts.join(", ")}. Call mm_memory_read to read them.`;
};

/**
 * Detect a change made by another session or by a human, and report it once.
 * Returns null when nothing changed.
 */
export const detectExternalChange = async (): Promise<string | null> => {
  const settings = loadSettings();
  const paths = storePaths(resolveMemoryDir({ settings }));
  const current = await fingerprintStore(paths);
  const changes = diffFingerprints(state.fingerprint, current);
  state.fingerprint = current;
  if (isEmptyChange(changes)) {
    return null;
  }
  return formatChangeNotice(changes);
};

/**
 * Wire the memory block into the prompt.
 *
 * pi 1.8 prompt *sections* are a named block that pi diffs against the
 * transcript and patches only when it changes. An unchanged section costs
 * nothing and keeps the provider's cached prefix intact.
 *
 * `delta` (the default) keeps the block byte-stable and reports changes made
 * outside this session as a tail message, so the request prefix never moves.
 */
export const registerMemoryInjection = (pi: ExtensionAPI) => {
  pi.on("session_start", async () => {
    // A new session starts from a clean slate: if the refresh fails, the
    // previous session's block must not be injected here.
    state.block = "";
    state.fingerprint = null;
    try {
      await refreshMemorySnapshot();
    } catch {
      // A broken store must not stop the session from starting.
    }
  });

  pi.on("session_before_compact", async () => {
    // Compaction is a deliberate cache boundary — refresh the snapshot here.
    try {
      await refreshMemorySnapshot();
    } catch {
      // ignore
    }
  });

  pi.on("before_agent_start", async (event) => {
    const settings = loadSettings();
    if (settings.inject === "off") {
      return;
    }

    if (settings.inject === "refresh" || settings.inject === "snapshot") {
      try {
        await refreshMemorySnapshot();
      } catch {
        // keep the previous block
      }
    }

    // Always re-assign the same bytes: pi's section diff stays empty.
    event.systemPromptOptions.sections[MEMORY_SECTION] = state.block;

    if (settings.inject !== "delta") {
      return;
    }

    let notice: string | null = null;
    try {
      notice = await detectExternalChange();
    } catch {
      notice = null;
    }
    if (!notice) {
      return;
    }

    return {
      message: {
        customType: MEMORY_SECTION,
        content: notice,
        display: false,
      },
    };
  });
};
