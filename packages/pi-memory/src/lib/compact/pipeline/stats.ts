const TOK_RE = /[a-zA-Z]+|[0-9]+|[^\sa-zA-Z0-9]|\s+/gu;

export function countTokens(text: string): number {
  let count = 0;
  for (const match of text.matchAll(TOK_RE)) {
    if (match[0].trim()) {
      count++;
    }
  }
  return count;
}
