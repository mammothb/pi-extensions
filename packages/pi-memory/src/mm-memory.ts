import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  loadSettingsReport,
  type MmCompactSettings,
  SETTINGS_ENV_OVERRIDES,
} from "./lib/compact/settings";
import { todayStr } from "./lib/memory/entries";
import { resolveMemoryDir, storePaths } from "./lib/memory/paths";
import { parseScratchpad } from "./lib/memory/scratchpad";
import { MemoryStore } from "./lib/memory/store";
import { currentMemoryBlock } from "./memory-injection";

const envOverridesInEffect = (env: NodeJS.ProcessEnv): string[] => {
  const active: string[] = [];
  for (const [key, name] of Object.entries(SETTINGS_ENV_OVERRIDES)) {
    const value = env[name];
    if (value === undefined || value.trim() === "") {
      continue;
    }
    active.push(`${name}=${value} (${key})`);
  }
  return active;
};

const formatConfig = (
  settings: MmCompactSettings,
  configPath: string,
  storeRoot: string,
  warnings: string[],
): string => {
  const sections = settings.contextSections;
  const lines = [
    "mm-memory — configuration",
    `  config file:   ${configPath}`,
    `  store:         ${storeRoot}`,
    `  inject:        ${settings.inject}`,
    `  context:       ${settings.contextMaxChars} chars total` +
      ` (scratchpad ${sections.scratchpad.maxChars}, today ${sections.today.maxChars},` +
      ` long-term ${sections.longTerm.maxChars}, yesterday ${sections.yesterday.maxChars})`,
    `  search:        ${settings.search.mode} (limit ${settings.search.limit}, page ${settings.search.pageSize}, snippet ${settings.search.snippet})`,
    `  aliases:       ${settings.aliases.enabled ? "enabled" : "disabled"} (${settings.aliases.file ?? "auto"})`,
    `  handoff:       ${settings.handoff.enabled ? "enabled" : "disabled"} (${settings.handoff.logLines} log lines)`,
    `  exit summary:  ${settings.exitSummary.enabled ? "enabled" : "disabled"} (${settings.exitSummary.timeoutMs} ms, transitions ${settings.exitSummary.onTransitions ? "on" : "off"})`,
    `  scratchpad:    ${settings.scratchpad.enabled ? "enabled" : "disabled"}`,
    `  purge:         confirm ${settings.purge.confirmRequired ? "required" : "not required"}`,
    `  qmd backend:   ${settings.qmd.backend}${settings.qmd.collection ? ` (${settings.qmd.collection})` : ""}`,
  ];

  const overrides = envOverridesInEffect(process.env);
  if (overrides.length > 0) {
    lines.push(`  env overrides: ${overrides.join(", ")}`);
  }
  if (warnings.length > 0) {
    lines.push("  config warnings:");
    for (const warning of warnings) {
      lines.push(`    - ${warning}`);
    }
  }
  return lines.join("\n");
};

const formatStore = async (store: MemoryStore): Promise<string> => {
  const entries = await store.listEntries();
  const daily = await store.listDaily();
  const superseded = await store.listSuperseded();
  const scratchpad = parseScratchpad(await store.readScratchpad());
  const open = scratchpad.filter((item) => !item.done);
  const done = scratchpad.filter((item) => item.done);

  return [
    "mm-memory — store",
    `  entries:       ${entries.length}`,
    `  superseded:    ${superseded.length}${superseded.length > 0 ? " (kept on disk, out of the prompt and the search)" : ""}`,
    `  daily logs:    ${daily.dates.length}${daily.dates.length > 0 ? ` (${daily.dates.slice(0, 3).join(", ")}${daily.dates.length > 3 ? ", …" : ""})` : ""}`,
    `  scratchpad:    ${open.length} open, ${done.length} done`,
    `  today:         ${todayStr()}`,
  ].join("\n");
};

/** Register the `/mm-memory` command. */
export const registerMmMemoryCommand = (pi: ExtensionAPI) => {
  pi.registerCommand("mm-memory", {
    description:
      "Show the durable memory configuration, the store status, and the injected block size.",
    handler: async (_args: string, ctx) => {
      const { settings, warnings, path } = loadSettingsReport();
      const storeRoot = resolveMemoryDir({ settings });
      const store = new MemoryStore(storePaths(storeRoot));

      const config = formatConfig(settings, path, storeRoot, warnings);
      const status = await formatStore(store);
      const block = currentMemoryBlock();
      const injected =
        settings.inject === "off"
          ? "  injected:      (injection is off)"
          : block
            ? `  injected:      ${block.length} chars`
            : "  injected:      (nothing injected)";

      ctx.ui.notify(`${config}\n\n${status}\n${injected}`, "info");
    },
  });
};
