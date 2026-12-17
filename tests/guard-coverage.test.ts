import { describe, expect, test } from "bun:test";
import { HookEngine } from "../src/core/hooks.js";
import { createGuardTools } from "../src/local/guard.js";
import type { HooksConfig } from "../src/core/config.js";

function makeHooksConfig(overrides: Partial<HooksConfig> = {}): HooksConfig {
  return {
    enabled: true,
    maxScanChars: 200,
    astTimeoutMs: 1000,
    onAstError: "skip",
    guards: [],
    docs: [],
    ...overrides,
  };
}

describe("guard coverage", () => {
  test("createGuardTools returns arive_guard tool", () => {
    const hooks = new HookEngine(makeHooksConfig());
    const tools = createGuardTools(hooks);
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe("arive_guard");
    expect(tools[0].compressible).toBe(false);
  });

  test("arive_guard handler checks text", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "no-secret",
            scope: "text",
            action: "block",
            condition: "password",
            guidance: "no passwords",
          },
        ],
      }),
    );
    const tools = createGuardTools(hooks);
    const result = await tools[0].handler({ text: "my password is x" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text block");
    const parsed = JSON.parse(text.text);
    expect(parsed.blocked).toBe(true);
    expect(parsed.abort).toBe(true);
  });

  test("arive_guard handler with includeRules", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "no-secret",
            scope: "text",
            action: "block",
            condition: "password",
            guidance: "no passwords",
          },
        ],
      }),
    );
    const tools = createGuardTools(hooks);
    const result = await tools[0].handler({
      text: "hello",
      includeRules: true,
    });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text block");
    const parsed = JSON.parse(text.text);
    expect(parsed.rules).toHaveLength(1);
  });

  test("arive_guard handler no match", async () => {
    const hooks = new HookEngine(makeHooksConfig());
    const tools = createGuardTools(hooks);
    const result = await tools[0].handler({ text: "hello world" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text block");
    const parsed = JSON.parse(text.text);
    expect(parsed.blocked).toBe(false);
    expect(parsed.abort).toBe(false);
  });
});
