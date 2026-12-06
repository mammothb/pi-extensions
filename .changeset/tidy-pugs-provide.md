---
"@mammothb/pi-memory": patch
---

Add a summary-provider seam, freeze the summary contract, and degrade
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
