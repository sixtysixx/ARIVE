import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { SuggestionIndex } from "../src/core/suggestions.js";
import type { SuggestionRuntime } from "../src/core/suggestions.js";
import { localSpecs, type SuggestionSpec } from "../src/core/suggest.js";
import type { LocalTool } from "../src/core/results.js";
import { createLocalTools } from "../src/local/index.js";
import { defaultConfig } from "../src/core/config.js";
import { ContextCompressor } from "../src/core/compressor.js";
import { MemoryStore } from "../src/local/memory.js";
import { RagStore } from "../src/local/rag/store.js";
import { HookEngine } from "../src/core/hooks.js";

const runtime: SuggestionRuntime = {
  resolveDynamic: () => undefined,
  isAvailable: () => true,
};

function makeIndex(specs: SuggestionSpec[]) {
  const index = new SuggestionIndex();
  index.add(specs);
  return index;
}

describe("suggest index", () => {
  test("duplicate roles throw", () => {
    const index = new SuggestionIndex();
    index.add([{ role: "dup", tool: "dup_tool", useWhen: "first" }]);
    expect(() =>
      index.add([{ role: "dup", tool: "dup_tool", useWhen: "second" }]),
    ).toThrow('Duplicate suggestion role "dup"');
  });

  test("unavailable tools are filtered from forJob", () => {
    const index = makeIndex([
      { role: "a_tool", tool: "a_tool", useWhen: "tool a" },
      { role: "b_tool", tool: "b_tool", useWhen: "tool b" },
    ]);
    const unavailable: SuggestionRuntime = {
      ...runtime,
      isAvailable: (tool) => tool !== "b_tool",
    };
    const entries = index.forJob(undefined, unavailable);
    expect(entries.map((e) => e.tool)).toEqual(["a_tool"]);
  });
  test("dynamic aliases resolve through resolveDynamic", () => {
    const index = makeIndex([
      {
        role: "dap.launch",
        tool: "dap:*",
        useWhen: "launch debugger",
        aliases: ["launch", "attach", "start"],
      },
    ]);
    const resolving: SuggestionRuntime = {
      ...runtime,
      resolveDynamic: (_ns, aliases) =>
        aliases.includes("launch") ? "dap_launch" : undefined,
      isAvailable: () => true,
    };
    expect(index.resolveRole("dap.launch", resolving)).toBe("dap_launch");
  });
  test("dynamic aliases that are all absent resolve to nothing", () => {
    const index = makeIndex([
      { role: "dap.launch", tool: "dap:*", useWhen: "launch debugger" },
    ]);
    const absent: SuggestionRuntime = {
      ...runtime,
      resolveDynamic: () => undefined,
      isAvailable: () => true,
    };
    expect(index.resolveRole("dap.launch", absent)).toBeUndefined();
  });

  test("afterTool returns declared next roles on success", () => {
    const index = makeIndex([
      {
        role: "arive_guard",
        tool: "arive_guard",
        useWhen: "guard",
        next: ["mem.remember"],
      },
      { role: "mem.remember", tool: "mem_remember", useWhen: "remember" },
    ]);
    const out = index.afterTool("arive_guard", true, runtime);
    expect(out.map((s) => s.tool)).toEqual(["mem_remember"]);
  });

  test("afterTool returns onError roles on failure", () => {
    const index = makeIndex([
      {
        role: "get_diagnostics",
        tool: "get_diagnostics",
        useWhen: "diagnostics",
        onError: ["arive_capabilities"],
      },
      {
        role: "arive_capabilities",
        tool: "arive_capabilities",
        useWhen: "capabilities",
      },
    ]);
    const out = index.afterTool("get_diagnostics", false, runtime);
    expect(out.map((s) => s.tool)).toEqual(["arive_capabilities"]);
  });

  test("afterTool defaults to arive_capabilities on error with no onError", () => {
    const index = makeIndex([
      { role: "search_query", tool: "search_query", useWhen: "search" },
      {
        role: "arive_capabilities",
        tool: "arive_capabilities",
        useWhen: "capabilities",
      },
    ]);
    const out = index.afterTool("search_query", false, runtime);
    expect(out.map((s) => s.tool)).toEqual(["arive_capabilities"]);
    expect(out[0].args).toEqual({ job: "search_query" });
  });

  test("afterTool with no next and success returns nothing", () => {
    const index = makeIndex([
      { role: "arive_status", tool: "arive_status", useWhen: "health" },
    ]);
    expect(index.afterTool("arive_status", true, runtime)).toEqual([]);
  });

  test("instructions sorts by role and dedupes by tool", () => {
    const index = makeIndex([
      { role: "z_tool", tool: "shared_tool", useWhen: "z" },
      { role: "a_tool", tool: "shared_tool", useWhen: "a" },
      { role: "m_tool", tool: "m_tool", useWhen: "m" },
    ]);
    const out = index.instructions(runtime);
    expect(out).toContain("m_tool → m");
    expect(out).toContain("shared_tool → a");
    expect(out.indexOf("shared_tool → z")).toBe(-1);
  });
});

describe("every local tool has a suggest spec", () => {
  test("createLocalTools throws on missing suggest", () => {
    const bad = {
      name: "arive_bad",
      description: "no suggest",
      inputSchema: { type: "object", properties: {} },
      handler: () => ({ content: [{ type: "text", text: "{}" }] }),
    } as unknown as LocalTool;
    expect(() => localSpecs([bad])).toThrow(
      'Tool "arive_bad" is missing a suggest spec',
    );
  });

  test("all real local tools have specs", () => {
    const tools = createLocalTools({
      config: defaultConfig(),
      compressor: new ContextCompressor(defaultConfig().compression),
      memory: new MemoryStore(defaultConfig().memory),
      rag: new RagStore(defaultConfig().rag),
      hooks: new HookEngine(defaultConfig().hooks),
    });
    expect(() => localSpecs(tools)).not.toThrow();
    for (const tool of tools) {
      expect(tool.suggest?.useWhen.length).toBeGreaterThan(0);
    }
  });
});

describe("no legacy routing artifacts remain", () => {
  const repoRoot = path.join(import.meta.dir, "..");

  function readRel(rel: string): string {
    return fs.readFileSync(path.join(repoRoot, rel), "utf8");
  }

  test("pipelines/index.ts has no deps.find or literal candidate arrays", () => {
    const src = readRel("src/pipelines/index.ts");
    expect(src).not.toMatch(/\bdeps\.find\b/);
    expect(src).not.toMatch(/candidates:/);
  });

  test("capabilities.ts has no literal tool list", () => {
    const src = readRel("src/local/capabilities.ts");
    expect(src).not.toMatch(/ARIVE_CAPABILITIES/);
    expect(src).not.toMatch(/LSP_LOCAL_TOOLS/);
  });

  test("registry.ts has no hint field", () => {
    const src = readRel("src/core/registry.ts");
    expect(src).not.toMatch(/hint:/);
  });
});
