export { compileBrief } from "./brief.js";
export {
  buildSectionData,
  compileFull,
  formatSections,
  type SectionData,
} from "./format.js";
export { merge } from "./merge.js";
export { filterNoise } from "./noise.js";
export { normalize } from "./normalize.js";
export { countTokens } from "./stats.js";
export type { NormalizedBlock } from "./types.js";

import type { SummaryResponse } from "../summary-contract.js";
import { compileFull } from "./format.js";
import { merge } from "./merge.js";
import { filterNoise } from "./noise.js";
import { normalize } from "./normalize.js";
import { countTokens } from "./stats.js";
import type { NormalizedBlock } from "./types.js";

export interface PipelineInput {
  messages: unknown[];
  previousSummary?: string;
}

export function runPipeline(input: PipelineInput): SummaryResponse {
  const blocks = filterNoise(normalize(input.messages));
  const fresh = compileFull(blocks);

  const summary = input.previousSummary?.trim()
    ? merge(input.previousSummary, fresh)
    : fresh;
  return {
    summary,
    stats: computeStats(blocks, input.messages.length),
  };
}

function computeStats(blocks: NormalizedBlock[], messagesIn: number) {
  let toolCalls = 0;
  let toolResults = 0;
  let tokenCount = 0;

  for (const b of blocks) {
    if (b.kind === "toolCall") {
      toolCalls++;
    }
    if (b.kind === "toolResult") {
      toolResults++;
    }
    tokenCount += countTokens(blockText(b));
  }
  return {
    messagesIn,
    blocksOut: blocks.length,
    toolCalls,
    toolResults,
    tokenCount,
  };
}

function blockText(b: NormalizedBlock): string {
  switch (b.kind) {
    case "user":
    case "assistant":
    case "toolResult":
      return b.text;
    case "toolCall":
      return `${b.name} ${JSON.stringify(b.args)}`;
    case "bash":
      return `${b.command} ${b.output}`;
  }
}
