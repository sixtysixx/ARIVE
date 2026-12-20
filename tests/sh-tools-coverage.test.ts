import { describe, expect, test } from "bun:test";
import { createShTools } from "../src/local/sh/tools.js";
import type { LocalTool } from "../src/core/results.js";

function byName(): Map<string, LocalTool> {
  return new Map(createShTools().map((t) => [t.name, t]));
}

function textOf(result: { content: unknown[] }): string {
  const block = result.content[0] as { type?: string; text?: string };
  return block.text ?? "";
}

describe("sh tools coverage", () => {
  test("sh_run success, failure, and missing cmd", async () => {
    const tools = byName();
    const run = tools.get("sh_run")!;
    const ok = await run.handler({ cmd: "echo hello-tools" });
    expect(ok.isError).toBeUndefined();
    expect(textOf(ok)).toContain("hello-tools");

    const failed = await run.handler({ cmd: "definitely-missing-cmd-xyz" });
    expect(failed.isError).toBe(true);

    const missing = await run.handler({});
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("cmd");
  });

  test("sh_run_batch handles cmds, after_any, empty, and all-failed", async () => {
    const tools = byName();
    const batch = tools.get("sh_run_batch")!;

    const ok = await batch.handler({ cmds: ["echo one", "echo two"] });
    expect(ok.isError).toBeUndefined();
    expect(textOf(ok)).toContain("echo one");

    const dag = await batch.handler({
      jobs: [
        { id: "a", cmd: "echo alpha" },
        { id: "b", cmd: "echo beta", after_any: ["a"] },
      ],
    });
    expect(dag.isError).toBeUndefined();

    const empty = await batch.handler({});
    expect(empty.isError).toBe(true);
    expect(textOf(empty)).toContain("non-empty");

    const allFailed = await batch.handler({
      cmds: ["definitely-missing-cmd-xyz"],
    });
    expect(allFailed.isError).toBe(true);
  });

  test("sh_run_batch surfaces unexpected errors", async () => {
    const tools = byName();
    const batch = tools.get("sh_run_batch")!;
    const throwingArgs = {
      get cmds(): unknown {
        throw new Error("getter boom");
      },
    };
    const out = await batch.handler(throwingArgs as Record<string, unknown>);
    expect(out.isError).toBe(true);
    expect(textOf(out)).toContain("getter boom");
  });

  test("sh_session validates actions and ids", async () => {
    const tools = byName();
    const session = tools.get("sh_session")!;

    const readNoId = await session.handler({ action: "read" });
    expect(readNoId.isError).toBe(true);
    expect(textOf(readNoId)).toContain("requires `id`");

    const readUnknown = await session.handler({
      action: "read",
      id: "missing-session",
    });
    expect(readUnknown.isError).toBe(true);
    expect(textOf(readUnknown)).toContain("unknown session");

    const writeNoId = await session.handler({ action: "write" });
    expect(writeNoId.isError).toBe(true);

    const writeUnknown = await session.handler({
      action: "write",
      id: "missing-session",
      input: "x",
    });
    expect(writeUnknown.isError).toBe(true);

    const killNoId = await session.handler({ action: "kill" });
    expect(killNoId.isError).toBe(true);

    const killUnknown = await session.handler({
      action: "kill",
      id: "missing-session",
    });
    expect(killUnknown.isError).toBe(true);

    const unknownAction = await session.handler({ action: "bogus" });
    expect(unknownAction.isError).toBe(true);
    expect(textOf(unknownAction)).toContain("Unknown sh_session action");

    const startNoCmd = await session.handler({ action: "start" });
    expect(startNoCmd.isError).toBe(true);
  });
});
