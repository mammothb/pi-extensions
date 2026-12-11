export interface Message {
  role: string;
  content: ContentBlock[];
  toolCallId?: string;
  toolName?: string;
  isError: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "toolCall"; id: string; name: string; input: unknown }
  | {
      type: "toolResult";
      toolUseId: string;
      name: string;
      content: string;
      isError: boolean;
    }
  | { type: "thinking"; thinking: string; redacted: boolean };

export type NormalizedBlock =
  | { kind: "user"; text: string; sourceIndex: number }
  | { kind: "assistant"; text: string; sourceIndex: number }
  | { kind: "toolCall"; name: string; args: unknown; sourceIndex: number }
  | { kind: "toolResult"; name: string; text: string; sourceIndex: number }
  | {
      kind: "bash";
      command: string;
      output: string;
      exitCode?: number;
      sourceIndex: number;
    };
