# @mammothb/pi-memory

## 1.3.0

### Minor Changes

- 343339b: Add the durable memory subsystem: a curated store of decisions, preferences
  and conventions that survives across sessions and is injected into every
  prompt.

  - `mm_memory_write` stores a memory (curated entry or daily note) and can
    supersede an earlier one with `supersedes`.
  - `mm_memory_read`, `mm_memory_search` and `mm_memory_get` read the store
    back; search fuses BM25 with tag, link, recency, kind and hypothetical
    passage signals, and `explain` shows the per-signal score trace.
  - `mm_memory_forget` hard-deletes by text match; `mm_memory_purge` removes
    the superseded entries (preview without `confirm: true`).
  - `mm_scratchpad` manages the open-items checklist, which is injected in
    full.
  - The injected block is a stable snapshot: it only changes when the store
    changes outside the current session, so the prompt prefix never moves
    mid-conversation. Changes from elsewhere are announced in a short notice.
  - Superseding a memory moves its file aside (`<id>.superseded.md`) rather
    than rewriting it, so the old fact stays on disk, leaves the prompt and
    the search results, and comes back if the file is renamed again.
  - `/mm-memory` reports the configuration, the store status and the size of
    the injected block.
  - Requires pi ≥ 1.8 — the prompt-section API is used unconditionally.

### Patch Changes

- f0b0380: Fix the TypeScript compact pipeline so it is byte-identical to the Rust
  implementation it replaced, and pin that behaviour with tests.

  - Tool one-liners keep their leading space (`* Read "a.ts"`), the `cd <dir> &&`
    prefix is stripped, and repeated tool calls are merged again
    (`* Read "a.ts" (#1, #2) x2`).
  - Skill bodies no longer leak into the `[Session Goal]` section, and
    `previousSummary` bullets are stripped consistently (including CRLF input).
  - Malformed messages are dropped the way the Rust parser drops them, so the
    `(#N)` line references count surviving messages instead of raw input
    positions.
  - Length limits (bash cap, query clip, goal/preference windows, the leading
    scope-change slice) are measured in UTF-8 bytes, matching Rust — CJK and
    emoji text no longer overflow the caps.
  - New test suite: a 1:1 port of the 262 Rust `#[rstest]` cases, golden
    replay of 377 responses captured from the Rust `mm pi` binary, and a
    randomised differential fuzz layer.

- 24db6f0: Add a summary-provider seam, freeze the summary contract, and degrade
  gracefully when the `mm` binary is missing.

  - `compile()` now goes through a `SummaryProvider` interface instead of
    calling the binary directly, so a local (non-subprocess) implementation can
    be dropped in later without touching callers.
  - The provider wire/text contract is frozen in `summary-contract.ts` and
    pinned by tests, including a golden summary fixture and a cross-language
    check against the mm-cli recall note.
  - When `mm` is not installed, the compaction hook notifies once and falls back
    to pi core's own compaction; an explicit `/mm-compact` is cancelled with an
    explanation instead of failing the session.
  - Binary discovery no longer shells out to `which` (absent on Windows): it
    resolves `MM_CLI_PATH` and `PATH` in-process, probes `PATHEXT` on Windows,
    and matches case-insensitively there.

## 1.2.5

### Patch Changes

- 0acecd7: Refactor `walkPattern` to reduce cognitive complexity and fix missing type imports in `before-compact`.

## 1.2.4

### Patch Changes

- 6a34899: memory fix

## 1.2.3

### Patch Changes

- 91a99a5: TUI: render individual tool calls in expanded subagent results. Child process messages are now preserved in SubagentResult.messages and formatted as styled tool call lines (read/edit/write/bash/eval/gh_search/gh_fetch/WebFetch/WebSearch + fallback for unknown tools) between the header and output body.

## 1.2.2

### Patch Changes

- 7cfb525: pi-ghsearch: safer type coercion in search result and fetch-type-detector formatting (objects now return fallback instead of "[object Object]")
  pi-memory: thread scopePrefix through recall pipeline
  pi-office: fix truncated preview message to show actual maxChars instead of hardcoded "2000"
  pi-subagents: sandbox isolation via bubblewrap, fork sessions with parent context inheritance, subagent_resume tool, launch refactor with injected LaunchChildFn, cwd validation extraction

## 1.2.1

### Patch Changes

- b913f85: Refactor rendering, error handling, and parsing internals across packages. Fixes include: trigger `${N:-default}` expansion with empty values, eval signal line parsing, document merged-cell handling, and GitHub URL shortening.

## 1.1.0

### Minor Changes

- b1df743: Add `#skill:name` and `#prompt:name` mid-text autocomplete via
  `AutocompleteProviderFactory`. Switch trigger prefix from `/` to `#`
  so autocomplete fires on any line, not just line 0 (editor restricts
  `/`-triggered autocomplete to the first line only).

  Also replace local `homePath` with `expandTilde` from `@mammothb/pi-shared`,
  and use `getAgentDir()` instead of hardcoded `~/.pi/agent` paths.

## 1.0.1

### Patch Changes

- 22ff42a: Refactor internal structure: flatten directory layout, extract shared modules
  (`buildOwnCut`, `collectLiveMessages`, recall pipeline), eliminate dead code,
  factory-wrap mutable state, reduce `any` casts via `BranchEntry` type, and
  consolidate compact-domain types into `types.ts`. No behavioral changes.

## 1.0.0

### Major Changes

- 476efaa: Replace persistent key-value memory with VCC conversation compaction backed by mm-cli.

  - Remove `retain`, `recall`, `reflect`, `memory_edit`, `compact_memory` tools
  - Add `memory_recall` tool for session history search (BM25 scoring, regex, pagination)
  - Add `/pi-memory` and `/pi-memory-recall` commands
  - Register `before_compact` hook — delegates compaction to `mm pi` subprocess
  - Remove `@mammothb/pi-shared` dependency
  - Remove system prompt injection of memory reflection instructions

## 0.3.6

### Patch Changes

- d1e19c5: Tighten tool prompts for token efficiency: trim bloated descriptions, add missing `promptGuidelines`, ensure every guideline names its tool explicitly per pi SDK convention

## 0.3.5

### Patch Changes

- 9d54440: strict semantic for pi-hashline, per line hashing, atomic io.
- Updated dependencies [9d54440]
  - @mammothb/pi-shared@1.3.1

## 0.3.4

### Patch Changes

- 14317aa: **pi-mermaid**: Removed extension code (TUI rendering, `/pi-mermaid` command, auto-render hooks). Package is now skills-only — provides the mermaid diagram skill with reference docs and validation scripts.

  **pi-memory, pi-ask, pi-ghsearch, pi-websearch**: Fixed `promptGuidelines` to self-identify their tool name in every bullet. The docs require this because all guidelines from all tools are concatenated flat into one "Guidelines:" section with no grouping. Also trimmed multi-sentence `promptSnippet` values (gh_search, gh_fetch, gh_auth_status, AskUserQuestion) to short one-liners matching the built-in tool standard.

## 0.3.3

### Patch Changes

- Updated dependencies [0905aa1]
  - @mammothb/pi-shared@1.3.0

## 0.3.2

### Patch Changes

- c1a4358: Naming consistency pass across all packages:

  - `IEditorAdapter` → `EditorAdapter` (drop lone `I` prefix)
  - `QuestionT`/`ResultT`/`OptionT` → `Question`/`AskResult`/`Option` (drop `T` suffix on types; schema values use `Schema` suffix)
  - `GhSearchParamsT` → `GhSearchParams`, `GhSearchParams` → `GhSearchParamsSchema`
  - `AskParams` → `AskParamsSchema`
  - `private` fields → `#` private fields in `AskComponent` and `ApprovalCache`
  - `onOther` → `isOnOther` (boolean prefix convention)
  - `mergeConfigs` → `mergeConfig` (singular)
  - `err` → `err` in all catch blocks, `error` → `err` in webfetch/providers
  - `filepath` → `filePath` (camelCase)
  - `allOptions` → `getOptions` (misleading name: not a predicate)
  - `backend.remember()` → `backend.retain()`, `RememberParams` → `RetainParams`
  - `checkShutdownHealth` → `inspectShutdownState`, `ShutdownHealth` → `ShutdownState`
  - `InputContext` → `InputDeps`
  - `context` → `ctx` in all `renderCall`/`renderResult` signatures

- Updated dependencies [c1a4358]
- Updated dependencies [c1a4358]
  - @mammothb/pi-shared@1.2.1

## 0.3.1

### Patch Changes

- 1d59c93: ## pi-shared

  - Added `BgSafeTruncatedText`, a `TruncatedText` subclass that preserves parent background colors when text is truncated with an ellipsis.
  - Added `loadPiConfig` and `readConfigFile` — shared utilities for loading extension config from JSON files with defaults → global → project merging.

  ## pi-ask

  - Now uses `BgSafeTruncatedText` in `renderCall` and `renderResult` so the ask tool renders correctly on colored backgrounds (toolSuccessBg, toolErrorBg, toolPendingBg).

  ## pi-permissions (new)

  - New package providing tool, path, and bash permission guards.
  - Wildcard-based pattern matching with last-match-wins semantics.
  - In-memory session approval cache to avoid re-prompting.
  - Bash arbiter support for external command allowlisting.
  - Headless mode gracefully denies by default.

  ## pi-memory

  - Refactored storage layer to a `FileSystemBackend` abstraction.
  - All tool entry points now accept a backend instance.
  - search, TTL, namespace filtering, and index management moved into the backend.
  - Tests rewritten to exercise the backend directly.

  ## pi-toast

  - Refactored config loading to use shared `loadPiConfig` from `@mammothb/pi-shared`.

  ## pi-websearch

  - Refactored config loading to use shared `loadPiConfig` from `@mammothb/pi-shared`.
  - Fixed potential undefined access when parsing SearXNG shutdown PID files.

  ## pi-eval

  - Refactored config loading to use shared `loadPiConfig` from `@mammothb/pi-shared`.

  ## pi-ghsearch

  - Refactored config loading to use shared `loadPiConfig` from `@mammothb/pi-shared`.
  - `loadConfig` is now synchronous (removed async file reading).

- Updated dependencies [1d59c93]
  - @mammothb/pi-shared@1.2.0

## 0.3.0

### Minor Changes

- 96c5a1d: Refactor memory to use a backend abstraction, with a filesystem backend as the default. Tools (retain, recall, reflect, memory-edit, compact-memory) are now thin adapters that delegate to the backend. The old `store.ts` module and its functions (`loadIndex`, `saveIndex`, `hashCwd`) have been removed from the public API.

## 0.2.0

### Minor Changes

- cb764c5: Add `pi-memory` extension: persistent agent memory across sessions with namespaced key-value storage, optional TTL, automatic compaction, reflection-driven summarization, and a memory editing tool
