import type { NormalizedBlock } from "./types.js";

const XML_WRAPPER_RE =
  /<(?:system-reminder|ide_opened_file|command-message|context-window-usage)[^>]*>[\s\S]*?<\/(?:system-reminder|ide_opened_file|command-message|context-window-usage)>/g;

const NOISE_TOOLS = new Set([
  "TodoWrite",
  "TodoRead",
  "ToolSearch",
  "WebSearch",
  "AskUserQuestion",
  "ExitSpecMode",
  "GenerateDroid",
]);

const NOISE_STRINGS = [
  "Continue from where you left off.",
  "No response requested.",
  "IMPORTANT: TodoWrite was not called yet.",
];

function stripXml(text: string): string {
  return text.replace(XML_WRAPPER_RE, "");
}

function isNoiseString(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "" || NOISE_STRINGS.some((s) => trimmed.includes(s));
}

function isNoiseUserBlock(text: string): boolean {
  return isNoiseString(text) || stripXml(text).trim() === "";
}

function filterOne(block: NormalizedBlock): NormalizedBlock | null {
  switch (block.kind) {
    case "user": {
      if (isNoiseUserBlock(block.text)) {
        return null;
      }
      const cleaned = stripXml(block.text).trim();
      if (!cleaned) {
        return null;
      }
      return { ...block, text: cleaned };
    }
    case "assistant": {
      const cleaned = stripXml(block.text);
      if (isNoiseString(cleaned)) {
        return null;
      }
      return { ...block, text: cleaned };
    }
    case "toolCall":
    case "toolResult":
      return NOISE_TOOLS.has(block.name) ? null : block;
    case "bash":
      return block;
  }
}

export function filterNoise(blocks: NormalizedBlock[]): NormalizedBlock[] {
  const result: NormalizedBlock[] = [];
  for (const block of blocks) {
    const filtered = filterOne(block);
    if (filtered) {
      result.push(filtered);
    }
  }
  return result;
}
