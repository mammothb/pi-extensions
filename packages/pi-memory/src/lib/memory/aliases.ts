import { readFileSync } from "node:fs";
import type { AliasTable } from "./query";

/**
 * The synonym table: `{"postgres": ["postgresql", "pg"]}`.
 *
 * A static map — no model, no network. It closes the vocabulary gap that
 * lexical search cannot: "DB" against "database" has zero lexical overlap.
 *
 * There are **no shipped defaults**. Which words deserve a synonym depends
 * on your project, and a guessed table is a liability: "ci" is inside
 * "decision", "ts" inside "tests", "js" inside every ".js" path. Write the
 * table for your own vocabulary in `<memoryDir>/aliases.json`.
 */

/** Validate and normalize a loaded alias table. */
export function normalizeAliases(value: unknown): AliasTable {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const table: AliasTable = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof key !== "string" || !key.trim()) {
      continue;
    }
    if (key === "__proto__") {
      // Assigning it would set the table's prototype, not add an entry.
      continue;
    }
    const values = Array.isArray(entry)
      ? entry.filter((v): v is string => typeof v === "string")
      : typeof entry === "string"
        ? [entry]
        : [];
    if (values.length === 0) {
      continue;
    }
    table[key.trim().toLowerCase()] = values.map((v) => v.trim().toLowerCase());
  }
  return table;
}

/**
 * Load the alias table from `path`.
 *
 * A missing or malformed file yields an empty table — the search still works,
 * it just does not know the synonyms.
 */
export function loadAliases(path: string): AliasTable {
  try {
    return normalizeAliases(JSON.parse(readFileSync(path, "utf-8")));
  } catch {
    return {};
  }
}
