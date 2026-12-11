import type { NormalizedBlock } from "../types.js";

export interface FileActivity {
  read: string[];
  modified: string[];
  created: string[];
}

const FILE_READ_TOOLS = ["read", "read_file", "view"];
const FILE_WRITE_TOOLS = [
  "edit",
  "write",
  "edit_file",
  "write_file",
  "multiedit",
];
const FILE_CREATE_TOOLS = ["write", "write_file"];

function matches(tools: string[], name: string): boolean {
  const lower = name.toLowerCase();
  return tools.some((t) => t === lower);
}

export function extractPath(args: unknown): string | undefined {
  if (!args || typeof args !== "object") {
    return undefined;
  }
  const obj = args as Record<string, unknown>;
  for (const key of ["path", "file_path", "filePath", "file"]) {
    const val = obj[key];
    if (typeof val === "string" && val) {
      return val;
    }
  }
}

export function longestCommonDirPrefix(paths: string[]): string {
  const abs = paths.filter((p) => p.startsWith("/"));
  if (abs.length < 2) {
    return "";
  }
  const split = abs.map((p) => p.split("/"));
  const minLen = Math.min(...split.map((s) => s.length));

  let i = 0;
  while (i < minLen - 1) {
    const seg = split[0]![i];
    if (!split.every((s) => s[i] === seg)) {
      break;
    }
    i++;
  }

  if (i < 2) {
    return "";
  }
  return `${split[0]!.slice(0, i).join("/")}/`;
}

function trimPaths(set: Set<string>, prefix: string): Set<string> {
  if (!prefix) {
    return set;
  }
  const result = new Set<string>();
  for (const p of set) {
    result.add(p.startsWith(prefix) ? p.slice(prefix.length) : p);
  }
  return result;
}

export function extractFiles(blocks: NormalizedBlock[]): FileActivity {
  const read = new Set<string>();
  const modified = new Set<string>();
  const created = new Set<string>();

  for (const b of blocks) {
    if (b.kind !== "toolCall") {
      continue;
    }
    const path = extractPath(b.args);
    if (!path) {
      continue;
    }

    if (matches(FILE_READ_TOOLS, b.name)) {
      read.add(path);
    }
    if (matches(FILE_WRITE_TOOLS, b.name)) {
      modified.add(path);
    }
    if (matches(FILE_CREATE_TOOLS, b.name)) {
      created.add(path);
    }
  }

  const all = [...read, ...modified, ...created];
  const prefix = longestCommonDirPrefix(all);

  const readSet = trimPaths(read, prefix);
  const modifiedSet = trimPaths(modified, prefix);
  const createdSet = trimPaths(created, prefix);

  return {
    read: [...readSet].sort(),
    modified: [...modifiedSet].sort(),
    created: [...createdSet].sort(),
  };
}
