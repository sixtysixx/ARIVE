import { describe, expect, test } from "bun:test";
import { runCommand } from "../src/core/exec.js";

describe("exec coverage", () => {
  test("runCommand handles truncation (maxBytes)", async () => {
    const result = await runCommand("echo", ["hello world"], { maxBytes: 5 });
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(5);
  });

  test("runCommand handles spawn error", async () => {
    const result = await runCommand(
      "nonexistent-command-that-does-not-exist-12345",
      [],
    );
    expect(result.outcome).toBe("spawnError");
    expect(result.code).toBeNull();
  });

  test("runCommand handles timeout", async () => {
    const result = await runCommand("sleep", ["10"], { timeoutMs: 10 });
    expect(result.outcome).toBe("timeout");
    expect(result.signal).toBe("SIGKILL");
  });

  test("runCommand handles stopped by callback", async () => {
    let lines = 0;
    const result = await runCommand(
      "bash",
      ["-c", "for i in 1 2 3; do echo line$i; sleep 0.01; done"],
      {
        onStdoutLine: () => {
          lines++;
          return lines < 2;
        },
      },
    );
    expect(result.outcome).toBe("stopped");
    expect(lines).toBe(2);
  });

  test("runCommand handles cap exceeded", async () => {
    const result = await runCommand("echo", ["x".repeat(1000)], {
      maxBytes: 100,
    });
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(100);
  });
});
describe("exec coverage extras", () => {
  test("truncation when a later chunk arrives after cap reached", async () => {
    const result = await runCommand(
      process.execPath,
      [
        "-e",
        'process.stdout.write("a".repeat(50)); setTimeout(() => process.stdout.write("b"), 30); setTimeout(() => process.exit(0), 60);',
      ],
      { maxBytes: 50 },
    );
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(50);
  });
});
