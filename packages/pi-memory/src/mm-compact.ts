import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  clearLastCompactionFailure,
  formatCompactionStats,
  getLastCompactionFailure,
  getLastCompactionStats,
} from "./before-compact";
import {
  buildMmCompactInstructions,
  parseKeepAndPrompt,
} from "./lib/compact/compact-args";

export const registerMmCompactCommand = (pi: ExtensionAPI) => {
  pi.registerCommand("mm-compact", {
    description: "Compact conversation with mm-cli structured summary",
    handler: async (args: string, ctx) => {
      const { followUpPrompt, keepUserTurns } = parseKeepAndPrompt(args);
      // Clear any failure from an earlier attempt: pi can reject this
      // compaction ("Already compacted", "Nothing to compact") before the
      // session_before_compact hook runs, and the message shown must belong
      // to this attempt.
      clearLastCompactionFailure();
      ctx.compact({
        customInstructions: buildMmCompactInstructions(keepUserTurns),
        onComplete: () => {
          const stats = getLastCompactionStats();
          if (stats) {
            ctx.ui.notify(formatCompactionStats(stats), "info");
          } else {
            ctx.ui.notify("Compacted with mm-compact", "info");
          }
          if (followUpPrompt) {
            pi.sendUserMessage(followUpPrompt);
          }
        },
        onError: (err) => {
          const failure = getLastCompactionFailure();
          if (failure) {
            ctx.ui.notify(failure, "error");
            return;
          }
          if (
            err.message === "Compaction cancelled" ||
            err.message === "Already compacted"
          ) {
            ctx.ui.notify("Nothing to compact", "warning");
          } else {
            ctx.ui.notify(`Compaction failed: ${err.message}`, "error");
          }
        },
      });
    },
  });
};
