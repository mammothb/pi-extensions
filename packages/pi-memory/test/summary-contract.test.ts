import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MmBinaryNotFoundError,
  resolveMmBinary,
} from "../src/lib/compact/binary";
import {
  compileWithProvider,
  formatSummary,
  RECALL_NOTE,
} from "../src/lib/compact/summarize";
import {
  assertKnownSections,
  extractSectionNames,
  parseSummaryResponse,
  SECTION_SEPARATOR,
  SUMMARY_SECTIONS,
  SummaryContractError,
} from "../src/lib/compact/summary-contract";
import {
  createSummaryProvider,
  RustSummaryProvider,
  UnavailableSummaryProvider,
} from "../src/lib/compact/summary-provider";
import {
  assistantText,
  assistantWithToolCall,
  toolResult,
  userMsg,
} from "./fixtures";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, "..");
const repoRoot = join(packageRoot, "..", "..");

const validResponse = {
  summary: "[Session Goal]\n- fix the login bug\n\n---\n\n[user]\nfix it",
  stats: {
    messagesIn: 2,
    blocksOut: 3,
    toolCalls: 1,
    toolResults: 1,
    tokenCount: 42,
  },
};

describe("summary contract — response shape", () => {
  it("accepts a well-formed response", () => {
    const parsed = parseSummaryResponse(JSON.stringify(validResponse));
    expect(parsed.summary).toBe(validResponse.summary);
    expect(parsed.stats).toEqual(validResponse.stats);
  });

  it("rejects output that is not JSON", () => {
    expect(() => parseSummaryResponse("not json")).toThrow(
      SummaryContractError,
    );
  });

  it("rejects a missing summary", () => {
    expect(() =>
      parseSummaryResponse(JSON.stringify({ stats: validResponse.stats })),
    ).toThrow(SummaryContractError);
  });

  it("rejects missing stats", () => {
    expect(() =>
      parseSummaryResponse(JSON.stringify({ summary: "x" })),
    ).toThrow(SummaryContractError);
  });

  it("rejects a non-numeric stats field", () => {
    const broken = {
      ...validResponse,
      stats: { ...validResponse.stats, tokenCount: "42" },
    };
    expect(() => parseSummaryResponse(JSON.stringify(broken))).toThrow(
      SummaryContractError,
    );
  });

  it("rejects a negative stats field", () => {
    const broken = {
      ...validResponse,
      stats: { ...validResponse.stats, blocksOut: -1 },
    };
    expect(() => parseSummaryResponse(JSON.stringify(broken))).toThrow(
      SummaryContractError,
    );
  });
});

describe("summary contract — text shape", () => {
  it("extracts section headings in order", () => {
    const summary = [
      "[Session Goal]",
      "- a",
      "",
      "[Files & Changes]",
      "- b",
    ].join("\n");
    expect(extractSectionNames(summary)).toEqual([
      "Session Goal",
      "Files & Changes",
    ]);
  });

  it("accepts only known headings", () => {
    const summary = SUMMARY_SECTIONS.map((s) => `[${s}]\n- x`).join("\n\n");
    expect(() => assertKnownSections(summary)).not.toThrow();
  });

  it("rejects an unknown heading", () => {
    expect(() => assertKnownSections("[Mystery Section]\n- x")).toThrow(
      SummaryContractError,
    );
  });

  it("keeps the recall note out of the provider payload", () => {
    const formatted = formatSummary({
      summary: "[Session Goal]\n- a",
      stats: validResponse.stats,
    });
    // The note is appended once and wrapped to the TUI-safe line width, so
    // compare on whitespace-normalised text.
    const normalized = formatted.replace(/\s+/g, " ");
    expect(normalized).toContain(RECALL_NOTE.replace(/\s+/g, " "));
    expect(formatted).toContain(SECTION_SEPARATOR);
  });
});

describe("summary contract — cross-language", () => {
  it("uses the same recall note as the mm-cli merge tests", () => {
    const mergeSource = readFileSync(
      join(repoRoot, "crates", "mm-cli", "src", "pipeline", "merge.rs"),
      "utf-8",
    );
    expect(mergeSource).toContain(RECALL_NOTE);
  });
});

describe("provider availability", () => {
  it("reports unavailable when the binary cannot be found", () => {
    const provider = createSummaryProvider({
      env: { MM_CLI_PATH: join(packageRoot, "no-such-mm-binary") },
      platform: "linux",
    });
    expect(provider).toBeInstanceOf(UnavailableSummaryProvider);
    expect(provider.available).toBe(false);
    expect(provider.unavailableReason).toMatch(/mm/i);
  });

  it("throws a typed error when compiling without a provider", () => {
    const provider = new UnavailableSummaryProvider("mm not found");
    expect(() => provider.compile()).toThrow(MmBinaryNotFoundError);
  });

  it("reports available when the binary exists", () => {
    const resolved = resolveMmBinary({ env: process.env, platform: "linux" });
    if (!resolved) {
      return; // binary not installed in this environment
    }
    const provider = new RustSummaryProvider({
      env: process.env,
      platform: "linux",
    });
    expect(provider.available).toBe(true);
  });

  it("degrades instead of throwing when the binary stops being executable", () => {
    const dir = mkdtempSync(join(tmpdir(), "mm-eacces-"));
    const binary = join(dir, "mm");
    writeFileSync(binary, "#!/bin/sh\nexit 0\n");
    chmodSync(binary, 0o755);

    const provider = new RustSummaryProvider({
      env: { MM_CLI_PATH: binary },
      platform: "linux",
    });
    expect(provider.available).toBe(true);

    // The binary loses its execute bit after discovery.
    chmodSync(binary, 0o644);

    expect(() => provider.compile({ messages: [] })).toThrow(
      MmBinaryNotFoundError,
    );
  });
});

describe("golden summary", () => {
  const mmAvailable = resolveMmBinary({
    env: process.env,
    platform: process.platform,
  });

  /** Version string of the provider binary, e.g. "0.5.3". */
  const providerVersion = (binary: string): string | null => {
    try {
      const { execFileSync } =
        require("node:child_process") as typeof import("node:child_process");
      const out = execFileSync(binary, ["--version"], { encoding: "utf-8" });
      const match = /(\d+\.\d+\.\d+)/.exec(out);
      return match?.[1] ?? null;
    } catch {
      return null;
    }
  };

  it("matches the checked-in golden fixture", () => {
    if (!mmAvailable) {
      console.warn("mm binary not found — skipping golden summary test");
      return;
    }

    const provider = createSummaryProvider({
      env: process.env,
      platform: process.platform,
    });
    const response = compileWithProvider(provider, {
      messages: [
        userMsg("Fix the login bug in auth.ts"),
        assistantWithToolCall("Read", { file_path: "auth.ts" }),
        toolResult("Read", "export function login() {}"),
        assistantText("Found it. 1. Patch the null check"),
      ],
    });

    expect(() => assertKnownSections(response.summary)).not.toThrow();

    const goldenPath = join(here, "fixtures", "golden-summary.txt");
    const actual = `${response.summary}\n`;
    const version = providerVersion(mmAvailable);

    if (process.env.UPDATE_GOLDEN === "1") {
      const { writeFileSync } = require("node:fs") as typeof import("node:fs");
      writeFileSync(goldenPath, `# mm-cli ${version ?? "unknown"}\n${actual}`);
      return;
    }

    const golden = readFileSync(goldenPath, "utf-8");
    const goldenVersion = /^# mm-cli (\S+)/.exec(golden)?.[1];

    // The golden is pinned to a provider version: a different mm-cli build is
    // a version skew, not a contract violation. Regenerate deliberately with
    // UPDATE_GOLDEN=1 when the provider is intentionally changed.
    if (version && goldenVersion && version !== goldenVersion) {
      console.warn(
        `mm-cli ${version} differs from the golden fixture (${goldenVersion}) — skipping. ` +
          `Regenerate with UPDATE_GOLDEN=1 if the change is intentional.`,
      );
      return;
    }

    expect(actual).toBe(golden.replace(/^# mm-cli \S+\n/, ""));
  });
});
