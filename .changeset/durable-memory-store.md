---
"@mammothb/pi-memory": minor
---

Add the durable memory subsystem: a curated store of decisions, preferences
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
