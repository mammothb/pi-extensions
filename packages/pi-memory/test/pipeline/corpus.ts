/**
 * Corpus generator for the compact pipeline.
 *
 * Produces `test/pipeline/golden-cases.json`: a deterministic set of
 * `PiRequest` payloads that covers every behavioural branch of the pipeline.
 *
 * The same corpus is the input for the differential harness
 * (`scripts/diff-vs-rust.ts`) and for the golden generator
 * (`scripts/gen-pipeline-goldens.ts`).
 *
 *   npx jiti packages/pi-memory/scripts/gen-pipeline-corpus.ts
 */
export interface GoldenCase {
  name: string;
  request: {
    messages: unknown[];
    previousSummary?: string;
  };
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — the corpus must be reproducible.
// ---------------------------------------------------------------------------

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

const USER_TEXTS = [
  "fix the login bug",
  "add dark mode support to the settings page",
  "I prefer tabs over spaces",
  "always use gitmoji for commits",
  "never push to main branch",
  "style: functional",
  "please use TypeScript for new files",
  "don't want linting in this project",
  "what time is it?",
  "should we use tabs?",
  "ok",
  "yes",
  "thanks",
  "sure",
  "",
  "   \n  ",
  "For each issue:\n  Read the issue in full",
  "Do NOT implement tests yet",
  "Output:\n  - item 1",
  "Analyze and propose a plan",
  "If Task/context is provided, use it",
  '<skill name="foo">\ncontent line 1\ncontent line 2\n</skill>\nregular goal here',
  '<skill name="foo">content</skill>',
  '<skill name="a">x</skill> middle <skill name="b">y</skill>',
  "actually, implement dark mode instead",
  "pivot to a new approach with JWT",
  "implement password reset too",
  "add tests",
  "Read the issue in full with comments and linked PRs",
  "├── src/main.rs",
  "```rust\nfunction x() {}\n```",
  "const x = 42;",
  "/src/main.rs",
  "http://example.com",
  "file:///home/user/config.toml",
  "function foo() { return 42; }",
  "修".repeat(200),
  "修".repeat(120),
  "⎯".repeat(67),
  "🎉 celebrate the release",
  "don't stop believing now",
  "café au lait please",
  "let's refactor the whole pipeline today",
  "stop the old plan and switch to a new one",
  "now I want to rewrite the parser entirely",
  "change of plan: use a different queue",
  "new task: migrate the database",
  "forget that, we ship on friday",
  "<system-reminder>compaction soon</system-reminder>",
  "before <system-reminder>noise</system-reminder> after",
  "Continue from where you left off.",
  "No response requested.",
  "IMPORTANT: TodoWrite was not called yet.",
  "continue from where you left off.",
  "Hmm, let me check the logs before answering.",
  "word ".repeat(300),
  `word ${"word ".repeat(300)}`.trim(),
];

const ASSISTANT_TEXTS = [
  "Let me look at the auth module.",
  "Okay, I found the root cause.",
  "Actually, the issue is in middleware.",
  "Hmm, I need to check the logs.",
  "waiting for the build to finish",
  "the fix is to validate the token before the query",
  "修".repeat(150),
  "🎉 done",
  "```ts\nconst x = 1;\n```",
  "",
  "   ",
  "word ".repeat(300),
];

const TOOL_CALLS: { name: string; args: unknown }[] = [
  { name: "Read", args: { file_path: "auth.ts" } },
  { name: "read", args: { file_path: "src/main.rs" } },
  { name: "Edit", args: { file_path: "src/lib.rs" } },
  { name: "edit", args: { file_path: "lib.rs" } },
  { name: "Write", args: { file_path: "new.rs" } },
  { name: "write", args: { path: "new.rs" } },
  { name: "Glob", args: { pattern: "**/*.ts" } },
  { name: "Grep", args: { pattern: "TODO" } },
  { name: "Bash", args: { command: "cargo build" } },
  { name: "bash", args: { command: "cd /project && cargo build" } },
  { name: "Bash", args: { description: "build project" } },
  { name: "Bash", args: { command: "npm test | head -20" } },
  { name: "Search", args: { query: "auth" } },
  { name: "Search", args: { query: `${"q".repeat(56)}界zz` } },
  { name: "SomeTool", args: { path: "x.ts" } },
  { name: "SomeTool", args: { x: 1 } },
  { name: "MultiEdit", args: { file_path: "src/main.rs" } },
  { name: "view", args: { file_path: "README.md" } },
  { name: "read_file", args: { file_path: "a.rs" } },
  { name: "TodoWrite", args: { todos: [] } },
  { name: "ToolSearch", args: { query: "x" } },
  { name: "WebSearch", args: { query: "x" } },
  { name: "", args: {} },
];

const BASH_COMMANDS = [
  "ls -la",
  "cd /project && cargo build",
  "npm test | head -20",
  "find . | sort | head",
  'git commit -m "fix bug"',
  "git commit -m 'add feature'",
  'git commit --amend -m "update stuff"',
  "git status",
  `${"a".repeat(116)}界bbbb`,
  "echo hello",
  "",
];

const BASH_OUTPUTS = [
  "",
  "total 0",
  "[main a1b2c3d] fix bug\n1 file changed",
  "d1e2f3a..a1b2c3d  main -> main",
  "commit a1b2c3d",
  "FAIL: login test\nExpected true, got false",
];

const TOOL_RESULTS = [
  { toolName: "Read", content: "export function login() { ... }" },
  { toolName: "Bash", content: "All tests passed" },
  { toolName: "Bash", content: "[main a1b2c3d] fix bug", isError: true },
  { toolName: "Grep", content: "src/main.rs:10: TODO fix" },
  { toolName: undefined, content: "output here" },
];

const PREVIOUS_SUMMARIES = [
  "[Session Goal]\n- fix login bug\n\n---\n\n[user]\nold work (#0)",
  "[Session Goal]\n- - weird bullet\n- real goal\n\n---\n\n[user]\nold",
  "[Session Goal]\r\n- old goal\r\n\r\n---\r\n\r\n[user]\r\nold",
  "[Files & Changes]\n- Modified: a.ts, b.ts\n- Read: c.ts\n\n---\n\n[user]\nold",
  "[User Preferences]\n- prefer tabs\n\n---\n\n[user]\nold",
  "[Commits]\n- abc123: fix login\n\n---\n\n[user]\nold",
  '[Session Goal]\n- <skill name="foo">body</skill>\n- real goal',
  "[Session Goal]\n- old goal\n\n---\n\n[user]\nold\n\n---\n\nUse `mm_recall` to search for prior work, decisions, and context from before this summary. Do not redo work already completed.",
  "",
];

const ADVERSARIAL: unknown[] = [
  { role: "bashExecution", content: "ls -la" },
  { role: "bashExecution", command: "", output: "", exitCode: 0 },
  { role: "bashExecution", command: "ls", exitCode: 1.5 },
  { role: "bashExecution", command: "ls", exitCode: "1" },
  {
    role: "toolResult",
    content: [
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ],
  },
  { role: "toolResult", content: "", toolName: "Read" },
  { role: "toolResult", content: "out", toolName: "", isError: "yes" },
  {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "t1",
        name: "Read",
        input: { file_path: "a.ts" },
      },
    ],
  },
  {
    role: "assistant",
    content: [{ type: "toolCall", id: "t1", name: "Read" }],
  },
  { role: "assistant", content: [{ type: "thinking", thinking: "" }] },
  {
    role: "assistant",
    content: [{ type: "thinking", thinking: "x", redacted: true }],
  },
  { role: "assistant", content: [{ type: "image", mimeType: "" }] },
  { role: "user", content: [{ type: "image", mimeType: "image/webp" }] },
  { role: "user", content: 42 },
  { role: "user", content: { text: "x" } },
  { role: "user", content: [{ type: "text" }] },
  { role: "user", content: [{ type: "text", text: "  " }] },
  { role: 42, content: "x" },
  { role: "user", content: "x", extra: true },
  "not an object",
  null,
  42,
  [],
  { role: "user", content: "line1\r\nline2\u001b[32mgreen\u001b[0m" },
  {
    role: "assistant",
    content: "text <system-reminder>x</system-reminder> tail",
  },
  {
    role: "user",
    content:
      "<system-reminder>a</system-reminder><ide_opened_file>b</ide_opened_file><command-message>c</command-message><context-window-usage>d</context-window-usage>",
  },
  { role: "user", content: "<unknown-tag>keep me</unknown-tag>" },
];

// ---------------------------------------------------------------------------
// Systematic (hand-written) cases — one per behavioural branch.
// ---------------------------------------------------------------------------

const SYSTEMATIC: GoldenCase[] = [
  {
    name: "empty-messages",
    request: { messages: [] },
  },
  {
    name: "user-only",
    request: { messages: [{ role: "user", content: "hello world" }] },
  },
  {
    name: "tool-call-spacing",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Read",
              arguments: { file_path: "auth.ts" },
            },
          ],
        },
      ],
    },
  },
  {
    name: "bash-cd-prefix",
    request: {
      messages: [
        {
          role: "bashExecution",
          command: "cd /project && cargo build",
          output: "",
          exitCode: 0,
        },
      ],
    },
  },
  {
    name: "goal-skill-multiline",
    request: {
      messages: [
        {
          role: "user",
          content:
            '<skill name="foo">\ncontent line 1\ncontent line 2\n</skill>\nregular goal here',
        },
      ],
    },
  },
  {
    name: "pref-201-char",
    request: {
      messages: [{ role: "user", content: `always use ${"x".repeat(190)}` }],
    },
  },
  {
    name: "pref-7-char-second-block",
    request: {
      messages: [
        { role: "user", content: "fix the login bug" },
        { role: "user", content: "style:x" },
      ],
    },
  },
  {
    name: "merge-dash-bullet",
    request: {
      messages: [{ role: "user", content: "fresh goal line" }],
      previousSummary: "[Session Goal]\n- - weird bullet\n- real goal",
    },
  },
  {
    name: "image-block",
    request: {
      messages: [{ role: "user", content: [{ type: "image" }] }],
    },
  },
  {
    name: "image-block-with-mime",
    request: {
      messages: [
        {
          role: "user",
          content: [{ type: "image", mimeType: "image/jpeg" }],
        },
      ],
    },
  },
  {
    name: "toolcall-no-id",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              name: "Read",
              arguments: { file_path: "a.ts" },
            },
          ],
        },
      ],
    },
  },
  {
    name: "toolcall-empty-name",
    request: {
      messages: [
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "", arguments: {} }],
        },
      ],
    },
  },
  {
    name: "user-empty-content",
    request: {
      messages: [
        { role: "user", content: "" },
        { role: "user", content: "real question" },
      ],
    },
  },
  {
    name: "bash-multibyte-cap",
    request: {
      messages: [
        {
          role: "bashExecution",
          command: `${"a".repeat(116)}界bbbb`,
          output: "",
          exitCode: 0,
        },
      ],
    },
  },
  {
    name: "query-multibyte",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Search",
              arguments: { query: `${"q".repeat(56)}界zz` },
            },
          ],
        },
      ],
    },
  },
  {
    name: "goal-multibyte-leading-slice",
    request: {
      messages: [
        { role: "user", content: "initial task" },
        {
          role: "user",
          content: `${"⎯".repeat(67)}\nactually let's fix the login bug instead`,
        },
      ],
    },
  },
  {
    name: "goal-cjk-200",
    request: { messages: [{ role: "user", content: "修".repeat(200) }] },
  },
  {
    name: "goal-cjk-66",
    request: { messages: [{ role: "user", content: "修".repeat(66) }] },
  },
  {
    name: "trunc-apostrophe-limit",
    request: {
      messages: [
        {
          role: "user",
          content: `don't ${Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ")}`,
        },
      ],
    },
  },
  {
    name: "trunc-accent-limit",
    request: {
      messages: [
        {
          role: "user",
          content: `café ${Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ")}`,
        },
      ],
    },
  },
  {
    name: "trunc-emoji-limit",
    request: {
      messages: [
        {
          role: "user",
          content: `🎉 ${Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ")}`,
        },
      ],
    },
  },
  {
    name: "merge-crlf",
    request: {
      messages: [{ role: "user", content: "fresh goal line" }],
      previousSummary:
        "[Session Goal]\r\n- old goal\r\n\r\n---\r\n\r\n[user]\r\nold",
    },
  },
  {
    name: "tool-dedup",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Write",
              arguments: { file_path: "a.rs" },
            },
            {
              type: "toolCall",
              id: "t2",
              name: "Write",
              arguments: { file_path: "a.rs" },
            },
          ],
        },
      ],
    },
  },
  {
    name: "tool-dedup-read",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Read",
              arguments: { file_path: "a.ts" },
            },
            {
              type: "toolCall",
              id: "t2",
              name: "Read",
              arguments: { file_path: "a.ts" },
            },
            {
              type: "toolCall",
              id: "t3",
              name: "Read",
              arguments: { file_path: "a.ts" },
            },
          ],
        },
      ],
    },
  },
  {
    name: "tool-cap-eight",
    request: {
      messages: [
        {
          role: "assistant",
          content: Array.from({ length: 12 }, (_, i) => ({
            type: "toolCall",
            id: `t${i}`,
            name: "bash",
            arguments: { command: `echo ${i}` },
          })),
        },
      ],
    },
  },
  {
    name: "commit-pi-format",
    request: {
      messages: [
        {
          role: "bashExecution",
          command: 'git commit -m "fix bug"',
          output: "[main a1b2c3d] fix bug\n1 file changed",
          exitCode: 0,
        },
      ],
    },
  },
  {
    name: "commit-claude-format",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Bash",
              arguments: { command: 'git commit -m "fix bug"' },
            },
          ],
        },
        {
          role: "toolResult",
          content: "[main a1b2c3d] fix bug\n1 file changed",
          toolCallId: "t1",
          toolName: "Bash",
          isError: false,
        },
      ],
    },
  },
  {
    name: "recall-note-passthrough",
    request: {
      messages: [{ role: "user", content: "fresh goal line" }],
      previousSummary:
        "[Session Goal]\n- old goal\n\n---\n\n[user]\nold\n\n---\n\nUse `mm_recall` to search for prior work, decisions, and context from before this summary. Do not redo work already completed.",
    },
  },
  {
    name: "system-role-ignored",
    request: {
      messages: [
        { role: "system", content: "you are a helpful assistant" },
        { role: "user", content: "fix the login bug" },
      ],
    },
  },
  {
    name: "unknown-role-ignored",
    request: {
      messages: [
        { role: "custom", content: "nope" },
        { role: "user", content: "fix the login bug" },
      ],
    },
  },
  {
    name: "thinking-dropped",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hmm", redacted: false },
            { type: "text", text: "here is the answer" },
          ],
        },
      ],
    },
  },
  {
    name: "unknown-block-type",
    request: {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "actual text" },
            { type: "unknown_x", data: {} },
          ],
        },
      ],
    },
  },
  {
    name: "null-content",
    request: {
      messages: [
        { role: "user", content: null },
        { role: "user", content: "real question" },
      ],
    },
  },
  {
    name: "missing-role",
    request: {
      messages: [
        { content: "no role field" },
        { role: "user", content: "real question" },
      ],
    },
  },
  {
    name: "empty-role",
    request: {
      messages: [
        { role: "", content: "bad role" },
        { role: "user", content: "real question" },
      ],
    },
  },
  {
    name: "previous-summary-empty-string",
    request: {
      messages: [{ role: "user", content: "hello" }],
      previousSummary: "",
    },
  },
  {
    name: "merge-files-and-changes",
    request: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "t1",
              name: "Edit",
              arguments: { file_path: "a.ts" },
            },
          ],
        },
      ],
      previousSummary: "[Files & Changes]\n- Modified: a.ts\n- Read: b.ts",
    },
  },
];

// ---------------------------------------------------------------------------
// Randomised cases — seeded, reproducible.
// ---------------------------------------------------------------------------

export function randomMessage(rng: () => number): unknown {
  const roll = rng();
  if (roll < 0.3) {
    return {
      role: "user",
      content: USER_TEXTS[Math.floor(rng() * USER_TEXTS.length)],
    };
  }
  if (roll < 0.45) {
    return {
      role: "assistant",
      content: ASSISTANT_TEXTS[Math.floor(rng() * ASSISTANT_TEXTS.length)],
    };
  }
  if (roll < 0.6) {
    const call = TOOL_CALLS[Math.floor(rng() * TOOL_CALLS.length)]!;
    return {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: `t${Math.floor(rng() * 1000)}`,
          name: call.name,
          arguments: call.args,
        },
      ],
    };
  }
  if (roll < 0.7) {
    return {
      role: "bashExecution",
      command: BASH_COMMANDS[Math.floor(rng() * BASH_COMMANDS.length)],
      output: BASH_OUTPUTS[Math.floor(rng() * BASH_OUTPUTS.length)],
      exitCode: rng() < 0.5 ? 0 : 1,
    };
  }
  if (roll < 0.8) {
    const result = TOOL_RESULTS[Math.floor(rng() * TOOL_RESULTS.length)]!;
    return {
      role: "toolResult",
      content: result.content,
      toolCallId: "t1",
      toolName: result.toolName,
      isError: "isError" in result ? result.isError : false,
    };
  }
  if (roll < 0.87) {
    return {
      role: "assistant",
      content: [
        { type: "text", text: "working on it" },
        {
          type: "toolCall",
          id: `t${Math.floor(rng() * 1000)}`,
          name: TOOL_CALLS[Math.floor(rng() * TOOL_CALLS.length)]!.name,
          arguments: TOOL_CALLS[Math.floor(rng() * TOOL_CALLS.length)]!.args,
        },
      ],
    };
  }
  // malformed shapes
  const malformed = Math.floor(rng() * 6);
  switch (malformed) {
    case 0:
      return { role: "user", content: "" };
    case 1:
      return { role: "", content: "bad role" };
    case 2:
      return { content: "no role" };
    case 3:
      return { role: "assistant", content: [{ type: "text", text: "" }] };
    case 4:
      return {
        role: "assistant",
        content: [{ type: "toolCall", name: "Read", arguments: {} }],
      };
    default:
      return { role: "user", content: [{ type: "unknown_x", data: {} }] };
  }
}

export function randomAdversarialCases(
  count: number,
  seed: number,
): GoldenCase[] {
  const rng = makeRng(seed);
  const cases: GoldenCase[] = [];
  for (let i = 0; i < count; i++) {
    const length = 1 + Math.floor(rng() * 5);
    const messages: unknown[] = [];
    for (let j = 0; j < length; j++) {
      messages.push(
        rng() < 0.5
          ? ADVERSARIAL[Math.floor(rng() * ADVERSARIAL.length)]!
          : randomMessage(rng),
      );
    }
    const usePrevious = rng() < 0.4;
    cases.push({
      name: `adversarial-${seed}-${i}`,
      request: {
        messages,
        ...(usePrevious
          ? {
              previousSummary:
                PREVIOUS_SUMMARIES[
                  Math.floor(rng() * PREVIOUS_SUMMARIES.length)
                ]!,
            }
          : {}),
      },
    });
  }
  return cases;
}

export function randomCases(count: number, seed: number): GoldenCase[] {
  const rng = makeRng(seed);
  const cases: GoldenCase[] = [];
  for (let i = 0; i < count; i++) {
    const length = 1 + Math.floor(rng() * 6);
    const messages: unknown[] = [];
    for (let j = 0; j < length; j++) {
      messages.push(randomMessage(rng));
    }
    const usePrevious = rng() < 0.3;
    cases.push({
      name: `random-${seed}-${i}`,
      request: {
        messages,
        ...(usePrevious
          ? {
              previousSummary:
                PREVIOUS_SUMMARIES[
                  Math.floor(rng() * PREVIOUS_SUMMARIES.length)
                ]!,
            }
          : {}),
      },
    });
  }
  return cases;
}

// ---------------------------------------------------------------------------

export function buildCorpus(): GoldenCase[] {
  return [
    ...SYSTEMATIC,
    ...randomCases(120, 1),
    ...randomCases(120, 2),
    ...randomAdversarialCases(100, 4),
  ];
}
