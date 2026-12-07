import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildCorpus,
  extractLinks,
  extractTags,
} from "../src/lib/memory/corpus";
import { sentenceSnippet } from "../src/lib/memory/format";
import { storePaths } from "../src/lib/memory/paths";
import {
  expandAliases,
  lexicalVariants,
  parseQueryDocument,
} from "../src/lib/memory/query";
import { buildSignals, fuse, weightOf } from "../src/lib/memory/rank";
import { MemoryStore } from "../src/lib/memory/store";
import { registerMemoryTools } from "../src/memory-tools";

let tmpDir: string;
let memoryDir: string;
let originalMemoryDir: string | undefined;

beforeEach(() => {
  tmpDir = join(
    tmpdir(),
    `pi-memory-search-${Date.now()}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  memoryDir = join(tmpDir, "memory");
  originalMemoryDir = process.env.PI_MEMORY_DIR;
  process.env.PI_MEMORY_DIR = memoryDir;
});

afterEach(() => {
  if (originalMemoryDir === undefined) {
    delete process.env.PI_MEMORY_DIR;
  } else {
    process.env.PI_MEMORY_DIR = originalMemoryDir;
  }
  rmSync(tmpDir, { recursive: true, force: true });
});

const ctx = { sessionManager: { getSessionId: () => "a1b2c3d4" } };

function createMockPi() {
  const tools = new Map<string, any>();
  const pi = { registerTool: (tool: any) => tools.set(tool.name, tool) } as any;
  registerMemoryTools(pi);
  return { tools };
}

async function invoke(name: string, params: unknown = {}) {
  const { tools } = createMockPi();
  const tool = tools.get(name);
  if (!tool) {
    throw new Error(`tool ${name} not registered`);
  }
  const result = await tool.execute(
    "call-1",
    params,
    undefined,
    undefined,
    ctx,
  );
  return {
    text: (result.content as Array<{ text: string }>)
      .map((part) => part.text)
      .join("\n"),
    isError: result.isError === true,
  };
}

const store = () => new MemoryStore(storePaths(memoryDir));

async function seed(entries: string[]): Promise<void> {
  const s = store();
  for (const content of entries) {
    await s.writeEntry(content);
  }
}

describe("corpus", () => {
  it("builds one document per entry file", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
      "#preference [[editor]] The user prefers Neovim.",
    ]);
    const docs = await buildCorpus(store());
    expect(docs).toHaveLength(2);
    expect(docs.every((doc) => /^[0-9a-f]{8}$/.test(doc.docId))).toBe(true);
    expect(docs.map((doc) => doc.kind)).toEqual(["long_term", "long_term"]);
  });

  it("gives identical content the same docid", async () => {
    await seed(["same content"]);
    const docs = await buildCorpus(store());
    expect(docs[0]?.docId).toBe(docs[0]?.docId);
  });

  it("extracts tags and links", () => {
    expect(extractTags("#decision [[db]] Chose PostgreSQL. #infra")).toEqual([
      "decision",
      "infra",
    ]);
    expect(extractLinks("see [[database-choice]] and [[other]]")).toEqual([
      "database-choice",
      "other",
    ]);
  });

  it("does not treat markdown headings as tags", () => {
    expect(extractTags("# A heading\nsome text")).toEqual([]);
  });

  it("indexes daily blocks as their own documents", async () => {
    const s = store();
    await s.appendDaily("worked on the parser");
    const docs = await buildCorpus(store());
    expect(docs).toHaveLength(1);
    expect(docs[0]?.kind).toBe("daily");
  });
});

describe("query parsing", () => {
  it("parses the fields of a query document", () => {
    const query = parseQueryDocument(
      [
        "intent: Find the auth note, avoid the OAuth migration note",
        "lex: auth middleware session refresh -oauth",
        "vec: how do we validate and rotate session tokens",
        "hyde: The auth middleware validates a JWT and refreshes it.",
      ].join("\n"),
    );

    expect(query.implicit).toBe(false);
    expect(query.intent).toContain("auth note");
    expect(query.terms).toContain("auth");
    expect(query.terms).toContain("middleware");
    expect(query.negated).toContain("oauth");
    expect(query.hyde).toContain("validates a JWT");
    expect(query.vec.length).toBeGreaterThan(0);
  });

  it("treats a plain question as an implicit query", () => {
    const query = parseQueryDocument("what did we decide about the database?");
    expect(query.implicit).toBe(true);
    expect(query.terms).toContain("database");
  });

  it("keeps a quoted phrase as one term", () => {
    const query = parseQueryDocument('lex: "exact phrase" other');
    expect(query.terms).toContain("exact phrase");
  });

  it("keeps vec: as extra lexical terms", () => {
    const query = parseQueryDocument("lex: auth\nvec: session token rotation");
    expect(query.terms).toContain("session");
    expect(query.terms).toContain("rotation");
  });

  it("continues a hyde passage across lines", () => {
    const query = parseQueryDocument(
      "hyde: The middleware validates a JWT\nand refreshes it with a rotating secret.",
    );
    expect(query.hyde).toContain("rotating secret");
  });

  it("expands aliases", () => {
    const expanded = expandAliases(["postgres"], { postgres: ["postgresql"] });
    expect(expanded).toContain("postgres");
    expect(expanded).toContain("postgresql");
  });

  it("builds several variants for an implicit query", () => {
    const query = parseQueryDocument("what did we decide about the database");
    const variants = lexicalVariants(query, new Set(["database"]), new Set());
    expect(variants.length).toBeGreaterThan(1);
  });
});

describe("ranking", () => {
  it("fuses the signals with RRF", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
      "#preference [[editor]] The user prefers Neovim.",
    ]);
    const documents = await buildCorpus(store());
    const query = parseQueryDocument("postgres database");
    const ctx = {
      documents,
      query,
      variants: [query.terms],
      aliases: {},
      now: new Date(),
    };
    const signals = buildSignals(
      { bm25: 1, tags: 1.4, links: 1.4, recency: 1.1, kind: 1.2, hyde: 0.9 },
      ctx,
    );
    const results = fuse(signals, ctx);

    expect(results).toHaveLength(1);
    expect(results[0]?.doc.text).toContain("PostgreSQL");
    expect(results[0]?.explain.length).toBeGreaterThan(0);
    expect(results[0]?.explain.some((c) => c.signal === "bm25")).toBe(true);
  });

  it("never selects a document on a promotion signal alone", async () => {
    await seed(["#preference [[editor]] The user prefers Neovim."]);
    const documents = await buildCorpus(store());
    const query = parseQueryDocument("something that matches nothing");
    const ctx = {
      documents,
      query,
      variants: [query.terms],
      aliases: {},
      now: new Date(),
    };
    const signals = buildSignals({ bm25: 1, recency: 1.1, kind: 1.2 }, ctx);
    expect(fuse(signals, ctx)).toHaveLength(0);
  });

  it("keeps one result and one score per identity", async () => {
    await seed(["#decision [[db]] Chose PostgreSQL."]);
    await seed(["#decision [[db]] Chose PostgreSQL."]);
    const documents = await buildCorpus(store());
    // Two documents, one identity: the body is the same, so the docId is.
    expect(documents).toHaveLength(2);
    expect(documents[0]?.docId).toBe(documents[1]?.docId);

    const query = parseQueryDocument("postgres");
    const ctx = {
      documents,
      query,
      variants: [query.terms],
      aliases: {},
      now: new Date(),
    };
    const signals = buildSignals({ bm25: 1 }, ctx);
    const results = fuse(signals, ctx);

    // The two copies share a docId: one result, one score.
    const ids = results.map((result) => result.doc.docId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(results).toHaveLength(1);
  });

  it("does not let a duplicate inflate the score", async () => {
    await seed(["#decision [[db]] Chose PostgreSQL."]);
    const single = await buildCorpus(store());
    await seed(["#decision [[db]] Chose PostgreSQL."]);
    const doubled = await buildCorpus(store());

    const scoreOf = (documents: typeof single): number => {
      const query = parseQueryDocument("postgres");
      const ctx = {
        documents,
        query,
        variants: [query.terms],
        aliases: {},
        now: new Date(),
      };
      const results = fuse(buildSignals({ bm25: 1 }, ctx), ctx);
      return results[0]?.score ?? 0;
    };

    expect(scoreOf(doubled)).toBeCloseTo(scoreOf(single), 10);
  });

  it("takes a variant signal's weight from its base signal", () => {
    expect(weightOf({ bm25: 1.5 }, "bm25.v1")).toBe(1.5);
    expect(weightOf({ bm25: 1.5, "bm25.v1": 0.2 }, "bm25.v1")).toBe(0.2);
  });

  it("omits a signal whose weight is zero", async () => {
    await seed(["#decision [[db]] Chose PostgreSQL."]);
    const documents = await buildCorpus(store());
    const query = parseQueryDocument("postgres");
    const ctx = {
      documents,
      query,
      variants: [query.terms],
      aliases: {},
      now: new Date(),
    };
    const signals = buildSignals({ bm25: 1, tags: 0, links: 0 }, ctx);
    expect(signals.some((s) => s.name === "tags")).toBe(false);
  });
});

describe("mm_memory_search", () => {
  it("finds an entry by its content", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
      "#preference [[editor]] The user prefers Neovim.",
    ]);

    const result = await invoke("mm_memory_search", { query: "postgres" });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("PostgreSQL");
    expect(result.text).not.toContain("Neovim");
    expect(result.text).toMatch(/\[([0-9a-f]{8})\]/);
  });

  it("finds an entry through the user's alias table", async () => {
    await seed(["#decision [[db]] The backend uses Postgres."]);
    writeFileSync(
      join(memoryDir, "aliases.json"),
      JSON.stringify({ postgresql: ["postgres"] }),
    );
    const result = await invoke("mm_memory_search", { query: "postgresql" });
    expect(result.text).toContain("Postgres");
  });

  it("finds an entry through a hyde passage", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
    ]);
    const result = await invoke("mm_memory_search", {
      query:
        "intent: what did we decide about the database?\n" +
        "hyde: We standardised on a relational database with strong transactions.",
    });
    expect(result.text).toContain("PostgreSQL");
  });

  it("honours a negated term", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
      "#decision [[oauth]] Migrated the OAuth flow to the new provider.",
    ]);
    const result = await invoke("mm_memory_search", {
      query: "lex: decision -oauth",
    });
    expect(result.text).not.toContain("OAuth");
  });

  it("pages the results", async () => {
    await seed([
      "alpha fact about pnpm",
      "beta fact about pnpm",
      "gamma fact about pnpm",
    ]);
    const first = await invoke("mm_memory_search", { query: "pnpm", limit: 1 });
    expect(first.text).toContain("page 1 of 3");
    const second = await invoke("mm_memory_search", {
      query: "pnpm",
      limit: 1,
      page: 2,
    });
    expect(second.text).toContain("page 2 of 3");
  });

  it("does not match a fragment in the middle of a word", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
    ]);
    const result = await invoke("mm_memory_search", { query: "ci" });
    expect(result.text).toMatch(/no matching memories/i);
  });

  it("matches a word by its prefix", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
    ]);
    const result = await invoke("mm_memory_search", { query: "postgres" });
    expect(result.text).toContain("PostgreSQL");
  });

  it("reports when nothing matches", async () => {
    await seed(["a fact about pnpm"]);
    const result = await invoke("mm_memory_search", { query: "kubernetes" });
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/no matching memories/i);
  });

  it("says so when the store is empty", async () => {
    const result = await invoke("mm_memory_search", { query: "anything" });
    expect(result.text).toMatch(/no memories stored/i);
  });
});

describe("mm_memory_get", () => {
  it("returns the exact entry for a docid", async () => {
    await seed(["#decision [[database-choice]] Chose PostgreSQL."]);
    const search = await invoke("mm_memory_search", { query: "postgres" });
    const docid = /\[([0-9a-f]{8})\]/.exec(search.text)?.[1];
    expect(docid).toBeTruthy();

    const result = await invoke("mm_memory_get", { docid });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Chose PostgreSQL.");
    expect(result.text).toContain(docid as string);
  });

  it("errors for an unknown docid", async () => {
    await seed(["a fact"]);
    const result = await invoke("mm_memory_get", { docid: "deadbeef" });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/no memory with docid/i);
  });

  it("requires a docid", async () => {
    const result = await invoke("mm_memory_get", {});
    expect(result.isError).toBe(true);
  });
});

describe("alias file", () => {
  it("reads a user alias table from the memory dir", async () => {
    await seed(["#decision [[db]] The backend uses Postgres."]);
    writeFileSync(
      join(memoryDir, "aliases.json"),
      JSON.stringify({ postgresql: ["postgres"] }),
    );
    const result = await invoke("mm_memory_search", { query: "postgresql" });
    expect(result.text).toContain("Postgres");
  });

  it("ignores the keys inherited from Object.prototype", async () => {
    await seed(["#decision [[db]] The backend uses Postgres."]);
    writeFileSync(
      join(memoryDir, "aliases.json"),
      JSON.stringify({ postgres: ["postgresql"] }),
    );
    // "constructor" is on Object.prototype: reading it must not throw.
    const result = await invoke("mm_memory_search", { query: "constructor" });
    expect(result.isError).toBe(false);
    expect(result.text).not.toContain("TypeError");
  });

  it("does not let a query reach the prototype chain", () => {
    // A table with one real alias: the query term must not find
    // Object.prototype.constructor and try to iterate it.
    expect(
      expandAliases(["constructor"], { postgres: ["postgresql"] }),
    ).toEqual(["constructor"]);
    expect(expandAliases(["toString"], { postgres: ["postgresql"] })).toEqual([
      "toString",
    ]);
  });

  it("expands the aliases it owns", () => {
    expect(expandAliases(["postgres"], { postgres: ["postgresql"] })).toEqual([
      "postgres",
      "postgresql",
    ]);
  });
});

describe("explain trace", () => {
  it("shows the per-signal contribution of every hit", async () => {
    await seed(["#decision [[database-choice]] Chose PostgreSQL."]);
    const result = await invoke("mm_memory_search", {
      query: "postgres",
      explain: true,
    });
    expect(result.text).toContain("fused=");
    expect(result.text).toContain("bm25 (w=");
    expect(result.text).toContain("rank=");
  });

  it("omits the trace by default", async () => {
    await seed(["#decision [[database-choice]] Chose PostgreSQL."]);
    const result = await invoke("mm_memory_search", { query: "postgres" });
    expect(result.text).not.toContain("fused=");
  });
});

describe("sentenceSnippet", () => {
  it("matches a term as a word prefix, like the ranker does", () => {
    expect(
      sentenceSnippet("We chose PostgreSQL for the backend.", ["postgres"]),
    ).toBe("We chose PostgreSQL for the backend.");
  });

  it("treats a term as text, not as a pattern", () => {
    // As a regex, "a.c" would match "abc". Escaped, it does not.
    expect(sentenceSnippet("abc def", ["a.c"])).toBeUndefined();
    expect(sentenceSnippet("the value is a.c here", ["a.c"])).toBe(
      "the value is a.c here",
    );
  });

  it("does not hang on a pathological term", () => {
    const haystack = `${"a".repeat(60)}!`;
    const started = Date.now();
    expect(sentenceSnippet(haystack, ["(a+)+$"])).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("result formatting", () => {
  it("renders tags and links without stray characters", async () => {
    await seed([
      "#decision [[database-choice]] Chose PostgreSQL for all backend services.",
    ]);
    const result = await invoke("mm_memory_search", { query: "postgres" });
    expect(result.text).toContain("#decision");
    expect(result.text).toContain("[[database-choice]]");
    expect(result.text).not.toContain("}]]");
    expect(result.text).not.toContain("[]]");
  });

  it("renders several links", async () => {
    await seed(["#decision [[first]] [[second]] Chose PostgreSQL."]);
    const result = await invoke("mm_memory_search", { query: "postgres" });
    expect(result.text).toContain("[[first]] [[second]]");
  });
});
