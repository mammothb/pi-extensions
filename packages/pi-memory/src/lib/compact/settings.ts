import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_CONTEXT_BUDGETS, type SectionBudget } from "../memory/context";

export const SETTINGS_PATH_DEFAULT = join(
  homedir(),
  ".pi",
  "agent",
  "pi-memory.json",
);
const settingsPath = (): string =>
  process.env.PI_MEMORY_CONFIG_PATH ?? SETTINGS_PATH_DEFAULT;
/** Backwards-compat export. Resolves at access time, not import time. */
export const SETTINGS_PATH = settingsPath();

/** How the memory block reaches the model. */
export type InjectMode = "off" | "snapshot" | "delta" | "refresh";

/** How the memory corpus is ranked. */
export type SearchMode = "keyword" | "hybrid";

const INJECT_MODES: readonly InjectMode[] = [
  "off",
  "snapshot",
  "delta",
  "refresh",
];
const SEARCH_MODES: readonly SearchMode[] = ["keyword", "hybrid"];

export interface ContextSectionsSettings {
  scratchpad: SectionBudget;
  today: SectionBudget;
  longTerm: SectionBudget;
  yesterday: SectionBudget;
}

export interface SearchSettings {
  mode: SearchMode;
  limit: number;
  pageSize: number;
  snippet: "sentence" | "entry";
  /** Per-signal weights. A new signal is one more key — no schema change. */
  signals: Record<string, number>;
}

export interface AliasesSettings {
  enabled: boolean;
  /** Path of the alias table. `null` → `<memoryDir>/aliases.json`. */
  file: string | null;
}

export interface HandoffSettings {
  enabled: boolean;
  /** Daily-log lines carried into the handoff block. */
  logLines: number;
}

export interface ExitSummarySettings {
  enabled: boolean;
  /** Self-imposed timeout — pi awaits shutdown handlers with none. */
  timeoutMs: number;
  /** Also summarize on `/reload`, `/new`, `/resume`, `/fork`. */
  onTransitions: boolean;
}

export interface ScratchpadSettings {
  enabled: boolean;
}

export interface PurgeSettings {
  /** Require `confirm: true` on the bulk purge. */
  confirmRequired: boolean;
}

export interface QmdSettings {
  backend: "off" | "qmd";
  /** Collection name when the qmd backend is enabled. */
  collection: string | null;
}

export interface MmCompactSettings {
  /**
   * When true, mm-compact handles ALL compactions:
   *   - /compact (no args)
   *   - /compact <text>
   *   - auto threshold / overflow
   *   - /mm-compact (always handled regardless)
   *
   * When false (default), mm-compact only handles /mm-compact; everything else
   * falls back to pi core's default LLM-based compaction.
   */
  overrideDefaultCompaction: boolean;
  /** Write debug snapshot to /tmp/mm-compact-debug.json on each compaction. */
  debug: boolean;
  /**
   * Root of the durable memory store (`entries/`, `daily/`, `SCRATCHPAD.md`).
   * `null` → `<agent dir>/memory`, which honours pi's `--agent-dir`. The env
   * var `PI_MEMORY_DIR` overrides this.
   */
  memoryDir: string | null;
  /** How the memory block reaches the model. */
  inject: InjectMode;
  /** Hard cap on the injected block. */
  contextMaxChars: number;
  /** Per-section budgets. */
  contextSections: ContextSectionsSettings;
  /** Retrieval configuration. */
  search: SearchSettings;
  /** Static synonym map applied to query terms. */
  aliases: AliasesSettings;
  /** Compaction handoff. */
  handoff: HandoffSettings;
  /** Shutdown summary. */
  exitSummary: ExitSummarySettings;
  /** The scratchpad checklist. */
  scratchpad: ScratchpadSettings;
  /** Bulk delete of superseded entries. */
  purge: PurgeSettings;
  /** Optional adapter for foreign corpora. */
  qmd: QmdSettings;
}

export const DEFAULT_SETTINGS: MmCompactSettings = {
  overrideDefaultCompaction: false,
  debug: false,
  memoryDir: null,
  inject: "delta",
  contextMaxChars: DEFAULT_CONTEXT_BUDGETS.total,
  contextSections: {
    scratchpad: { ...DEFAULT_CONTEXT_BUDGETS.scratchpad },
    today: { ...DEFAULT_CONTEXT_BUDGETS.today },
    longTerm: { ...DEFAULT_CONTEXT_BUDGETS.longTerm },
    yesterday: { ...DEFAULT_CONTEXT_BUDGETS.yesterday },
  },
  search: {
    mode: "hybrid",
    limit: 5,
    pageSize: 5,
    snippet: "sentence",
    signals: {
      bm25: 1.0,
      tags: 1.4,
      links: 1.4,
      recency: 1.1,
      kind: 1.2,
      hyde: 0.9,
    },
  },
  aliases: { enabled: true, file: null },
  handoff: { enabled: true, logLines: 15 },
  exitSummary: { enabled: true, timeoutMs: 10000, onTransitions: false },
  scratchpad: { enabled: true },
  purge: { confirmRequired: true },
  qmd: { backend: "off", collection: null },
};

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type Warnings = string[];

const asBool = (
  value: unknown,
  fallback: boolean,
  key: string,
  warnings: Warnings,
): boolean => {
  if (typeof value === "boolean") {
    return value;
  }
  if (value !== undefined) {
    warnings.push(`${key}: expected a boolean, using ${fallback}`);
  }
  return fallback;
};

const asInt = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  key: string,
  warnings: Warnings,
): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    const rounded = Math.round(value);
    if (rounded >= min && rounded <= max) {
      return rounded;
    }
    warnings.push(
      `${key}: ${value} is out of range (${min}..${max}), using ${fallback}`,
    );
    return fallback;
  }
  if (value !== undefined) {
    warnings.push(`${key}: expected a number, using ${fallback}`);
  }
  return fallback;
};

const asEnum = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  key: string,
  warnings: Warnings,
): T => {
  if (
    typeof value === "string" &&
    (allowed as readonly string[]).includes(value)
  ) {
    return value as T;
  }
  if (value !== undefined) {
    warnings.push(
      `${key}: expected one of ${allowed.join("|")}, using ${fallback}`,
    );
  }
  return fallback;
};

const asString = (
  value: unknown,
  fallback: string | null,
  key: string,
  warnings: Warnings,
): string | null => {
  if (value === null) {
    return null;
  }
  if (typeof value === "string") {
    return value;
  }
  if (value !== undefined) {
    warnings.push(`${key}: expected a string, using the default`);
  }
  return fallback;
};

const normalizeBudget = (
  value: unknown,
  fallback: SectionBudget,
  key: string,
  warnings: Warnings,
): SectionBudget => {
  if (!isPlainObject(value)) {
    return { ...fallback };
  }
  return {
    maxChars: asInt(
      value.maxChars,
      fallback.maxChars,
      0,
      200000,
      `${key}.maxChars`,
      warnings,
    ),
    maxLines: asInt(
      value.maxLines,
      fallback.maxLines,
      0,
      10000,
      `${key}.maxLines`,
      warnings,
    ),
    truncate: asEnum(
      value.truncate,
      ["start", "end", "middle"] as const,
      fallback.truncate,
      `${key}.truncate`,
      warnings,
    ),
  };
};

const normalizeSections = (
  value: unknown,
  warnings: Warnings,
): ContextSectionsSettings => {
  const defaults = DEFAULT_SETTINGS.contextSections;
  const raw = isPlainObject(value) ? value : {};
  return {
    scratchpad: normalizeBudget(
      raw.scratchpad,
      defaults.scratchpad,
      "contextSections.scratchpad",
      warnings,
    ),
    today: normalizeBudget(
      raw.today,
      defaults.today,
      "contextSections.today",
      warnings,
    ),
    longTerm: normalizeBudget(
      raw.longTerm,
      defaults.longTerm,
      "contextSections.longTerm",
      warnings,
    ),
    yesterday: normalizeBudget(
      raw.yesterday,
      defaults.yesterday,
      "contextSections.yesterday",
      warnings,
    ),
  };
};

const normalizeSignals = (
  value: unknown,
  fallback: Record<string, number>,
  warnings: Warnings,
): Record<string, number> => {
  if (!isPlainObject(value)) {
    return { ...fallback };
  }
  const out: Record<string, number> = { ...fallback };
  for (const [name, weight] of Object.entries(value)) {
    if (typeof weight === "number" && Number.isFinite(weight)) {
      out[name] = weight;
    } else {
      warnings.push(
        `search.signals.${name}: expected a number, using the default`,
      );
    }
  }
  return out;
};

const normalizeSettings = (
  raw: Record<string, unknown>,
  warnings: Warnings,
): MmCompactSettings => {
  const d = DEFAULT_SETTINGS;
  const search = isPlainObject(raw.search) ? raw.search : {};
  const aliases = isPlainObject(raw.aliases) ? raw.aliases : {};
  const handoff = isPlainObject(raw.handoff) ? raw.handoff : {};
  const exitSummary = isPlainObject(raw.exitSummary) ? raw.exitSummary : {};
  const scratchpad = isPlainObject(raw.scratchpad) ? raw.scratchpad : {};
  const purge = isPlainObject(raw.purge) ? raw.purge : {};
  const qmd = isPlainObject(raw.qmd) ? raw.qmd : {};

  return {
    overrideDefaultCompaction: asBool(
      raw.overrideDefaultCompaction,
      d.overrideDefaultCompaction,
      "overrideDefaultCompaction",
      warnings,
    ),
    debug: asBool(raw.debug, d.debug, "debug", warnings),
    memoryDir: asString(raw.memoryDir, d.memoryDir, "memoryDir", warnings),
    inject: asEnum(raw.inject, INJECT_MODES, d.inject, "inject", warnings),
    contextMaxChars: asInt(
      raw.contextMaxChars,
      d.contextMaxChars,
      500,
      200000,
      "contextMaxChars",
      warnings,
    ),
    contextSections: normalizeSections(raw.contextSections, warnings),
    search: {
      mode: asEnum(
        search.mode,
        SEARCH_MODES,
        d.search.mode,
        "search.mode",
        warnings,
      ),
      limit: asInt(
        search.limit,
        d.search.limit,
        1,
        25,
        "search.limit",
        warnings,
      ),
      pageSize: asInt(
        search.pageSize,
        d.search.pageSize,
        1,
        25,
        "search.pageSize",
        warnings,
      ),
      snippet: asEnum(
        search.snippet,
        ["sentence", "entry"] as const,
        d.search.snippet,
        "search.snippet",
        warnings,
      ),
      signals: normalizeSignals(search.signals, d.search.signals, warnings),
    },
    aliases: {
      enabled: asBool(
        aliases.enabled,
        d.aliases.enabled,
        "aliases.enabled",
        warnings,
      ),
      file: asString(aliases.file, d.aliases.file, "aliases.file", warnings),
    },
    handoff: {
      enabled: asBool(
        handoff.enabled,
        d.handoff.enabled,
        "handoff.enabled",
        warnings,
      ),
      logLines: asInt(
        handoff.logLines,
        d.handoff.logLines,
        0,
        500,
        "handoff.logLines",
        warnings,
      ),
    },
    exitSummary: {
      enabled: asBool(
        exitSummary.enabled,
        d.exitSummary.enabled,
        "exitSummary.enabled",
        warnings,
      ),
      timeoutMs: asInt(
        exitSummary.timeoutMs,
        d.exitSummary.timeoutMs,
        1000,
        120000,
        "exitSummary.timeoutMs",
        warnings,
      ),
      onTransitions: asBool(
        exitSummary.onTransitions,
        d.exitSummary.onTransitions,
        "exitSummary.onTransitions",
        warnings,
      ),
    },
    scratchpad: {
      enabled: asBool(
        scratchpad.enabled,
        d.scratchpad.enabled,
        "scratchpad.enabled",
        warnings,
      ),
    },
    purge: {
      confirmRequired: asBool(
        purge.confirmRequired,
        d.purge.confirmRequired,
        "purge.confirmRequired",
        warnings,
      ),
    },
    qmd: {
      backend: asEnum(
        qmd.backend,
        ["off", "qmd"] as const,
        d.qmd.backend,
        "qmd.backend",
        warnings,
      ),
      collection: asString(
        qmd.collection,
        d.qmd.collection,
        "qmd.collection",
        warnings,
      ),
    },
  };
};

const parseBoolFlag = (value: string): boolean | undefined => {
  const normalized = value.trim().toLowerCase();
  if (["0", "off", "false", "no"].includes(normalized)) {
    return false;
  }
  if (["1", "on", "true", "yes"].includes(normalized)) {
    return true;
  }
  return undefined;
};

/** Env vars that override a single setting for a one-off run. */
export const SETTINGS_ENV_OVERRIDES = {
  inject: "PI_MEMORY_INJECT",
  searchMode: "PI_MEMORY_SEARCH_MODE",
  debug: "PI_MEMORY_DEBUG",
  memoryDir: "PI_MEMORY_DIR",
} as const;

const applyEnvOverrides = (
  settings: MmCompactSettings,
  env: NodeJS.ProcessEnv,
): MmCompactSettings => {
  const next: MmCompactSettings = {
    ...settings,
    search: { ...settings.search },
  };

  const inject = env[SETTINGS_ENV_OVERRIDES.inject]?.trim();
  if (inject && (INJECT_MODES as readonly string[]).includes(inject)) {
    next.inject = inject as InjectMode;
  }

  const searchMode = env[SETTINGS_ENV_OVERRIDES.searchMode]?.trim();
  if (searchMode && (SEARCH_MODES as readonly string[]).includes(searchMode)) {
    next.search.mode = searchMode as SearchMode;
  }

  const debug = env[SETTINGS_ENV_OVERRIDES.debug];
  if (debug !== undefined) {
    const parsed = parseBoolFlag(debug);
    if (parsed !== undefined) {
      next.debug = parsed;
    }
  }

  return next;
};

/** The effective settings, with env overrides applied. */
export function loadSettings(): MmCompactSettings {
  const parsed = readJson(settingsPath());
  const settings = parsed
    ? normalizeSettings(parsed, [])
    : structuredClone(DEFAULT_SETTINGS);
  return applyEnvOverrides(settings, process.env);
}

/** The effective settings plus the warnings the config file produced. */
export function loadSettingsReport(): {
  settings: MmCompactSettings;
  warnings: string[];
  path: string;
} {
  const path = settingsPath();
  const parsed = readJson(path);
  const warnings: Warnings = [];
  const settings = parsed
    ? normalizeSettings(parsed, warnings)
    : structuredClone(DEFAULT_SETTINGS);
  return {
    settings: applyEnvOverrides(settings, process.env),
    warnings,
    path,
  };
}

/** Deep-fill the defaults into the user's object, preserving their values. */
const fillDefaults = (defaults: unknown, user: unknown): unknown => {
  if (!isPlainObject(defaults) || !isPlainObject(user)) {
    return user ?? defaults;
  }
  const out: Record<string, unknown> = { ...user };
  for (const [key, value] of Object.entries(defaults)) {
    if (!(key in out)) {
      out[key] = value;
    } else if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = fillDefaults(value, out[key]);
    }
  }
  return out;
};

/**
 * Ensure ~/.pi/agent/pi-memory.json exists with default keys.
 * - File missing → create with the full default block.
 * - File exists but invalid JSON → no-op (don't clobber user file).
 * - File exists and valid → fill in missing default keys, preserve existing values.
 */
export function scaffoldSettings(): void {
  try {
    const path = settingsPath();
    const dir = dirname(path);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    if (!existsSync(path)) {
      writeFileSync(path, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`);
      return;
    }

    const parsed = readJson(path);
    if (!parsed) {
      return; // don't clobber
    }

    const next = fillDefaults(DEFAULT_SETTINGS, parsed);
    if (JSON.stringify(next) !== JSON.stringify(parsed)) {
      writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
    }
  } catch {
    // best-effort; never crash extension load
  }
}
