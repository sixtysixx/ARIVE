import { describe, expect, test } from "bun:test";
import { createPromptTools } from "../src/local/prompts.js";

describe("prompts coverage", () => {
  test("createPromptTools returns tools", () => {
    const tools = createPromptTools();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools[0].name).toBeDefined();
    expect(tools[0].description).toBeDefined();
  });

  test("prompt tool handler returns content", async () => {
    const tools = createPromptTools();
    const tool = tools[0];
    const result = await tool.handler({});
    expect(result.content).toBeDefined();
    expect(result.content.length).toBeGreaterThan(0);
  });
});

import {
  patternNames,
  readPatternSystem,
  readStrategy,
  listStrategyNames,
  readSuggestSystem,
} from "../src/local/prompts.js";

function textOf(result: { content: unknown[] }): string {
  const block = result.content[0] as { type?: string; text?: string };
  return block.text ?? "";
}

describe("prompts coverage extras", () => {
  test("helpers tolerate missing directories", () => {
    expect(patternNames("/nonexistent-arive-patterns")).toEqual([]);
    expect(readPatternSystem("ai", "/nonexistent-arive-patterns")).toBe("");
    expect(readPatternSystem("bad/name")).toBe("");
    expect(readStrategy("aot", "/nonexistent-arive-strategies")).toBeNull();
    expect(readStrategy("bad name")).toBeNull();
    expect(listStrategyNames("/nonexistent-arive-strategies")).toEqual([]);
    expect(readSuggestSystem("/nonexistent-arive-suggest")).toBeNull();
  });

  test("helpers load real assets", () => {
    expect(patternNames().length).toBeGreaterThan(0);
    expect(readPatternSystem("ai").length).toBeGreaterThan(0);
    expect(readStrategy("aot")?.prompt.length).toBeGreaterThan(0);
    expect(listStrategyNames().length).toBeGreaterThan(0);
    expect(readSuggestSystem()?.length).toBeGreaterThan(0);
  });

  test("list_patterns paginates and searches", async () => {
    const tools = createPromptTools();
    const list = tools.find((t) => t.name === "list_patterns")!;
    const all = textOf(await list.handler({ limit: 3 }));
    expect(all).toContain("shown of");
    const filtered = textOf(await list.handler({ search: "ai", offset: 0 }));
    expect(filtered).toContain("shown of");
  });

  test("render_pattern validates name and reports missing", async () => {
    const tools = createPromptTools();
    const render = tools.find((t) => t.name === "render_pattern")!;
    expect(textOf(await render.handler({}))).toContain("name is required");
    expect(textOf(await render.handler({ name: "nope_missing" }))).toContain(
      "Pattern not found",
    );
    expect(textOf(await render.handler({ name: "ai" })).length).toBeGreaterThan(
      0,
    );
  });

  test("list_strategies returns entries", async () => {
    const tools = createPromptTools();
    const list = tools.find((t) => t.name === "list_strategies")!;
    const out = textOf(await list.handler({}));
    expect(out).toContain("- aot");
  });

  test("apply_strategy validates name and returns prompt", async () => {
    const tools = createPromptTools();
    const apply = tools.find((t) => t.name === "apply_strategy")!;
    expect(textOf(await apply.handler({}))).toContain("name is required");
    expect(textOf(await apply.handler({ name: "missing_strategy" }))).toContain(
      "Strategy not found",
    );
    expect(textOf(await apply.handler({ name: "aot" })).length).toBeGreaterThan(
      0,
    );
  });

  test("suggest_pattern requires a task and returns the meta prompt", async () => {
    const tools = createPromptTools();
    const suggest = tools.find((t) => t.name === "suggest_pattern")!;
    expect(textOf(await suggest.handler({}))).toContain("task is required");
    const out = textOf(await suggest.handler({ task: "write a parser" }));
    expect(out).toContain("# TASK");
    expect(out).toContain("write a parser");
  });
});

describe("prompts coverage extras 2", () => {
  test("suggest_pattern reports a missing system prompt", async () => {
    const tools = createPromptTools({ readSuggestSystem: () => null });
    const suggest = tools.find((t) => t.name === "suggest_pattern")!;
    expect(textOf(await suggest.handler({ task: "x" }))).toContain(
      "suggest_pattern system.md missing",
    );
  });
});
