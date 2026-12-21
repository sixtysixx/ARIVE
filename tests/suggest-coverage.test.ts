import { describe, expect, test } from "bun:test";
import { localSpec, localSpecs, SuggestionIndex } from "../src/core/suggest.js";
import type { SuggestionSpec } from "../src/core/suggest.js";
import type { LocalTool } from "../src/core/results.js";
import type { SuggestionRuntime } from "../src/core/suggestions.js";

const tool: LocalTool = {
  name: "arive_test_tool",
  description: "a test tool",
  inputSchema: { type: "object", properties: {} },
  suggest: { useWhen: "testing", next: ["arive_capabilities"] },
  handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
};

const runtime: SuggestionRuntime = {
  resolveDynamic: () => undefined,
  isAvailable: () => true,
};

describe("suggest coverage", () => {
  test("localSpec derives spec from tool", () => {
    const spec = localSpec(tool);
    expect(spec.role).toBe("arive_test_tool");
    expect(spec.tool).toBe("arive_test_tool");
    expect(spec.useWhen).toBe("testing");
    expect(spec.next).toEqual(["arive_capabilities"]);
  });

  test("localSpecs maps tools", () => {
    const specs = localSpecs([tool, tool]);
    expect(specs).toHaveLength(2);
    expect(specs[0].role).toBe("arive_test_tool");
  });

  test("SuggestionIndex add and forJob matches role needle", () => {
    const index = new SuggestionIndex();
    const specs: SuggestionSpec[] = [
      { role: "role.a", tool: "tool.a", useWhen: "when a", next: ["role.b"] },
      { role: "role.b", tool: "tool.b", useWhen: "when b" },
    ];
    index.add(specs);
    const result = index.forJob("role.a", runtime);
    expect(result.some((s) => s.tool === "tool.a")).toBe(true);
  });

  test("SuggestionIndex forJob matches useWhen needle", () => {
    const index = new SuggestionIndex();
    const specs: SuggestionSpec[] = [
      { role: "role.a", tool: "tool.a", useWhen: "when a", next: ["role.b"] },
      { role: "role.b", tool: "tool.b", useWhen: "when b" },
    ];
    index.add(specs);
    const result = index.forJob("when b", runtime);
    expect(result.some((s) => s.tool === "tool.b")).toBe(true);
  });

  test("SuggestionIndex dedupes by tool", () => {
    const index = new SuggestionIndex();
    const specs: SuggestionSpec[] = [
      { role: "role.a", tool: "tool.x", useWhen: "when a" },
      { role: "role.b", tool: "tool.x", useWhen: "when b" },
    ];
    index.add(specs);
    const result = index.forJob("role.a", runtime);
    const tools = result.map((s) => s.tool);
    expect(tools.filter((t) => t === "tool.x")).toHaveLength(1);
  });

  test("SuggestionIndex afterTool success", () => {
    const index = new SuggestionIndex();
    const specs: SuggestionSpec[] = [
      { role: "role.a", tool: "tool.a", useWhen: "when a", next: ["role.b"] },
      { role: "role.b", tool: "tool.b", useWhen: "when b" },
    ];
    index.add(specs);
    const result = index.afterTool("role.a", true, runtime);
    expect(result.some((s) => s.tool === "tool.b")).toBe(true);
  });

  test("SuggestionIndex afterTool failure uses onError", () => {
    const index = new SuggestionIndex();
    const specs: SuggestionSpec[] = [
      {
        role: "role.a",
        tool: "tool.a",
        useWhen: "when a",
        onError: ["role.b"],
      },
      { role: "role.b", tool: "tool.b", useWhen: "when b" },
    ];
    index.add(specs);
    const result = index.afterTool("role.a", false, runtime);
    expect(result.some((s) => s.tool === "tool.b")).toBe(true);
  });

  test("SuggestionIndex afterTool defaults to arive_capabilities", () => {
    const index = new SuggestionIndex();
    const specs: SuggestionSpec[] = [
      { role: "role.a", tool: "tool.a", useWhen: "when a" },
    ];
    index.add(specs);
    const result = index.afterTool("role.a", false, runtime);
    expect(result.some((s) => s.tool === "arive_capabilities")).toBe(true);
  });
});
