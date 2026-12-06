import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  encodeProjectDir,
  listSessionArchive,
  type SessionArchiveEntry,
} from "../src/lib/recall/archive";
import { formatArchiveOutput } from "../src/lib/recall/format-recall";
import {
  parseArchiveScope,
  scopeArgument,
  selectSessions,
  UnknownScopeError,
} from "../src/lib/recall/scope";
import { searchArchive } from "../src/lib/recall/search-archive";

let tmpDir: string;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-archive-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

/** Write a session file with a header and a few messages. */
function writeSession(
  dir: string,
  name: string,
  options: {
    id?: string;
    timestamp?: string;
    cwd?: string;
    messages?: Array<{ role: string; text: string }>;
  } = {},
): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  const header = {
    type: "session",
    version: 3,
    id: options.id ?? "019e9fc9-6776-7532-9084-c1915655c430",
    timestamp: options.timestamp ?? "2026-06-07T01:53:57.110Z",
    cwd: options.cwd ?? "/home/user/project",
  };
  const lines = [JSON.stringify(header)];
  for (const message of options.messages ?? []) {
    lines.push(
      JSON.stringify({
        type: "message",
        id: randomUUID(),
        timestamp: options.timestamp ?? "2026-06-07T01:53:57.110Z",
        message: {
          role: message.role,
          content: [{ type: "text", text: message.text }],
          timestamp: 0,
        },
      }),
    );
  }
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

const entry = (over: Partial<SessionArchiveEntry>): SessionArchiveEntry => ({
  path: "/tmp/session.jsonl",
  id: "019e9fc9-6776-7532-9084-c1915655c430",
  project: "--home-user-project--",
  cwd: "/home/user/project",
  timestamp: "2026-06-07T01:53:57.110Z",
  date: "2026-06-07",
  ...over,
});

describe("encodeProjectDir", () => {
  it("encodes a cwd the way pi does", () => {
    expect(encodeProjectDir("/home/user/project")).toBe(
      "--home-user-project--",
    );
  });

  it("encodes a relative path", () => {
    expect(encodeProjectDir("home/user")).toBe("--home-user--");
  });
});

describe("listSessionArchive", () => {
  it("reads the header of every session", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "a.jsonl", {
      id: "session-a",
      timestamp: "2026-06-07T01:53:57.110Z",
      cwd: "/home/user/project",
    });
    writeSession(dir, "b.jsonl", {
      id: "session-b",
      timestamp: "2026-08-09T10:00:00.000Z",
      cwd: "/home/user/project",
    });

    const archive = await listSessionArchive(tmpDir);
    expect(archive).toHaveLength(2);
    expect(archive.map((e) => e.id).sort()).toEqual(["session-a", "session-b"]);
    expect(archive[0]?.project).toBe("--home-user-project--");
    expect(archive[0]?.cwd).toBe("/home/user/project");
    expect(archive[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("returns nothing for a missing directory", async () => {
    expect(await listSessionArchive(join(tmpDir, "nope"))).toEqual([]);
  });

  it("ignores files that are not sessions", async () => {
    const dir = join(tmpDir, "p");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "broken.jsonl"), "not json\n");
    expect(await listSessionArchive(tmpDir)).toEqual([]);
  });
});

describe("parseArchiveScope", () => {
  it("parses the known scopes", () => {
    expect(parseArchiveScope(undefined)).toEqual({ kind: "session" });
    expect(parseArchiveScope("session")).toEqual({ kind: "session" });
    expect(parseArchiveScope("project")).toEqual({ kind: "project" });
    expect(parseArchiveScope("all")).toEqual({ kind: "all" });
    expect(parseArchiveScope("range:2026-06-01..2026-06-30")).toEqual({
      kind: "range",
      from: "2026-06-01",
      to: "2026-06-30",
    });
  });

  it("rejects an unknown scope", () => {
    expect(() => parseArchiveScope("bogus")).toThrow(UnknownScopeError);
    expect(() => parseArchiveScope("range:nonsense")).toThrow(
      UnknownScopeError,
    );
    expect(() => parseArchiveScope("range:2026-06-30..2026-06-01")).toThrow(
      UnknownScopeError,
    );
  });
});

describe("selectSessions", () => {
  const archive = [
    entry({ path: "/a.jsonl", id: "a", date: "2026-06-07" }),
    entry({ path: "/b.jsonl", id: "b", date: "2026-07-08" }),
    entry({
      path: "/c.jsonl",
      id: "c",
      date: "2026-08-09",
      project: "--other--",
    }),
  ];

  it("selects the current session", () => {
    const selection = selectSessions(
      { kind: "session" },
      { archive, currentSessionFile: "/b.jsonl" },
    );
    expect(selection.sessions.map((s) => s.id)).toEqual(["b"]);
  });

  it("selects the project sessions", () => {
    const selection = selectSessions(
      { kind: "project" },
      { archive, projectDir: "--home-user-project--" },
    );
    expect(selection.sessions.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("selects a date range", () => {
    const selection = selectSessions(
      { kind: "range", from: "2026-06-01", to: "2026-07-31" },
      { archive },
    );
    expect(selection.sessions.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("selects everything", () => {
    const selection = selectSessions({ kind: "all" }, { archive });
    expect(selection.sessions).toHaveLength(3);
  });
});

describe("searchArchive", () => {
  it("finds a message in another session", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "old.jsonl", {
      id: "old-session",
      timestamp: "2026-06-07T01:53:57.110Z",
      messages: [
        { role: "user", text: "we should use redis for the cache" },
        { role: "assistant", text: "ok" },
      ],
    });
    writeSession(dir, "new.jsonl", {
      id: "new-session",
      timestamp: "2026-08-09T10:00:00.000Z",
      messages: [{ role: "user", text: "unrelated talk" }],
    });

    const archive = await listSessionArchive(tmpDir);
    const hits = await searchArchive(archive, "redis");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.session.id).toBe("old-session");
    expect(hits[0]?.entry.summary).toContain("redis");
  });

  it("matches terms the way the session recall does", async () => {
    // The archive is a *session* search: it shares the recall's term
    // semantics (a term matches anywhere in the message), not the memory
    // corpus's word-boundary matching. The two surfaces stay consistent.
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "a.jsonl", {
      messages: [{ role: "user", text: "the decision was recorded" }],
    });
    const archive = await listSessionArchive(tmpDir);
    const hits = await searchArchive(archive, "ci");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.entry.summary).toContain("decision");
  });

  it("returns nothing for an empty query", async () => {
    expect(await searchArchive([], "")).toHaveLength(0);
  });
});

describe("formatArchiveOutput", () => {
  it("names the session each hit came from", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "old.jsonl", {
      id: "019e9fc9-6776",
      timestamp: "2026-06-07T01:53:57.110Z",
      messages: [{ role: "user", text: "we should use redis for the cache" }],
    });
    const archive = await listSessionArchive(tmpDir);
    const hits = await searchArchive(archive, "redis");
    const text = formatArchiveOutput(hits, "redis", "all sessions");

    expect(text).toContain("2026-06-07");
    expect(text).toContain("019e9fc9");
    expect(text).toContain("redis");
  });

  it("says so when nothing matches", () => {
    expect(formatArchiveOutput([], "redis", "all sessions")).toMatch(
      /no matches/i,
    );
  });
});

describe("the scope argument of a continuation prompt", () => {
  it("keeps the range bounds so the command still parses", () => {
    const scope = parseArchiveScope("range:2026-06-01..2026-06-30");
    const argument = scopeArgument(scope);
    expect(argument).toBe("range:2026-06-01..2026-06-30");
    // The argument must survive a round trip through the parser.
    expect(parseArchiveScope(argument)).toEqual(scope);
  });

  it("passes the plain scopes through", () => {
    expect(scopeArgument({ kind: "project" })).toBe("project");
    expect(scopeArgument({ kind: "all" })).toBe("all");
  });
});
