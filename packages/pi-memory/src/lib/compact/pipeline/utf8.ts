/**
 * UTF-8 byte helpers.
 *
 * The Rust pipeline measures text in **bytes** (`str::len()`), JavaScript in
 * UTF-16 code units (`String.length`). Every length-sensitive path in the
 * ported pipeline (bash cap, query clip, goal/pref line windows, the leading
 * slice) must use bytes, otherwise the two implementations disagree on any
 * non-ASCII input. These helpers are the single place that knowledge lives.
 */

/** UTF-8 byte length — Rust's `str::len()`. */
export const byteLength = (s: string): number => Buffer.byteLength(s, "utf8");

/** UTF-8 size of a single code point. */
const codePointSize = (codePoint: number): number => {
  if (codePoint < 0x80) {
    return 1;
  }
  if (codePoint < 0x800) {
    return 2;
  }
  if (codePoint < 0x10000) {
    return 3;
  }
  return 4;
};

/**
 * Greatest byte offset ≤ `target` that lands on a character boundary —
 * Rust's `char_boundary_at_or_before`.
 */
export const charBoundaryAtOrBefore = (
  text: string,
  target: number,
): number => {
  const limit = Math.min(target, byteLength(text));
  let bytes = 0;
  for (const ch of text) {
    const size = codePointSize(ch.codePointAt(0) ?? 0);
    if (bytes + size > limit) {
      break;
    }
    bytes += size;
  }
  return bytes;
};

/**
 * Slice at a UTF-8 byte offset, floored to a character boundary —
 * Rust's `&text[..offset]`.
 */
export const byteSlice = (text: string, offset: number): string => {
  const limit = charBoundaryAtOrBefore(text, offset);
  let bytes = 0;
  let units = 0;
  for (const ch of text) {
    const size = codePointSize(ch.codePointAt(0) ?? 0);
    if (bytes + size > limit) {
      break;
    }
    bytes += size;
    units += ch.length;
  }
  return text.slice(0, units);
};

/**
 * Longest prefix whose UTF-8 byte length is ≤ `max` — Rust's
 * `clip_at_char_boundary`.
 */
export const bytePrefix = (text: string, max: number): string =>
  byteLength(text) <= max ? text : byteSlice(text, max);

/**
 * Byte offset of the last space in `text` that starts before `maxBytes`,
 * or `undefined` when there is none — Rust's `haystack.rfind(' ')`.
 */
export const lastSpaceByteOffset = (
  text: string,
  maxBytes: number,
): number | undefined => {
  let bytes = 0;
  let last: number | undefined;
  for (const ch of text) {
    const size = codePointSize(ch.codePointAt(0) ?? 0);
    if (bytes + size > maxBytes) {
      break;
    }
    if (ch === " ") {
      last = bytes;
    }
    bytes += size;
  }
  return last;
};
