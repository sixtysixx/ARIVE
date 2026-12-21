import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runBatch, runShellCommand } from "../src/local/sh/shell.js";
import type { FetchResult } from "../src/local/sh/web.js";

function tempDir(prefix = "arive-shell-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function quotedExec(): string {
  return `"${process.execPath}"`;
}

describe("sh shell coverage: tokenizer and sequences", () => {
  test("handles quotes, escapes, comments, and env assignments", async () => {
    const dir = tempDir();
    expect((await runShellCommand("echo hi # comment", dir)).stdout).toBe(
      "hi\n",
    );
    expect((await runShellCommand("echo 'single quoted'", dir)).stdout).toBe(
      "single quoted\n",
    );
    expect((await runShellCommand('echo "double quoted"', dir)).stdout).toBe(
      "double quoted\n",
    );
    expect((await runShellCommand('echo "a\\"b"', dir)).stdout).toBe('a"b\n');
    expect((await runShellCommand('echo "a\\\\b"', dir)).stdout).toBe("a\\b\n");
    expect((await runShellCommand('echo "a\\$b"', dir)).stdout).toBe("a\n");
    expect((await runShellCommand("echo \\hello", dir)).stdout).toBe("hello\n");
    expect((await runShellCommand('echo "C:\\dir"\\file', dir)).stdout).toBe(
      "C:\\dir\\file\n",
    );
    expect((await runShellCommand("echo C:\\Users\\foo", dir)).stdout).toBe(
      "C:\\Users\\foo\n",
    );
    expect((await runShellCommand("FOO=bar; echo ok", dir)).stdout).toBe(
      "ok\n",
    );
    expect((await runShellCommand("export X=1; env", dir)).stdout).toContain(
      "X=1",
    );
  });

  test("handles operators and conditionals", async () => {
    const dir = tempDir();
    expect((await runShellCommand("echo a && echo b", dir)).stdout).toBe(
      "a\nb\n",
    );
    expect((await runShellCommand("false || echo b", dir)).stdout).toBe("b\n");
    expect((await runShellCommand("echo a; echo b", dir)).stdout).toBe(
      "a\nb\n",
    );
    expect(
      (await runShellCommand("false && echo no; echo yes", dir)).stdout,
    ).toBe("yes\n");
    const missingInput = await runShellCommand("echo hi < missing.txt", dir);
    expect(missingInput.stdout).toBe("");
    expect(missingInput.stderr).toContain("missing.txt");
    expect(missingInput.exitCode).toBe(1);
    expect((await runShellCommand("echo hello | tr a-z A-Z", dir)).stdout).toBe(
      "HELLO\n",
    );
    expect((await runShellCommand("echo a b | xargs echo", dir)).stdout).toBe(
      "a b\n",
    );
    const missingTarget = await runShellCommand("echo >", dir).then(
      () => "resolved",
      (err: Error) => err.message,
    );
    expect(missingTarget).toContain("missing redirect target");
  });

  test("handles redirects to files and null", async () => {
    const dir = tempDir();
    const out = path.join(dir, "out.txt");
    await runShellCommand(`echo one > ${out}`, dir);
    expect(fs.readFileSync(out, "utf8")).toBe("one\n");
    await runShellCommand(`echo two >> ${out}`, dir);
    expect(fs.readFileSync(out, "utf8")).toBe("one\ntwo\n");

    const err = path.join(dir, "err.txt");
    await runShellCommand(`cat missing.txt 2> ${err}`, dir);
    expect(fs.readFileSync(err, "utf8")).toContain("missing.txt");
    await runShellCommand(`cat missing.txt 2>> ${err}`, dir);
    expect(fs.readFileSync(err, "utf8").length).toBeGreaterThan(10);

    const both = path.join(dir, "both.txt");
    await runShellCommand(`echo hi &> ${both}`, dir);
    expect(fs.readFileSync(both, "utf8")).toContain("hi");

    const combined = await runShellCommand("cat missing.txt 2>&1", dir);
    expect(combined.stdout).toContain("missing.txt");

    expect((await runShellCommand("echo hi > /dev/null", dir)).stdout).toBe("");
    expect(
      (await runShellCommand("cat missing.txt 2> /dev/null", dir)).stderr,
    ).toBe("");
    expect((await runShellCommand("echo hi &> /dev/null", dir)).stdout).toBe(
      "",
    );

    const escape = await runShellCommand(
      `echo hi > ${path.join(dir, "..", "escape.txt")}`,
      dir,
      5000,
      dir,
    ).then(
      () => "resolved",
      (e: Error) => e.message,
    );
    expect(escape).toContain("escapes allowed root");
  });

  test("changes cwd with cd and validates cwd", async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "sub"));
    const res = await runShellCommand("cd sub && pwd", dir);
    expect(res.stdout).toContain("sub");
    const bad = await runShellCommand(
      "echo hi",
      path.join(dir, "missing"),
    ).then(
      () => "resolved",
      (e: Error) => e.message,
    );
    expect(bad).toContain("cwd is not an existing directory");
  });
});

describe("sh shell coverage: fetch and external", () => {
  test("fetch argument parsing and failures", async () => {
    const dir = tempDir();
    const missingUrl = await runShellCommand("fetch", dir);
    expect(missingUrl.exitCode).toBe(2);
    expect(missingUrl.webTag).toContain("error");

    const withArgs = await runShellCommand(
      "fetch http://127.0.0.1:1/x --raw --fresh --max-chars 10 --lines 1-2 --find x --section s --query q --timeout 50 -o out.txt",
      dir,
    );
    expect(withArgs.exitCode).not.toBe(0);

    const eqArgs = await runShellCommand(
      "fetch http://127.0.0.1:1/x --lines=1-2 --section=s --query=q --find=x --lines=3",
      dir,
    );
    expect(eqArgs.exitCode).not.toBe(0);
  });

  test("fetch success with outFile invalidates cache", async () => {
    const dir = tempDir();
    const fakeFetch = async (opts: {
      outFile?: string;
    }): Promise<FetchResult> => ({
      stdout: `saved:${opts.outFile}`,
      stderr: "",
      exitCode: 0,
      webTag: "web · live",
      fromCache: false,
      originalBytes: 4,
    });
    const target = path.join(dir, "fetched.txt");
    const res = await runShellCommand(
      `fetch http://example.com/x -o ${target}`,
      dir,
      undefined,
      undefined,
      undefined,
      fakeFetch as unknown as typeof import("../src/local/sh/web.js").fetchUrl,
    );
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("saved:");
    expect(res.webTag).toBe("web · live");
  });

  test("external process timeout and normal exit", async () => {
    const dir = tempDir();
    const ok = await runShellCommand(
      `${quotedExec()} -e "console.log('external-ok')"`,
      dir,
    );
    expect(ok.stdout).toContain("external-ok");
    expect(ok.usedExternal).toBe(true);

    const timed = await runShellCommand(
      `${quotedExec()} -e "setTimeout(() => {}, 500)"`,
      dir,
      50,
    );
    expect(timed.timedOut).toBe(true);
  });
});

describe("sh shell coverage: runBatch", () => {
  test("runs DAG jobs, injects OUT/FILE env, and compacts output", async () => {
    const dir = tempDir();
    const res = await runBatch(
      [
        { id: "a", cmd: "echo alpha" },
        { id: "b", cmd: "echo $OUT_a", after: ["a"] },
        { id: "c", cmd: "echo $FILE_a", afterAny: ["a"] },
      ],
      { defaultCwd: dir, compact: true },
    );
    expect(res.allFailed).toBe(false);
    expect(res.text).toContain("alpha");

    const dagFail = await runBatch(
      [
        { id: "f", cmd: "false" },
        { id: "g", cmd: "echo never", after: ["f"] },
        { id: "h", cmd: "echo blocked", after: ["missing"] },
      ],
      { defaultCwd: dir },
    );
    expect(dagFail.text).toContain("dependency failed");
  });

  test("handles cycles, failFast, errors, and empty job lists", async () => {
    const dir = tempDir();
    const cyclic = await runBatch(
      [
        { id: "a", cmd: "echo a", after: ["b"] },
        { id: "b", cmd: "echo b", after: ["a"] },
      ],
      { defaultCwd: dir },
    );
    expect(cyclic.text).toContain("cyclic or unresolved DAG dependency");

    const failFast = await runBatch(
      [
        { id: "bad", cmd: "false" },
        { id: "next", cmd: "echo next", afterAny: ["bad"] },
        { id: "other", cmd: "echo other" },
      ],
      { defaultCwd: dir, failFast: true, maxConcurrency: 1 },
    );
    expect(failFast.allFailed).toBe(true);
    expect(failFast.text).toContain("cancelled by fail_fast");

    const invalidCwd = await runBatch(
      [{ cmd: "echo hi", cwd: path.join(dir, "missing-dir") }],
      { defaultCwd: dir },
    );
    expect(invalidCwd.allFailed).toBe(true);
    expect(invalidCwd.text).toContain("cwd is not an existing directory");

    const empty = await runBatch([], { defaultCwd: dir });
    expect(empty.allFailed).toBe(false);

    const big = await runBatch([{ cmd: `echo ${"x".repeat(500)}` }], {
      defaultCwd: dir,
      maxOutputBytes: 700,
    });
    expect(big.text).toContain("output capped");
  });
});

describe("sh shell coverage extras 2", () => {
  test("fetch parses single-number --lines and runBatch works without opts", async () => {
    const dir = tempDir();
    const res = await runShellCommand(
      "fetch http://127.0.0.1:1/x --lines 3",
      dir,
    );
    expect(res.exitCode).not.toBe(0);

    const batch = await runBatch([{ cmd: "echo default-opts" }]);
    expect(batch.text).toContain("default-opts");
  });
});
