import { describe, expect, test } from "bun:test";
import {
  buildInstructions,
  namespaceOfTool,
  NAMESPACE_INFO,
} from "../src/core/catalog.js";
import type { HooksConfig, Namespace } from "../src/core/config.js";

describe("catalog coverage", () => {
  test("namespaceOfTool resolves prefixes", () => {
    expect(namespaceOfTool("think_reason")).toBe("think");
    expect(namespaceOfTool("mem_store")).toBe("mem");
    expect(namespaceOfTool("lsp_overview")).toBe("lsp");
    expect(namespaceOfTool("arive_guard")).toBeUndefined();
    expect(namespaceOfTool("nope_tool")).toBeUndefined();
  });

  test("NAMESPACE_INFO covers all namespaces", () => {
    const namespaces: Namespace[] = [
      "think",
      "mem",
      "lsp",
      "dap",
      "search",
      "sh",
      "context",
      "rag",
      "lh",
    ];
    for (const ns of namespaces) {
      expect(NAMESPACE_INFO[ns]).toBeDefined();
      expect(typeof NAMESPACE_INFO[ns].summary).toBe("string");
      expect(typeof NAMESPACE_INFO[ns].compressible).toBe("boolean");
    }
  });

  test("buildInstructions renders", () => {
    const hooks: HooksConfig = {
      enabled: true,
      maxScanChars: 200,
      astTimeoutMs: 1000,
      onAstError: "skip",
      guards: [],
      docs: [],
    };
    const instructions = buildInstructions(hooks, [
      { name: "skill_a", description: "a skill" },
    ]);
    expect(typeof instructions).toBe("string");
    expect(instructions.length).toBeGreaterThan(0);
    expect(instructions).toContain("skill_a");
  });

  test("buildInstructions with suggestions index", () => {
    const hooks: HooksConfig = {
      enabled: true,
      maxScanChars: 200,
      astTimeoutMs: 1000,
      onAstError: "skip",
      guards: [],
      docs: [],
    };
    const instructions = buildInstructions(hooks, [], undefined, undefined);
    expect(typeof instructions).toBe("string");
    expect(instructions.length).toBeGreaterThan(0);
  });
});
