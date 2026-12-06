# @mammothb/pi-memory

VCC conversation compaction for Pi, backed by mm-cli. Replaces Pi core's
default LLM-based compaction with structured summaries produced by the `mm`
binary.

## Commands

| Command | Description |
|---------|-------------|
| `/mm-compact` | Compact conversation with mm-cli structured summary. Accepts `keep:N` and a follow-up prompt. |
| `/mm-recall` | Search session history. Defaults to active lineage; add `scope:all` for off-lineage branches. |

## Tools

| Tool | Description |
|------|-------------|
| `mm_recall` | Search session history programmatically. Supports regex queries, paging, and expand indices. |

## Architecture

The extension is a thin TypeScript shim over the `mm-cli` Rust binary:

```
/mm-compact  ──>  before-compact hook  ──>  compile()  ──>  mm pi (subprocess)
/mm-recall   ──>  recall pipeline     ──>  session JSONL parsing + BM25 search
mm_recall    ──>  recall pipeline     ──>  (same pipeline as /mm-recall)
```

All heavy computation (message normalization, noise filtering, section
extraction, brief compilation, merge with previous summary) is handled by
mm-cli. The shim only wraps the subprocess call and handles session file
reading/searching.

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
* `/mm-recall` and `mm_recall` are unaffected — they never needed the binary.

Binary discovery is in-process (no `which`/`where` subprocess), honours
`MM_CLI_PATH`, and works on Windows (`PATHEXT` probing, case-insensitive).

## Settings

Configured via `~/.pi/agent/pi-memory.json`:

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `overrideDefaultCompaction` | boolean | `false` | When true, mm-compact handles ALL compactions (`/compact`, auto threshold, overflow). When false, only `/mm-compact`. |
| `debug` | boolean | `false` | Write debug snapshot to `/tmp/mm-compact-debug.json` on each compaction. |

## Usage

```sh
cd packages/pi-memory
pi -e ./index.ts
```

Then in a pi session:

```
/mm-compact                        # basic compaction
/mm-compact keep:3                 # keep last 3 user turns
/mm-compact keep:2 continue        # keep 2 turns + send follow-up prompt
/mm-recall                         # show recent history
/mm-recall "refactor|rewrite"      # regex search
/mm-recall login scope:all         # search all branches
```
