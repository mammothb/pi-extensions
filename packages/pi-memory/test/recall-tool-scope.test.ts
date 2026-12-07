import { describe, expect, it } from "vitest";
import { registerRecallTool } from "../src/recall-tool";

/**
 * The `mm_recall` tool's scope parameter.
 *
 * The branch axis was split off in Phase 5: `scope:` selects the sessions,
 * `branches:` the branches within them. The old `scope: "lineage"` is still
 * accepted — as the current session — so scripts that predate the split keep
 * working.
 */

function mockPi() {
  const tools = new Map<string, any>();
  const pi = { registerTool: (tool: any) => tools.set(tool.name, tool) } as any;
  registerRecallTool(pi);
  return tools;
}

const ctx = {
  cwd: "/home/user/project",
  sessionManager: {
    getSessionFile: () => undefined,
    getSessionId: () => "test-session",
    getEntries: () => [],
  },
};

async function invoke(name: string, params: unknown) {
  const tool = mockPi().get(name);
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

describe("the scope parameter of mm_recall", () => {
  it("accepts the legacy scope 'lineage'", async () => {
    const result = await invoke("mm_recall", {
      query: "redis",
      scope: "lineage",
    });
    expect(result.text).not.toContain("Unknown scope");
    expect(result.isError).toBe(false);
  });

  it("still rejects an unknown scope", async () => {
    const result = await invoke("mm_recall", {
      query: "redis",
      scope: "bogus",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Unknown scope");
  });

  it("accepts the session scopes", async () => {
    // No query: the scope is parsed before the search starts, so this does
    // not touch the real archive.
    for (const scope of ["session", "project", "all"]) {
      const result = await invoke("mm_recall", { scope });
      expect(result.text).not.toContain("Unknown scope");
    }
  });

  it("refuses to expand without a search to expand", async () => {
    const result = await invoke("mm_recall", {
      query: "redis",
      scope: "all",
      expand: [0],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("no matching search result");
  });
});
