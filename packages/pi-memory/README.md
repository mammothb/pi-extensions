# @mammothb/pi-memory

Durable memory for pi, plus VCC conversation compaction backed by mm-cli.

Two halves that share one extension:

- **Memory** — a store of decisions, preferences and conventions that survive
  across sessions, injected into every prompt so the agent starts where the
  last one stopped.
- **Compaction** — structured summaries produced by the `mm` binary instead
  of pi core's default LLM compaction.

Requires **pi ≥ 1.8** (the prompt-section API). There is no fallback for
older pi versions.

## Commands

| Command | Description |
|---------|-------------|
| `/mm-memory` | Show the memory configuration, the store status and the size of the injected block. |
| `/mm-compact` | Compact the conversation with mm-cli's structured summary. Accepts `keep:N` and a follow-up prompt. |
| `/mm-recall` | Search session history. `scope:` selects the sessions — `session` (default), `project`, `all`, `range:<from>..<to>`; `branches:` selects `lineage` (default) or `all`. |

## Tools

| Tool | Description |
|------|-------------|
| `mm_memory_write` | Store a durable memory. `target` `long_term` (one curated entry per write) or `daily` (a note in today's log); `mode` `overwrite` replaces the newest curated entry; `supersedes` names the docId of an entry this one replaces. |
| `mm_memory_read` | Read the store: the curated memories, the scratchpad, one day's work log, or the list of daily logs. |
| `mm_memory_search` | Search the store. Plain words work; a query document (`lex:`, `hyde:`, `vec:`, `intent:`) is more precise. `mode` `hybrid` (default) fuses several signals, `keyword` is plain BM25. `explain` shows the per-signal score trace. |
| `mm_memory_get` | Read one entry in full by docId. |
| `mm_memory_forget` | Delete every memory containing a given text — a hard delete. |
| `mm_memory_purge` | Bulk-remove superseded memories. Without `confirm: true` it only previews. |
| `mm_scratchpad` | Manage the scratchpad: `add`, `done`, `undo`, `clear_done`, `list`. |
| `mm_recall` | Search session history programmatically. Regex queries, paging, expand indices. |

## Storage layout

```
<memoryDir>/
  entries/2026-12-06T16-34-13-889-01a24a7d.md   one curated memory per file
  entries/2026-12-06T14-02-00-113-01a24a7d.superseded.md   a replaced memory
  daily/2026-12-06.md                          the day's work log, append-only
  SCRATCHPAD.md                                the open-items checklist
  aliases.json                                 your synonym table (optional)
```

`<memoryDir>` defaults to `~/.pi/agent/memory`; override it with
`memoryDir` in the settings file or `PI_MEMORY_DIR`.

Plain markdown, one file per memory. Every write is atomic (temp file +
rename), and writes to the same file are serialized **within one process**.
Two pi sessions run in two processes, so a daily-log append or a
scratchpad edit made at the same moment in both can lose one of the two
writes: the file is always whole, but the merge is not cross-process.

### Superseding a fact that changed

Write the new fact and name the old one:

```
mm_memory_write(content: "This repo uses npm.", supersedes: "08f6fc60")
```

The old entry is **not** deleted — its file is renamed to
`<id>.superseded.md`. It leaves the injected block and the search results,
and stays on disk: rename the file back and it comes back, contents and
identity untouched. `mm_memory_purge` removes them for good once you are
sure; `mm_memory_forget` deletes by text match when something should not be
there at all.

## What lands in the prompt

One section, `mm_memory`, built from four parts under a total character
budget:

| Part | Default budget | What it holds |
|------|----------------|---------------|
| Scratchpad | 1 200 chars | the open-items checklist, in full |
| Today | 3 000 chars | today's log, the semantic parts only |
| Yesterday | 3 000 chars | yesterday's log, the tail |
| Long-term | 4 000 chars | the curated memories, newest first |

The section is a **stable snapshot**: it is rendered at session start and at
compaction, and then re-used verbatim, so the prompt prefix never moves
mid-conversation. A change made by another session (or by a human editing a
file) does **not** replace the snapshot — it is announced in a short notice
instead, and the model can read it with `mm_memory_read`.

`inject` in the settings file controls this: `delta` (default) — the
byte-stable snapshot plus the external-change notice; `refresh` — re-render
on every turn (`snapshot` is accepted as an alias); `off` — inject nothing.

## Settings

`~/.pi/agent/pi-memory.json` (every key optional):

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `overrideDefaultCompaction` | boolean | `false` | When true, mm-compact handles ALL compactions. |
| `debug` | boolean | `false` | Write a debug snapshot to `/tmp/mm-compact-debug.json` on each compaction. |
| `memoryDir` | string | `~/.pi/agent/memory` | Where the store lives. `PI_MEMORY_DIR` wins over this. |
| `inject` | `delta` \| `refresh` \| `off` | `delta` | How the memory section is injected. `refresh` re-renders it on every turn (`snapshot` is accepted as an alias). |
| `contextMaxChars` | number | 12 000 | Total budget of the injected block. |
| `contextSections` | object | see above | Per-part budgets: `scratchpad`, `today`, `longTerm`, `yesterday`. |
| `search.mode` | `hybrid` \| `keyword` | `hybrid` | Default search mode. |
| `search.limit` | number | 5 | Hits per page — the page size and the page's offset both come from it. |
| `search.snippet` | `sentence` | `sentence` | How a hit is excerpted. Only `sentence` is accepted; a hit falls back to a capped excerpt of the entry. |
| `search.signals` | object | bm25 1.0, tags 1.4, links 1.4, recency 1.1, kind 1.2, hyde 0.9 | The weights of the ranking signals. |
| `aliases.enabled` | boolean | `true` | Expand the synonym table. |
| `aliases.file` | string | `<memoryDir>/aliases.json` | The synonym table. |
| `handoff.enabled` | boolean | `true` | Write a handoff into today's log on compaction. |
| `handoff.logLines` | number | 15 | How much of the log the handoff carries. |
| `exitSummary.enabled` | boolean | `true` | Write a session summary into today's log on quit. |
| `exitSummary.timeoutMs` | number | 10 000 | How long the summary may take. |
| `exitSummary.onTransitions` | boolean | `false` | Also summarise when the session switches mode. |
| `scratchpad.enabled` | boolean | `true` | Inject the scratchpad. |
| `purge.confirmRequired` | boolean | `true` | `mm_memory_purge` needs `confirm: true`. |

An invalid value falls back to the default and is reported as a warning by
`/mm-memory` — the extension never refuses to start over a typo.

### Aliases

The synonym table is yours; the extension ships none. Put it in
`<memoryDir>/aliases.json`:

```json
{ "data": ["database"], "k8s": ["kubernetes"], "pg": ["postgres"] }
```

Terms match as word prefixes, so `postgres` finds `PostgreSQL` but `ci` does
not match `decision`.

## Architecture

```
memory tools  ──>  lib/memory/store  ──>  entries/ daily/ SCRATCHPAD.md
injection     ──>  lib/memory/context ──>  prompt section "mm_memory"
search        ──>  lib/memory/corpus + lib/memory/rank ──>  BM25 + signals
compaction    ──>  before-compact hook ──>  compile() ──>  mm pi (subprocess)
/mm-recall    ──>  recall pipeline     ──>  session JSONL parsing + BM25 search
```

Memory is plain TypeScript inside the extension — no new binary, no
subprocess on the interactive path. Only the compaction half shells out.

### Summary provider seam

`compile()` talks to a `SummaryProvider` rather than to the binary directly:

```
compile() ──> SummaryProvider ──> RustSummaryProvider ──> mm pi (subprocess)
                    ▲
                    └── (future) LocalSummaryProvider — a ported mm-cli pipeline
```

The provider interface lives in `src/lib/compact/summary-provider.ts`; the wire
and text contract is frozen in `src/lib/compact/summary-contract.ts` and
pinned by `test/summary-contract.test.ts` (including a golden summary
fixture). Replacing the provider with a local implementation is a one-file
change, and the contract test proves the two behave identically.

### Degradation

If the `mm` binary is not installed, the extension does not break:

* the `before-compact` hook notifies once and falls back to pi core's own
  compaction on **any** automatic compaction (threshold or overflow); an
  explicit `/mm-compact` is cancelled with an explanation rather than
  silently compacting differently;
* the memory **tools**, the injection and `/mm-recall` are unaffected — they
  never needed the binary. The automatic **exit summary** does need it: with
  no `mm` binary there is no summary at quit.

Binary discovery is in-process (no `which`/`where` subprocess), honours
`MM_CLI_PATH`, and works on Windows (`PATHEXT` probing, case-insensitive).

## Usage

```sh
cd packages/pi-memory
pi -e ./index.ts
```

Then in a pi session:

```
/mm-memory                        # configuration + store status
/mm-compact                       # basic compaction
/mm-compact keep:3                # keep last 3 user turns
/mm-recall                        # recent history
/mm-recall "refactor|rewrite"     # regex search
/mm-recall refactor scope:all      # every session on this machine
```
