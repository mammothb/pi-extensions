import type { Message } from "@earendil-works/pi-ai";
import { runPipeline } from "./pipeline";
import type { SummaryResponse } from "./summary-contract";

/** Input accepted by every summary provider. */
export interface SummaryInput {
  messages: Message[];
  previousSummary?: string;
}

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

export class LocalSummaryProvider implements SummaryProvider {
  readonly name = "local-pipeline";
  readonly available = true;

  compile(input: SummaryInput): SummaryResponse {
    return runPipeline({
      messages: input.messages as unknown[],
      previousSummary: input.previousSummary,
    });
  }
}

export const createSummaryProvider = (): SummaryProvider => {
  return new LocalSummaryProvider();
};
