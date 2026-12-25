import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import {
  ShSessionManager,
  waitTimeoutCapMs,
} from "../src/local/sh/session.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "arive-shsession-"));
}

describe("sh session coverage", () => {
  test("start waits for regex output and drains it", async () => {
    const manager = new ShSessionManager();
    const out = await manager.start({
      cmd: `"${process.execPath}" -e "console.log('ready-now')"`,
      waitFor: "ready-now",
      timeoutMs: 5000,
    });
    expect(out).toContain("session sh-1 started");
    expect(out).toContain("ready-now");
    manager.killAll();
  });

  test("start without waitFor uses a short settle delay", async () => {
    const manager = new ShSessionManager();
    const out = await manager.start({
      cmd: `"${process.execPath}" -e "setTimeout(() => {}, 2000)"`,
    });
    expect(out).toContain("started");
    const id = /session (sh-\d+)/.exec(out)?.[1] as string;
    const status = await manager.read(id);
    expect(status).toContain("[running]");
    const waited = await manager.read(id, 10);
    expect(waited).toContain("[running]");
    expect(manager.kill(id)).toContain("terminated");
  });

  test("read and write against running and exited sessions", async () => {
    const manager = new ShSessionManager();
    const out = await manager.start({
      cmd: `"${process.execPath}" -e "process.stdin.on('data', d => process.stdout.write('got:' + d))"`,
      timeoutMs: 2000,
    });
    const id = /session (sh-\d+)/.exec(out)?.[1] as string;
    const written = await manager.write(id, "ping\n", 200, "got:ping", 5000);
    expect(written).toContain("got:ping");
    manager.kill(id);

    const quick = await manager.start({
      cmd: `"${process.execPath}" -e "process.exit(0)"`,
      timeoutMs: 2000,
    });
    const quickId = /session (sh-\d+)/.exec(quick)?.[1] as string;
    let readOut = "";
    const exitDeadline = Date.now() + 5000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 25));
      readOut = await manager.read(quickId);
    } while (!readOut.includes("[exited") && Date.now() < exitDeadline);
    expect(readOut).toContain("[exited");
    await expect(manager.write(quickId, "x")).rejects.toThrow(/already exited/);
  });

  test("unknown session ids throw", async () => {
    const manager = new ShSessionManager();
    await expect(manager.read("nope")).rejects.toThrow(/unknown session/);
    await expect(manager.write("nope", "x")).rejects.toThrow(/unknown session/);
    expect(() => manager.kill("nope")).toThrow(/unknown session/);
  });

  test("invalid wait_for specs throw", async () => {
    const manager = new ShSessionManager();
    await expect(
      manager.start({ cmd: "echo hi", waitFor: "port:0", timeoutMs: 100 }),
    ).rejects.toThrow(/invalid wait_for port/);
    await expect(
      manager.start({ cmd: "echo hi", waitFor: "[", timeoutMs: 100 }),
    ).rejects.toThrow(/invalid wait_for regex/);
  });

  test("rejects a cwd that is not a directory", async () => {
    const manager = new ShSessionManager();
    const dir = tempDir();
    const file = path.join(dir, "notdir");
    fs.writeFileSync(file, "x");
    await expect(manager.start({ cmd: "echo hi", cwd: file })).rejects.toThrow(
      /not an existing directory/,
    );
  });

  test("wait_for timeout and early exit report errors", async () => {
    const manager = new ShSessionManager();
    await expect(
      manager.start({
        cmd: `"${process.execPath}" -e "process.exit(0)"`,
        waitFor: "never-matches",
        timeoutMs: 3000,
      }),
    ).rejects.toThrow(/exited .* before wait_for matched/);

    await expect(
      manager.start({
        cmd: `"${process.execPath}" -e "setTimeout(() => {}, 5000)"`,
        waitFor: "never-matches",
        timeoutMs: 150,
      }),
    ).rejects.toThrow(/timed out after 150ms.*session keeps running/);
    manager.killAll();
  });

  test("wait_for port succeeds against a listening socket", async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const manager = new ShSessionManager();
      const out = await manager.start({
        cmd: `"${process.execPath}" -e "setTimeout(() => {}, 2000)"`,
        waitFor: `port:${port}`,
        timeoutMs: 3000,
      });
      expect(out).toContain("started");
      manager.killAll();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("wait_for port times out on a closed port", async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const manager = new ShSessionManager();
    await expect(
      manager.start({
        cmd: `"${process.execPath}" -e "setTimeout(() => {}, 2000)"`,
        waitFor: `port:${port}`,
        timeoutMs: 200,
      }),
    ).rejects.toThrow(/timed out after 200ms/);
    manager.killAll();
  });

  test("kill tolerates a throwing process handle", () => {
    const manager = new ShSessionManager();
    const sessions = (
      manager as unknown as {
        sessions: Map<
          string,
          {
            id: string;
            proc: {
              stdout: { destroy: () => void };
              stderr: { destroy: () => void };
              stdin: { destroy: () => void };
              kill: () => void;
            };
            buf: string;
            exited: boolean;
            exitCode: number | null;
          }
        >;
      }
    ).sessions;
    const thrower = () => {
      throw new Error("dead");
    };
    sessions.set("sh-fake", {
      id: "sh-fake",
      proc: {
        stdout: { destroy: thrower },
        stderr: { destroy: thrower },
        stdin: { destroy: thrower },
        kill: thrower,
      },
      buf: "",
      exited: true,
      exitCode: 1,
    });
    expect(manager.kill("sh-fake")).toContain("terminated");
  });
});

describe("sh session coverage extras", () => {
  test("list reports session states", async () => {
    const manager = new ShSessionManager();
    expect(manager.list()).toBe("no active sessions");
    const quick = await manager.start({
      cmd: `"${process.execPath}" -e "process.exit(0)"`,
      timeoutMs: 2000,
    });
    const quickId = /session (sh-\d+)/.exec(quick)?.[1] as string;
    const slow = await manager.start({
      cmd: `"${process.execPath}" -e "setTimeout(() => {}, 2000)"`,
      timeoutMs: 2000,
    });
    const slowId = /session (sh-\d+)/.exec(slow)?.[1] as string;
    expect(manager.list()).toContain(`${slowId}  running`);
    const deadline = Date.now() + 3000;
    let listing = manager.list();
    while (
      !listing.includes(`${quickId}  exited`) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      listing = manager.list();
    }
    expect(listing).toContain(`${quickId}  exited`);
    expect(listing).toContain("pid");
    expect(listing).toContain("buf");
    manager.killAll();
  });

  test("waitTimeoutCapMs honors ARIVE_SH_MAX_WAIT_MS", () => {
    const original = process.env.ARIVE_SH_MAX_WAIT_MS;
    try {
      delete process.env.ARIVE_SH_MAX_WAIT_MS;
      expect(waitTimeoutCapMs()).toBe(120_000);
      process.env.ARIVE_SH_MAX_WAIT_MS = "not-a-number";
      expect(waitTimeoutCapMs()).toBe(120_000);
      process.env.ARIVE_SH_MAX_WAIT_MS = "0";
      expect(waitTimeoutCapMs()).toBe(120_000);
      process.env.ARIVE_SH_MAX_WAIT_MS = "5000";
      expect(waitTimeoutCapMs()).toBe(5000);
    } finally {
      if (original === undefined)
        delete process.env.ARIVE_SH_MAX_WAIT_MS;
      else process.env.ARIVE_SH_MAX_WAIT_MS = original;
    }
  });

  test("adopt registers an already-spawned child as a session", async () => {
    const manager = new ShSessionManager();
    const { spawn } = await import("node:child_process");
    const proc = spawn(process.execPath, [
      "-e",
      "console.log('adopted-hi'); setTimeout(() => {}, 1500)",
    ]);
    const id = manager.adopt(proc);
    expect(id).toMatch(/^sh-\d+$/);
    let read = "";
    const deadline = Date.now() + 3000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 25));
      read = await manager.read(id);
    } while (!read.includes("adopted-hi") && Date.now() < deadline);
    expect(read).toContain("adopted-hi");
    manager.killAll();
  });

  test("caps buffered output at the maximum buffer size", async () => {
    const manager = new ShSessionManager();
    const out = await manager.start({
      cmd: `"${process.execPath}" -e "setTimeout(() => process.stdout.write('x'.repeat(600000)), 200); setTimeout(() => {}, 1500)"`,
      timeoutMs: 5000,
    });
    expect(out).toContain("started");
    let read = "";
    const deadline = Date.now() + 5000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 25));
      read = await manager.read("sh-1");
    } while (!read.includes("x") && Date.now() < deadline);
    expect(read).toContain("x");
    // Overflow must be visible, not a silent slice.
    expect(read).toContain("[...earlier output truncated...]");
    manager.killAll();
  });
});
