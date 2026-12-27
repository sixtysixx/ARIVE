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

  test("sh_run background_on_timeout adopts the process into a session", async () => {
    const tools = byName();
    const run = tools.get("sh_run")!;
    const res = await run.handler({
      cmd: `${process.execPath} -e "setTimeout(() => {}, 3000)"`,
      timeout_ms: 50,
      background_on_timeout: true,
    });
    expect(res.isError).toBeUndefined();
    const text = textOf(res);
    expect(text).toContain("background session");
    const idMatch = /background session (sh-\d+)/.exec(text);
    expect(idMatch).not.toBeNull();
    const { shSessions } = await import("../src/local/sh/session.js");
    expect(shSessions.kill(idMatch![1]!)).toContain("terminated");
  });

  test("sh_run background_on_timeout is ignored for compound commands", async () => {
    const tools = byName();
    const run = tools.get("sh_run")!;
    const res = await run.handler({
      cmd: `echo one && ${process.execPath} -e "setTimeout(() => {}, 3000)"`,
      timeout_ms: 50,
      background_on_timeout: true,
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("timed out");
    expect(textOf(res)).not.toContain("background session");
  });

  test("sh_session list reports live sessions", async () => {
    const tools = byName();
    const session = tools.get("sh_session")!;
    const startRes = await session.handler({
      action: "start",
      cmd: `${process.execPath} -e "setTimeout(() => {}, 2000)"`,
    });
    const startText = textOf(startRes);
    expect(startText).toContain("started");
    const idMatch = /session (sh-\d+) started/.exec(startText);
    expect(idMatch).not.toBeNull();
    const listRes = await session.handler({ action: "list" });
    expect(textOf(listRes)).toContain(`${idMatch![1]}  running`);
    const killRes = await session.handler({
      action: "kill",
      id: idMatch![1]!,
    });
    expect(textOf(killRes)).toContain("terminated");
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
