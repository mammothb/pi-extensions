---
"@mammothb/pi-memory": patch
---

Fix the TypeScript compact pipeline so it is byte-identical to the Rust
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
