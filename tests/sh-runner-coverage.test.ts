import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import {
  ORPHAN_PIPE_DRAIN_MS,
  runExternalProcess,
} from "../src/local/sh/runner.js";

interface FakeChildOptions {
  killThrows?: boolean;
  destroyThrows?: boolean;
}

function fakeSpawn(opts: FakeChildOptions = {}): {
  spawnFn: typeof import("node:child_process").spawn;
  child: EventEmitter & {
    stdout: EventEmitter & { destroy: () => void };
    stderr: EventEmitter & { destroy: () => void };
    stdin: EventEmitter & { end: (...args: unknown[]) => void };
    kill: (signal?: string) => void;
    stdinEndCalls: unknown[][];
    killed: string[];
  };
} {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter & { destroy: () => void };
    stderr: EventEmitter & { destroy: () => void };
    stdin: EventEmitter & { end: (...args: unknown[]) => void };
    kill: (signal?: string) => void;
    stdinEndCalls: unknown[][];
    killed: string[];
  };
  child.stdinEndCalls = [];
  child.killed = [];
  child.stdout = new EventEmitter() as EventEmitter & { destroy: () => void };
  child.stderr = new EventEmitter() as EventEmitter & { destroy: () => void };
  child.stdin = new EventEmitter() as EventEmitter & {
    end: (...args: unknown[]) => void;
  };
  child.stdin.end = (...args: unknown[]) => {
    child.stdinEndCalls.push(args);
  };
  child.stdout.destroy = () => {
    if (opts.destroyThrows) throw new Error("destroy failed");
  };
  child.stderr.destroy = () => {};
  child.kill = (signal?: string) => {
    child.killed.push(signal ?? "default");
    if (opts.killThrows) throw new Error("kill failed");
  };
  const spawnFn = (() =>
    child) as unknown as typeof import("node:child_process").spawn;
  return { spawnFn, child };
}

describe("sh runner coverage", () => {
  test("collects stdout and stderr and resolves on close", async () => {
    const { spawnFn, child } = fakeSpawn();
    const pending = runExternalProcess(
      "cmd",
      [],
      { cwd: process.cwd() },
      spawnFn,
    );
    child.stdout.emit("data", Buffer.from("out"));
    child.stderr.emit("data", Buffer.from("err"));
    child.emit("close", 0);
    const result = await pending;
    expect(result.stdout).toBe("out");
    expect(result.stderr).toBe("err");
    expect(result.exitCode).toBe(0);
    expect(ORPHAN_PIPE_DRAIN_MS).toBeGreaterThan(0);
  });

  test("passes stdin when provided", async () => {
    const { spawnFn, child } = fakeSpawn();
    const pending = runExternalProcess(
      "cmd",
      [],
      { cwd: process.cwd(), stdin: "input" },
      spawnFn,
    );
    expect(child.stdinEndCalls[0]).toEqual(["input", "utf8"]);
    child.emit("close", 0);
    await pending;

    const second = fakeSpawn();
    const pending2 = runExternalProcess(
      "cmd",
      [],
      { cwd: process.cwd() },
      second.spawnFn,
    );
    expect(second.child.stdinEndCalls.length).toBe(1);
    second.child.emit("close", 0);
    await pending2;
  });

  test("spawn errors resolve with code 127", async () => {
    const { spawnFn, child } = fakeSpawn();
    const pending = runExternalProcess(
      "cmd",
      [],
      { cwd: process.cwd() },
      spawnFn,
    );
    child.emit("error", new Error("ENOENT"));
    const result = await pending;
    expect(result.exitCode).toBe(127);
    expect(result.stderr).toContain("spawn error");
  });

  test("timeouts kill the child and resolve 124", async () => {
    const { spawnFn, child } = fakeSpawn({
      killThrows: true,
      destroyThrows: true,
    });
    const result = await runExternalProcess(
      "cmd",
      [],
      { cwd: process.cwd(), timeoutMs: 15 },
      spawnFn,
    );
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
    expect(child.killed).toContain("SIGKILL");
  });

  test("orphaned pipes are drained after exit", async () => {
    const { spawnFn, child } = fakeSpawn();
    const pending = runExternalProcess(
      "cmd",
      [],
      { cwd: process.cwd(), orphanDrainMs: 10 },
      spawnFn,
    );
    child.emit("exit", 7);
    const result = await pending;
    expect(result.exitCode).toBe(7);
    expect(result.reapedHelpers).toBe(1);
  });

  test("onTimeout adopting the child resolves with backgroundedAs and no kill", async () => {
    const { spawnFn, child } = fakeSpawn();
    const pending = runExternalProcess(
      "cmd",
      [],
      {
        cwd: process.cwd(),
        timeoutMs: 15,
        onTimeout: () => "sh-42",
      },
      spawnFn,
    );
    child.stdout.emit("data", Buffer.from("partial"));
    const result = await pending;
    expect(result.backgroundedAs).toBe("sh-42");
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("partial");
    expect(child.killed).toHaveLength(0);
  });

  test("onTimeout returning null falls back to killing the child", async () => {
    const { spawnFn, child } = fakeSpawn();
    const pending = runExternalProcess(
      "cmd",
      [],
      {
        cwd: process.cwd(),
        timeoutMs: 15,
        onTimeout: () => null,
      },
      spawnFn,
    );
    const result = await pending;
    expect(result.backgroundedAs).toBeUndefined();
    expect(result.exitCode).toBe(124);
    expect(child.killed).toContain("SIGKILL");
  });

  test("onTimeout throwing falls back to killing the child", async () => {
    const { spawnFn, child } = fakeSpawn();
    const pending = runExternalProcess(
      "cmd",
      [],
      {
        cwd: process.cwd(),
        timeoutMs: 15,
        onTimeout: () => {
          throw new Error("watcher failed");
        },
      },
      spawnFn,
    );
    const result = await pending;
    expect(result.backgroundedAs).toBeUndefined();
    expect(result.exitCode).toBe(124);
    expect(child.killed).toContain("SIGKILL");
  });

  test("real child process captures output", async () => {
    const result = await runExternalProcess(
      process.execPath,
      ["-e", 'console.log("hi"); console.error("oops");'],
      { cwd: process.cwd() },
    );
    expect(result.stdout).toContain("hi");
    expect(result.stderr).toContain("oops");
    expect(result.exitCode).toBe(0);
  });
});
