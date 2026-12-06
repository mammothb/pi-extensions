import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBeforeCompactHook } from "./src/before-compact.js";
import { scaffoldSettings } from "./src/lib/compact/settings.js";
import { registerMemoryInjection } from "./src/memory-injection.js";
import { registerMemoryLifecycle } from "./src/memory-lifecycle.js";
import { registerMemoryTools } from "./src/memory-tools.js";
import { registerMmCompactCommand } from "./src/mm-compact.js";
import { registerMmMemoryCommand } from "./src/mm-memory.js";
import { registerMmRecallCommand } from "./src/mm-recall.js";
import { registerRecallTool } from "./src/recall-tool.js";
import { registerToolResultCleanup } from "./src/tool-result-cleanup.js";

export default (pi: ExtensionAPI) => {
  scaffoldSettings();
  registerBeforeCompactHook(pi);
  registerMmCompactCommand(pi);
  registerMmRecallCommand(pi);
  registerRecallTool(pi);
  registerMemoryTools(pi);
  registerMemoryInjection(pi);
  registerMemoryLifecycle(pi);
  registerMmMemoryCommand(pi);
  registerToolResultCleanup(pi);
};
