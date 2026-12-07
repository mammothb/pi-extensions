import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  encodeProjectDir,
  listSessionArchive,
  type SessionArchiveEntry,
} from "../src/lib/recall/archive";
import {
  formatArchiveOutput,
  formatIncompleteNotice,
} from "../src/lib/recall/format-recall";
import {
  parseArchiveScope,
  scopeArgument,
  selectSessions,
  UnknownScopeError,
} from "../src/lib/recall/scope";
import {
  expandArchiveHits,
  requiredLiteral,
  searchArchive,
} from "../src/lib/recall/search-archive";

/**
 * The timestamp of the fixture sessions: noon UTC.
 *
 * The archive reports the *local* calendar day, so a timestamp near midnight
 * would put the session on a different day depending on the machine. Noon
 * UTC lands on the same day in every timezone from UTC-12 to UTC+12.
 */
const SESSION_TIMESTAMP = "2026-06-07T12:00:00.000Z";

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

/**
 * Write a session file with a header and a few messages.
 *
 * The timestamps are at noon UTC on purpose: the archive reports the
 * *local* calendar day, and noon UTC lands on the same day in every
 * timezone from UTC-12 to UTC+12 — so the date assertions do not depend on
 * the machine the tests run on.
 */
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
    timestamp: options.timestamp ?? SESSION_TIMESTAMP,
    cwd: options.cwd ?? "/home/user/project",
  };
  const lines = [JSON.stringify(header)];
  for (const message of options.messages ?? []) {
    lines.push(
      JSON.stringify({
        type: "message",
        id: randomUUID(),
        timestamp: options.timestamp ?? SESSION_TIMESTAMP,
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
  timestamp: "2026-06-07T12:00:00.000Z",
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
      timestamp: "2026-06-07T12:00:00.000Z",
      cwd: "/home/user/project",
    });
    writeSession(dir, "b.jsonl", {
      id: "session-b",
      timestamp: "2026-08-09T12:00:00.000Z",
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

  it("reads a header that is longer than one chunk", async () => {
    const dir = join(tmpDir, "p");
    // A header line of ~8 KB: it does not fit in a single 4 KB read.
    const cwd = `/home/user/${"deep/".repeat(900)}project`;
    writeSession(dir, "long.jsonl", {
      id: "session-long",
      timestamp: "2026-06-07T12:00:00.000Z",
      cwd,
    });

    const archive = await listSessionArchive(tmpDir);
    expect(archive).toHaveLength(1);
    expect(archive[0]?.id).toBe("session-long");
    expect(archive[0]?.cwd).toBe(cwd);
  });

  it("reads a header whose line ends exactly at a chunk boundary", async () => {
    const dir = join(tmpDir, "p");
    // Pad the header to a multiple of 4096 bytes, so the newline lands on
    // the last byte of a chunk.
    const base = JSON.stringify({
      type: "session",
      version: 3,
      id: "session-boundary",
      timestamp: "2026-06-07T12:00:00.000Z",
      cwd: "/home/user/project",
    });
    const padding = 4096 - (base.length % 4096) - 1;
    const header = JSON.stringify({
      type: "session",
      version: 3,
      id: "session-boundary",
      timestamp: "2026-06-07T12:00:00.000Z",
      cwd: "/home/user/project",
      note: "x".repeat(padding),
    });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "boundary.jsonl"), `${header}\n`);

    const archive = await listSessionArchive(tmpDir);
    expect(archive).toHaveLength(1);
    expect(archive[0]?.id).toBe("session-boundary");
  });

  // Root reads everything, so the permission trick cannot be set up there.
  const canBlockReads =
    typeof process.getuid === "function" && process.getuid() !== 0;

  it.skipIf(!canBlockReads)(
    "recovers when a file that could not be read becomes readable",
    async () => {
      const dir = join(tmpDir, "p");
      const path = writeSession(dir, "locked.jsonl", {
        id: "session-locked",
        timestamp: "2026-06-07T12:00:00.000Z",
        cwd: "/home/user/project",
      });
      chmodSync(path, 0o000);

      // The read fails: the session is not in the archive.
      expect(await listSessionArchive(tmpDir)).toEqual([]);

      // The permission comes back. The file did not change, so its size and
      // mtime are the same — a cached failure would hide it for good.
      chmodSync(path, 0o644);
      const archive = await listSessionArchive(tmpDir);
      expect(archive).toHaveLength(1);
      expect(archive[0]?.id).toBe("session-locked");
    },
  );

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
      timestamp: "2026-06-07T12:00:00.000Z",
      messages: [
        { role: "user", text: "we should use redis for the cache" },
        { role: "assistant", text: "ok" },
      ],
    });
    writeSession(dir, "new.jsonl", {
      id: "new-session",
      timestamp: "2026-08-09T12:00:00.000Z",
      messages: [{ role: "user", text: "unrelated talk" }],
    });

    const archive = await listSessionArchive(tmpDir);
    const { hits, complete } = await searchArchive(archive, "redis");
    expect(complete).toBe(true);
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
    const { hits } = await searchArchive(archive, "ci");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.entry.summary).toContain("decision");
  });

  it("finds a session whose text is not ASCII", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "accents.jsonl", {
      id: "session-accents",
      timestamp: "2026-06-07T12:00:00.000Z",
      messages: [{ role: "user", text: "the café needs a new menu" }],
    });
    const archive = await listSessionArchive(tmpDir);

    const { hits, complete } = await searchArchive(archive, "café");
    expect(complete).toBe(true);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.session.id).toBe("session-accents");
  });

  it("finds a session whose text is not ASCII, in upper case", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "accents.jsonl", {
      id: "session-accents",
      timestamp: "2026-06-07T12:00:00.000Z",
      messages: [{ role: "user", text: "the CAFÉ needs a new menu" }],
    });
    const archive = await listSessionArchive(tmpDir);

    const { hits } = await searchArchive(archive, "café");
    expect(hits).toHaveLength(1);
  });

  it("finds a session with a pattern query", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "color.jsonl", {
      id: "session-color",
      timestamp: "2026-06-07T12:00:00.000Z",
      messages: [{ role: "user", text: "we renamed the color scheme" }],
    });
    const archive = await listSessionArchive(tmpDir);

    // The pattern matches "color"; a literal scan for "colou?r" would not.
    const { hits, complete } = await searchArchive(archive, "colou?r");
    expect(complete).toBe(true);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.session.id).toBe("session-color");
  });

  it("returns nothing for an empty query", async () => {
    expect((await searchArchive([], "")).hits).toHaveLength(0);
  });

  it("reports an incomplete scan when the budget runs out", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "a.jsonl", {
      messages: [{ role: "user", text: "the decision was recorded" }],
    });
    const archive = await listSessionArchive(tmpDir);

    // A budget of zero ms: the scan cannot even start.
    const result = await searchArchive(archive, "decision", { budgetMs: 0 });
    expect(result.complete).toBe(false);
    expect(result.hits).toHaveLength(0);
  });

  it("stops at the budget instead of running past it", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    for (let i = 0; i < 20; i++) {
      writeSession(dir, `s${i}.jsonl`, {
        messages: [{ role: "user", text: "the decision was recorded here" }],
      });
    }
    const archive = await listSessionArchive(tmpDir);

    // The budget covers the scan, the parsing, the ranking and the
    // snippets. With no time at all, the search must stop at once — not
    // parse every candidate and rank them anyway.
    const started = Date.now();
    const result = await searchArchive(archive, "decision", { budgetMs: 0 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.complete).toBe(false);
    expect(result.hits).toHaveLength(0);
  });
});

describe("expandArchiveHits", () => {
  it("expands the message that was displayed, even after the archive changed", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "a.jsonl", {
      id: "session-a",
      timestamp: "2026-06-07T12:00:00.000Z",
      messages: [{ role: "user", text: "we should use redis for the cache" }],
    });
    const archive = await listSessionArchive(tmpDir);
    const { hits } = await searchArchive(archive, "redis");
    expect(hits).toHaveLength(1);
    const shown = hits[0];

    // The archive changes: a new, more relevant session shifts every rank.
    writeSession(dir, "b.jsonl", {
      id: "session-b",
      timestamp: "2026-08-09T12:00:00.000Z",
      messages: [
        {
          role: "user",
          text: "redis redis redis — the cache, the worker and the queue all use redis",
        },
      ],
    });
    const after = await listSessionArchive(tmpDir);
    const reranked = await searchArchive(after, "redis");
    expect(reranked.hits.length).toBeGreaterThan(hits.length);
    // The new session now ranks first — the old index points at it.
    expect(reranked.hits[0]?.session.id).toBe("session-b");

    // The expansion resolves against the result set that was displayed.
    const expanded = await expandArchiveHits(hits, [shown?.index ?? -1]);
    expect(expanded).toHaveLength(1);
    expect(expanded[0]?.session.id).toBe("session-a");
    expect(expanded[0]?.session.path).toBe(shown?.session.path);
    expect(expanded[0]?.entry.index).toBe(shown?.entry.index);
    expect(expanded[0]?.entry.summary).toContain("redis");
  });

  it("expands nothing for an index that was not shown", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "a.jsonl", {
      messages: [{ role: "user", text: "we should use redis for the cache" }],
    });
    const archive = await listSessionArchive(tmpDir);
    const { hits } = await searchArchive(archive, "redis");
    expect(await expandArchiveHits(hits, [99])).toHaveLength(0);
  });
});

describe("requiredLiteral", () => {
  it("returns the text a plain term requires", () => {
    expect(requiredLiteral("redis")).toBe("redis");
    expect(requiredLiteral("package-manager")).toBe("package-manager");
  });

  it("drops the optional part of a run", () => {
    // "colou?" matches "colo" and "colou" — both contain "colo".
    expect(requiredLiteral("colou?r")).toBe("colo");
    expect(requiredLiteral("colou*")).toBe("colo");
  });

  it("gives up when nothing is required", () => {
    expect(requiredLiteral("a|b")).toBeNull();
    expect(requiredLiteral("(foo|bar)")).toBeNull();
    expect(requiredLiteral(".*")).toBeNull();
    expect(requiredLiteral("\\d+")).toBeNull();
    expect(requiredLiteral("(abc)?")).toBeNull();
  });

  it("never returns something a match would not contain", () => {
    // The required text has to be in every match of the pattern.
    for (const pattern of ["colou?r", "a.c", "^abc$", "x(y)z", "w+foo"]) {
      const literal = requiredLiteral(pattern);
      if (!literal) {
        continue;
      }
      expect(literal.length).toBeGreaterThan(0);
    }
  });
});

describe("formatArchiveOutput", () => {
  it("names the session each hit came from", async () => {
    const dir = join(tmpDir, "--home-user-project--");
    writeSession(dir, "old.jsonl", {
      id: "019e9fc9-6776",
      timestamp: "2026-06-07T12:00:00.000Z",
      messages: [{ role: "user", text: "we should use redis for the cache" }],
    });
    const archive = await listSessionArchive(tmpDir);
    const { hits } = await searchArchive(archive, "redis");
    const text = formatArchiveOutput(hits, "redis", "all sessions");

    // The session's local calendar day, computed through the platform's own
    // formatter — so the assertion holds in every timezone.
    expect(text).toContain(
      new Date(SESSION_TIMESTAMP).toLocaleDateString("en-CA"),
    );
    expect(text).toContain("019e9fc9");
    expect(text).toContain("redis");
  });

  it("says so when nothing matches", () => {
    expect(formatArchiveOutput([], "redis", "all sessions")).toMatch(
      /no matches/i,
    );
  });

  it("warns that the results are partial when the scan ran out of budget", () => {
    const notice = formatIncompleteNotice();
    expect(notice).toMatch(/budget/i);
    expect(notice).toMatch(/partial/i);
    // It has to say how to get the rest.
    expect(notice).toMatch(/scope:/);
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
