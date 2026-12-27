import { describe, expect, test } from "bun:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { HookEngine, blockedResult } from "../src/core/hooks.js";
import type { HooksConfig } from "../src/core/config.js";
import { runCommand } from "../src/core/exec.js";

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

describe("hooks coverage", () => {
  test("HookEngine construct and describe", () => {
    const hooks = new HookEngine(makeHooksConfig());
    expect(hooks.enabled).toBe(true);
    expect(hooks.describe()).toEqual([]);
  });

  test("HookEngine disabled returns empty outcome", async () => {
    const hooks = new HookEngine(makeHooksConfig({ enabled: false }));
    const outcome = await hooks.checkCall("tool", {});
    expect(outcome.blocked).toBe(false);
    expect(outcome.violations).toEqual([]);
  });

  test("checkCall with regex guard matches", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "no-secret",
            scope: "args",
            action: "block",
            condition: "password",
            guidance: "no passwords",
          },
        ],
      }),
    );
    const outcome = await hooks.checkCall("tool", { password: "s3cret" });
    expect(outcome.blocked).toBe(true);
    expect(outcome.violations[0].rule).toBe("no-secret");
  });

  test("checkCall with regex guard no match", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "no-secret",
            scope: "args",
            action: "block",
            condition: "password",
            guidance: "no passwords",
          },
        ],
      }),
    );
    const outcome = await hooks.checkCall("tool", { name: "alice" });
    expect(outcome.blocked).toBe(false);
    expect(outcome.violations).toEqual([]);
  });

  test("checkText with regex guard matches", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "no-secret",
            scope: "text",
            action: "warn",
            condition: "password",
            guidance: "no passwords",
          },
        ],
      }),
    );
    const outcome = await hooks.checkText("my password is x");
    expect(outcome.violations.length).toBeGreaterThan(0);
  });

  test("checkText tool filter", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "no-secret",
            scope: "text",
            action: "block",
            condition: "password",
            guidance: "no passwords",
            tool: "edit_tool",
          },
        ],
      }),
    );
    const outcome = await hooks.checkText("password", "other_tool");
    expect(outcome.blocked).toBe(false);
  });

  test("annotate adds warn blocks", () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "warn-rule",
            scope: "text",
            action: "warn",
            condition: "todo",
            guidance: "fixme",
            tool: "edit_tool",
          },
        ],
      }),
    );
    const result: CallToolResult = {
      content: [{ type: "text", text: "result" }],
      isError: false,
    };
    const outcome = {
      violations: [
        {
          rule: "warn-rule",
          action: "warn" as const,
          kind: "violation" as const,
          guidance: "fixme",
          match: "todo",
        },
      ],
      degraded: [],
      blocked: false,
      scannedChars: 0,
    };
    const out = hooks.annotate("tool", result, outcome);
    expect(out.content.length).toBeGreaterThan(1);
  });

  test("annotate disabled returns result unchanged", () => {
    const hooks = new HookEngine(makeHooksConfig({ enabled: false }));
    const result: CallToolResult = {
      content: [{ type: "text", text: "result" }],
      isError: false,
    };
    const out = hooks.annotate("tool", result);
    expect(out).toBe(result);
  });

  test("stats returns counts", () => {
    const hooks = new HookEngine(makeHooksConfig());
    const s = hooks.stats();
    expect(s.enabled).toBe(true);
    expect(s.checks).toBe(0);
    expect(s.blocked).toBe(0);
  });

  test("blockedResult returns CallToolResult", () => {
    const outcome = {
      violations: [],
      blocked: true,
      degraded: [],
      scannedChars: 0,
    };
    const result = blockedResult(outcome);
    expect(result.isError).toBe(true);
    expect(result.content[0].type).toBe("text");
  });

  test("checkCall with astCondition uses runCommand", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        guards: [
          {
            id: "ast-rule",
            scope: "args",
            action: "block",
            astCondition: {
              pattern: "foo",
              lang: "typescript",
              selector: "",
              strictness: "ast",
            },
            guidance: "ast match",
          },
        ],
      }),
      { run: runCommand },
    );
    const outcome = await hooks.checkCall("tool", { x: "foo" });
    expect(outcome.scannedChars).toBeGreaterThan(0);
  });
});

import type { ExecResult } from "../src/core/exec.js";
import type { GuardRuleConfig } from "../src/core/config.js";

function fakeRun(partial: Partial<ExecResult>): typeof runCommand {
  return async () =>
    ({
      code: 0,
      stdout: "",
      stderr: "",
      truncated: false,
      signal: null,
      outcome: "exited",
      ...partial,
    }) as ExecResult;
}

function astConfig(): HooksConfig {
  return makeHooksConfig({
    guards: [
      {
        id: "ast-rule",
        scope: "args",
        action: "block",
        astCondition: { pattern: "foo", lang: "typescript" },
        guidance: "ast match",
      },
    ],
  });
}

describe("hooks coverage extras", () => {
  test("invalid JSON from ast-grep is reported as failed", async () => {
    const hooks = new HookEngine(astConfig(), {
      run: fakeRun({
        code: 0,
        stdout: "not json",
        stderr: "Error: bad output",
      }),
    });
    const outcome = await hooks.checkCall("tool", { x: "foo" });
    expect(outcome.degraded.length).toBeGreaterThan(0);
    expect(outcome.degraded[0]).toContain("ast-grep failed");
  });

  test("ast-grep pattern warning is reported as failed", async () => {
    const hooks = new HookEngine(astConfig(), {
      run: fakeRun({
        code: 0,
        stdout: "[]",
        stderr: "Warning: pattern contains ERROR node",
      }),
    });
    const outcome = await hooks.checkCall("tool", { x: "foo" });
    expect(outcome.degraded.length).toBeGreaterThan(0);
  });

  test("ast-grep non-zero non-one exit is reported as failed", async () => {
    const hooks = new HookEngine(astConfig(), {
      run: fakeRun({ code: 2, stdout: "", stderr: "Error: crashed" }),
    });
    const outcome = await hooks.checkCall("tool", { x: "foo" });
    expect(outcome.degraded[0]).toContain("crashed");
  });

  test("ast-grep timeout is reported", async () => {
    const hooks = new HookEngine(astConfig(), {
      run: fakeRun({ outcome: "timeout", code: null }),
    });
    const outcome = await hooks.checkCall("tool", { x: "foo" });
    expect(outcome.degraded[0]).toContain("timed out");
  });

  test("onAstError=block fails closed with an unevaluated violation", async () => {
    const hooks = new HookEngine(
      makeHooksConfig({
        onAstError: "block",
        guards: [
          {
            id: "ast-rule",
            scope: "args",
            action: "block",
            astCondition: { pattern: "foo", lang: "typescript" },
            guidance: "ast match",
          },
        ],
      }),
      { run: fakeRun({ code: 2, stdout: "", stderr: "Error: crashed" }) },
    );
    const outcome = await hooks.checkCall("tool", { x: "foo" });
    expect(outcome.blocked).toBe(true);
    expect(outcome.violations[0]!.kind).toBe("unevaluated");
    expect(outcome.violations[0]!.guidance).toContain("could not be evaluated");
    expect(hooks.stats().unevaluated).toBe(1);
  });

  test("ast-grep spawn error is reported as missing", async () => {
    const hooks = new HookEngine(astConfig(), {
      run: fakeRun({ outcome: "spawnError", code: null }),
    });
    const outcome = await hooks.checkCall("tool", { x: "foo" });
    expect(outcome.degraded[0]).toContain("not runnable");
  });

  test("more than 50 string arguments degrades", async () => {
    const args: Record<string, string> = {};
    for (let i = 0; i < 60; i += 1) args[`k${i}`] = `value${i}`;
    const hooks = new HookEngine(astConfig(), {
      run: fakeRun({ code: 1, stdout: "[]" }),
    });
    const outcome = await hooks.checkCall("tool", args);
    expect(outcome.degraded.some((d) => d.includes("more than 50"))).toBe(true);
  });

  test("astReason default branch", () => {
    const hooks = new HookEngine(astConfig());
    const rule: GuardRuleConfig = {
      id: "ast-rule",
      scope: "args",
      action: "block",
      astCondition: { pattern: "foo", lang: "typescript" },
      guidance: "ast match",
    };
    const reason = (
      hooks as unknown as {
        astReason: (
          r: GuardRuleConfig,
          e: { kind: "ok"; matched: boolean },
        ) => string;
      }
    ).astReason(rule, { kind: "ok", matched: true });
    expect(reason).toContain("could not evaluate");
  });
});
