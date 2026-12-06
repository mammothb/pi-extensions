import {
  convertToLlm,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { collectLiveMessages } from "./lib/compact/build-own-cut";
import { loadSettings } from "./lib/compact/settings";
import { createSummaryProvider } from "./lib/compact/summary-provider";
import type { BranchEntry } from "./lib/compact/types";
import { shouldSummarize, writeExitSummary } from "./lib/memory/exit-summary";
import { resolveMemoryDir, storePaths } from "./lib/memory/paths";
import { MemoryStore } from "./lib/memory/store";

/**
 * Wire the session lifecycle into the memory store.
 *
 * On a clean quit the session gets a structured summary in today's daily
 * log, so a later session can recall what happened. The summary comes from the
 * same provider the compaction uses — no model call, no new binary.
 */
export const registerMemoryLifecycle = (pi: ExtensionAPI) => {
  pi.on("session_shutdown", async (event, ctx) => {
    const settings = loadSettings();
    if (!settings.exitSummary.enabled) {
      return;
    }
    if (!shouldSummarize(event.reason, settings.exitSummary.onTransitions)) {
      return;
    }

    try {
      const branch = ctx.sessionManager.getBranch() as unknown as BranchEntry[];
      const live = collectLiveMessages(branch);
      if (live.length === 0) {
        return;
      }

      const provider = createSummaryProvider({
        timeoutMs: settings.exitSummary.timeoutMs,
      });
      const store = new MemoryStore(storePaths(resolveMemoryDir()));
      await writeExitSummary(store, provider, {
        messages: convertToLlm(
          live.map((entry) => entry.message) as unknown as Parameters<
            typeof convertToLlm
          >[0],
        ),
        sessionId: ctx.sessionManager.getSessionId(),
        timeoutMs: settings.exitSummary.timeoutMs,
      });
    } catch {
      // Never block the quit on a failed summary.
    }
  });
};
