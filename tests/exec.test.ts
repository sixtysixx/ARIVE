import { describe, expect, test } from "bun:test";
import { runCommand } from "../src/core/exec.js";

const node = process.execPath;

describe("runCommand", () => {
  test("keeps the buffered stdout path unchanged", async () => {
    const result = await runCommand(node, [
      "-e",
      "console.log('a');console.log('b')",
    ]);
    expect(result.stdout).toBe("a\nb\n");
    expect(result.outcome).toBe("exited");
    expect(result.truncated).toBe(false);
  });

  test("stops at the first line the callback rejects", async () => {
    const result = await runCommand(
      node,
      ["-e", "console.log('a');console.log('b');console.log('c')"],
      {
        onStdoutLine: (line) => line !== "a",
      },
    );
    expect(result.outcome).toBe("stopped");
    // The callback owns stdout: buffering it as well would defeat the point.
    expect(result.stdout).toBe("");
  });

  test("delivers every line when the callback never stops", async () => {
    const lines: string[] = [];
    const result = await runCommand(
      node,
      ["-e", "process.stdout.write('a\\n');process.stdout.write('b\\nc')"],
      {
        onStdoutLine: (line) => {
          lines.push(line);
        },
      },
    );
    expect(result.outcome).toBe("exited");
    // A trailing fragment without a newline still reaches the callback.
    expect(lines).toEqual(["a", "b", "c"]);
  });

  test("kills a child that floods a single line past the byte cap", async () => {
    const result = await runCommand(
      node,
      ["-e", "process.stdout.write('x'.repeat(50000))"],
      { maxBytes: 1000, onStdoutLine: () => {} },
    );
    expect(result.truncated).toBe(true);
    expect(result.outcome).toBe("capExceeded");
  });

  test("keeps stderr available for a stopped child", async () => {
    const result = await runCommand(
      node,
      ["-e", "console.error('noise');console.log('a');console.log('b')"],
      { onStdoutLine: () => false },
    );
    expect(result.outcome).toBe("stopped");
    expect(result.stderr).toContain("noise");
  });
});

describe("runCommand deadline", () => {
  test("a clean exit at the deadline is not a timeout", async () => {
    // The parent exits 0 immediately but leaves a grandchild holding the
    // inherited stdio pipes, so `close` arrives long after the deadline. The
    // child answered in time; only its pipes were still open. Reading the
    // timer's flag instead of deriving it reports this as a timeout.
    const holdPipes = [
      'require("child_process")',
      '.spawn(process.execPath, ["-e", "setTimeout(() => {}, 1200)"], ',
      '{ stdio: ["ignore", "inherit", "inherit"] })',
      ".unref()",
    ].join("");
    const result = await runCommand(node, ["-e", holdPipes], {
      timeoutMs: 500,
    });

    expect(result.code).toBe(0);
    expect(result.signal).toBeNull();
    expect(result.outcome).toBe("exited");
  });
});
