import { execFileSync } from "node:child_process";
import type { Message } from "@earendil-works/pi-ai";
import {
  MM_INSTALL_HINT,
  type MmBinaryLookup,
  MmBinaryNotFoundError,
  resolveMmBinary,
} from "./binary";
import {
  parseSummaryResponse,
  type SummaryRequest,
  type SummaryResponse,
} from "./summary-contract";

/** Input accepted by every summary provider. */
export interface SummaryInput {
  messages: Message[];
  previousSummary?: string;
}

/**
 * The seam between the extension and whatever produces compaction summaries.
 *
 * Today the only implementation is {@link RustSummaryProvider}, which shells
 * out to the `mm` binary. A future `LocalSummaryProvider` (a port of the
 * mm-cli pipeline) can be dropped in without touching any caller: the
 * contract in `summary-contract.ts` and the golden test guarantee the two
 * behave identically.
 */
export interface SummaryProvider {
  /** Stable identifier, used in diagnostics. */
  readonly name: string;
  /** False when the provider cannot run (e.g. the binary is not installed). */
  readonly available: boolean;
  /** Human-readable reason when `available` is false. */
  readonly unavailableReason?: string;
  /** Produce a summary for the given messages. */
  compile(input: SummaryInput): SummaryResponse;
}

/** Options for the provider. */
export interface SummaryProviderOptions extends Partial<MmBinaryLookup> {
  /**
   * How long the provider may block, in milliseconds. The shutdown path
   * passes a small budget so a quit is never held open for long.
   */
  timeoutMs?: number;
}

/** Provider backed by the `mm` binary (`mm pi` over stdin/stdout). */
export class RustSummaryProvider implements SummaryProvider {
  readonly name = "rust-mm-cli";
  readonly available: boolean;
  readonly unavailableReason?: string;

  private readonly binaryPath: string | null;
  private readonly timeoutMs: number;

  constructor(options?: SummaryProviderOptions) {
    this.timeoutMs = options?.timeoutMs ?? 60_000;
    this.binaryPath = resolveMmBinary({
      env: options?.env ?? process.env,
      platform: options?.platform ?? process.platform,
    });
    this.available = this.binaryPath !== null;
    if (!this.available) {
      this.unavailableReason = "mm not found on PATH";
    }
  }

  compile(input: SummaryInput): SummaryResponse {
    if (!this.binaryPath) {
      throw new MmBinaryNotFoundError(
        `mm not found — mm-compact cannot run. ${MM_INSTALL_HINT}`,
      );
    }

    const request: SummaryRequest = {
      messages: input.messages as unknown[],
      previousSummary: input.previousSummary,
    };

    let stdout: string;
    try {
      stdout = execFileSync(this.binaryPath, ["pi"], {
        input: JSON.stringify(request),
        encoding: "utf-8",
        maxBuffer: 50 * 1024 * 1024, // 50 MB — large sessions
        timeout: this.timeoutMs,
      });
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "EACCES") {
        // The binary vanished or is not executable — degrade like a missing
        // binary instead of failing the compaction.
        throw new MmBinaryNotFoundError(
          `mm at ${this.binaryPath} is not runnable (${code}). ${MM_INSTALL_HINT}`,
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`mm pi subprocess failed: ${message}`);
    }

    return parseSummaryResponse(stdout);
  }
}

/** Provider used when no implementation can run. Fails with a clear reason. */
export class UnavailableSummaryProvider implements SummaryProvider {
  readonly name = "unavailable";
  readonly available = false;

  constructor(readonly unavailableReason: string) {}

  compile(): SummaryResponse {
    throw new MmBinaryNotFoundError(this.unavailableReason);
  }
}

/**
 * Build the provider for the current environment. Callers must check
 * `available` before using it, or catch {@link MmBinaryNotFoundError}.
 */
export const createSummaryProvider = (
  options?: SummaryProviderOptions,
): SummaryProvider => {
  const provider = new RustSummaryProvider(options);
  if (!provider.available) {
    return new UnavailableSummaryProvider(
      `${provider.unavailableReason ?? "mm not found"}. ${MM_INSTALL_HINT}`,
    );
  }
  return provider;
};
