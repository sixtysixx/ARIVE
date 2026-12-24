import { describe, expect, test } from "bun:test";
import {
  ToolRegistry,
  sanitizeToolName,
  shortToolDescription,
  withCanonicalDescriptionMeta,
} from "../src/core/registry.js";
import type { LocalTool } from "../src/core/results.js";
import type { DownstreamConfig } from "../src/core/config.js";
import { DownstreamClient } from "../src/core/mcp-client.js";

const localTool: LocalTool = {
  name: "arive_local_tool",
  description: "a local tool",
  inputSchema: { type: "object", properties: {} },
  suggest: { useWhen: "test" },
  handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
};

function makeClient(
  overrides: Partial<DownstreamConfig> = {},
): DownstreamClient {
  return new DownstreamClient({
    namespace: "think",
    enabled: false,
    command: "nonexistent",
    args: [],
    env: {},
    compress: true,
    connectTimeoutMs: 10,
    callTimeoutMs: 10,
    ...overrides,
  });
}

describe("registry coverage", () => {
  test("ToolRegistry class exists", () => {
    const registry = new ToolRegistry([], [localTool]);
    expect(registry).toBeDefined();
  });

  test("sanitizeToolName", () => {
    expect(sanitizeToolName("a b-c!")).toBe("a_b-c_");
    expect(sanitizeToolName("clean_name")).toBe("clean_name");
  });

  test("staticListTools returns local tools", () => {
    const registry = new ToolRegistry([], [localTool]);
    const tools = registry.staticListTools();
    expect(tools.some((t) => t.name === "arive_local_tool")).toBe(true);
  });

  test("isAvailable for local tool", () => {
    const registry = new ToolRegistry([], [localTool]);
    expect(registry.isAvailable("arive_local_tool")).toBe(true);
    expect(registry.isAvailable("unknown_tool")).toBe(false);
  });

  test("isCompressible default true", () => {
    const registry = new ToolRegistry([], [localTool]);
    expect(registry.isCompressible("arive_local_tool")).toBe(true);
    expect(registry.isCompressible("unknown")).toBe(true);
  });

  test("toolCount returns zero for empty", () => {
    const registry = new ToolRegistry([], []);
    expect(registry.toolCount("think")).toBe(0);
  });

  test("namespaceSummary returns all namespaces", () => {
    const registry = new ToolRegistry([], [localTool]);
    const summary = registry.namespaceSummary();
    expect(summary.think).toBeDefined();
    expect(summary.think.tools).toBeGreaterThanOrEqual(0);
  });

  test("discoveryState initial", () => {
    const registry = new ToolRegistry([makeClient()], [localTool]);
    const state = registry.discoveryState;
    expect(typeof state.discovered).toBe("boolean");
    expect(typeof state.discovering).toBe("boolean");
  });

  test("registerLocal adds tool", () => {
    const registry = new ToolRegistry([], [localTool]);
    const extra: LocalTool = {
      ...localTool,
      name: "arive_extra_tool",
    };
    registry.registerLocal(extra);
    expect(registry.isAvailable("arive_extra_tool")).toBe(true);
  });

  test("callTool unknown tool returns error", async () => {
    const registry = new ToolRegistry([], [localTool]);
    const result = await registry.callTool("unknown_tool", {});
    expect(result.content[0].type).toBe("text");
  });
});

import type { Tool } from "@modelcontextprotocol/sdk/types.js";

type FakeClient = {
  namespace: string;
  enabled: boolean;
  compress: boolean;
  listTools: () => Promise<Tool[]>;
  setCloseHandler: (fn: () => void) => void;
  status: () => { connected: boolean };
  callTool: (
    name: string,
    args: Record<string, unknown>,
    opts?: unknown,
  ) => Promise<unknown>;
  close: () => Promise<void>;
};

function fakeClient(overrides: Partial<FakeClient> = {}): DownstreamClient {
  const client: FakeClient = {
    namespace: "think",
    enabled: true,
    compress: true,
    listTools: async () => [],
    setCloseHandler: () => {},
    status: () => ({ connected: true }),
    callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
    close: async () => {},
    ...overrides,
  };
  return client as unknown as DownstreamClient;
}

function tool(name: string, extra: Partial<Tool> = {}): Tool {
  return {
    name,
    inputSchema: { type: "object", properties: {} },
    ...extra,
  } as Tool;
}

describe("registry coverage extras", () => {
  test("suggestion getters return index and runtime", () => {
    const registry = new ToolRegistry([], [localTool]);
    expect(registry.suggestions).toBeDefined();
    expect(registry.suggestionRuntime).toBeDefined();
  });

  test("resolveDynamic resolves local aliases and misses", () => {
    const ragTool: LocalTool = { ...localTool, name: "rag_query" };
    const registry = new ToolRegistry([], [ragTool]);
    expect(registry.resolveDynamic("rag", ["query"])).toBe("rag_query");
    expect(registry.resolveDynamic("rag", ["rag_query"])).toBe("rag_query");
    expect(registry.resolveDynamic("rag", ["nope"])).toBeUndefined();
    expect(registry.resolveDynamic("think", ["query"])).toBeUndefined();
  });

  test("isAvailable reflects downstream connection state", async () => {
    let connected = false;
    const client = fakeClient({
      listTools: async () => [tool("foo")],
      status: () => ({ connected }),
    });
    const registry = new ToolRegistry([client], []);
    await registry.refresh();
    expect(registry.isAvailable("think_foo")).toBe(false);
    connected = true;
    expect(registry.isAvailable("think_foo")).toBe(true);
  });

  test("close handler rediscovery failure is logged", async () => {
    let closeHandler: (() => void) | undefined;
    let calls = 0;
    const client = fakeClient({
      setCloseHandler: (fn) => {
        closeHandler = fn;
      },
      listTools: () => {
        calls += 1;
        if (calls > 1) throw new Error("sync boom");
        return Promise.resolve([]);
      },
    });
    const registry = new ToolRegistry([client], []);
    await registry.refresh();
    closeHandler?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBeGreaterThan(1);
  });

  test("listTools survives a rejected refresh", async () => {
    const client = fakeClient({
      listTools: () => {
        throw new Error("sync discovery failure");
      },
    });
    const registry = new ToolRegistry([client], [localTool]);
    const tools = await registry.listTools();
    expect(tools.some((t) => t.name === "arive_local_tool")).toBe(true);
  });

  test("callTool handles broken local and downstream routes", async () => {
    const registry = new ToolRegistry([], [localTool]);
    const routes = (
      registry as unknown as { routes: Map<string, Record<string, unknown>> }
    ).routes;
    routes.set("arive_broken", { kind: "local", namespace: undefined });
    const localResult = await registry.callTool("arive_broken", {});
    expect(localResult.isError).toBe(true);

    routes.set("think_noclient", { kind: "downstream", namespace: "think" });
    const noClient = await registry.callTool("think_noclient", {});
    expect(noClient.isError).toBe(true);

    const failing = fakeClient({
      callTool: async () => {
        throw new Error("downstream exploded");
      },
    });
    routes.set("think_fail", {
      kind: "downstream",
      namespace: "think",
      client: failing,
      remoteName: "fail",
    });
    const failed = await registry.callTool("think_fail", {});
    expect(failed.isError).toBe(true);
    const text = failed.content[0];
    if (text.type === "text")
      expect(text.text).toContain("downstream exploded");
  });

  test("downstream tool descriptions fall back to title and name", async () => {
    const client = fakeClient({
      listTools: async () => [
        tool("bare"),
        tool("titled", { title: "Nice title" }),
        tool("annotated", {
          description: "has desc",
          annotations: { readOnlyHint: true },
        }),
      ],
    });
    const registry = new ToolRegistry([client], []);
    await registry.refresh();
    const tools = registry.staticListTools();
    const bare = tools.find((t) => t.name === "think_bare");
    const titled = tools.find((t) => t.name === "think_titled");
    const annotated = tools.find((t) => t.name === "think_annotated");
    expect(bare?.description).toContain("bare");
    expect(titled?.description).toContain("Nice title");
    expect(annotated?.annotations).toEqual({ readOnlyHint: true });
  });

  test("emitChanged logs when callback throws", () => {
    const registry = new ToolRegistry([], [localTool], () => {
      throw new Error("list_changed boom");
    });
    expect(() =>
      registry.registerLocal({ ...localTool, name: "arive_second" }),
    ).not.toThrow();
  });
});

describe("tool description optimization", () => {
  test("shortToolDescription keeps short text and clips long text under 80 chars", () => {
    expect(shortToolDescription("  short   text  ")).toBe("short text");
    const withSpaces =
      "This is a deliberately long tool description that should be clipped at a word boundary rather than mid-word.";
    const clipped = shortToolDescription(withSpaces);
    expect(clipped.length).toBeLessThan(80);
    expect(clipped.endsWith("…")).toBe(true);
    expect(withSpaces.startsWith(clipped.slice(0, -1))).toBe(true);

    const noSpaces = "x".repeat(120);
    const hard = shortToolDescription(noSpaces);
    expect(hard.length).toBe(79);
    expect(hard.endsWith("…")).toBe(true);
  });

  test("withCanonicalDescriptionMeta merges existing metadata", () => {
    expect(withCanonicalDescriptionMeta(undefined, "canon")).toEqual({
      arive: { description: "canon" },
    });
    expect(
      withCanonicalDescriptionMeta(
        { other: 1, arive: { suggest: [] } },
        "canon",
      ),
    ).toEqual({
      other: 1,
      arive: { suggest: [], description: "canon" },
    });
    expect(
      withCanonicalDescriptionMeta({ arive: "not-an-object" }, "canon"),
    ).toEqual({ arive: { description: "canon" } });
  });

  test("local tools keep the canonical description in _meta", () => {
    const canonical =
      "A very long canonical description for the local tool that exceeds the eighty character budget by a wide margin.";
    const registry = new ToolRegistry(
      [],
      [
        {
          ...localTool,
          description: "Short local description.",
          canonicalDescription: canonical,
        },
      ],
    );
    const listed = registry.staticListTools();
    const tool = listed.find((t) => t.name === "arive_local_tool")!;
    expect(tool.description).toBe("Short local description.");
    expect(tool._meta).toEqual({ arive: { description: canonical } });
  });

  test("local tools without a canonical description omit _meta", () => {
    const registry = new ToolRegistry([], [localTool]);
    const tool = registry
      .staticListTools()
      .find((t) => t.name === "arive_local_tool")!;
    expect(tool._meta).toBeUndefined();
  });

  test("downstream descriptions are clipped with the canonical text in _meta", async () => {
    const longDesc =
      "This downstream tool does a great many things including thing one, thing two, and thing three with extensive detail.";
    const client = fakeClient({
      listTools: async () => [
        tool("long", {
          description: longDesc,
          _meta: { keep: true, arive: { existing: "yes" } },
        }),
        tool("short", { description: "Short remote description." }),
      ],
    });
    const registry = new ToolRegistry([client], []);
    await registry.refresh();
    const tools = registry.staticListTools();
    const long = tools.find((t) => t.name === "think_long")!;
    expect(long.description!.length).toBeLessThan(80);
    expect(long.description!.endsWith("…")).toBe(true);
    expect(long._meta).toEqual({
      keep: true,
      arive: {
        existing: "yes",
        description: `[THINK] ${longDesc}`,
      },
    });
    const short = tools.find((t) => t.name === "think_short")!;
    expect(short.description).toBe("[THINK] Short remote description.");
    expect(short._meta).toBeUndefined();
  });
});
