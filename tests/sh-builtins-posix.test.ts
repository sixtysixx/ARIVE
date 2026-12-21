import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  decodeEscapes,
  dispatchStandardBuiltin,
  formatLsSize,
  runLs,
} from "../src/local/sh/builtins_fs.js";
import type { BuiltinCtx } from "../src/local/sh/builtins.js";

function tempTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arive-builtins-posix-"));
  fs.mkdirSync(path.join(root, "sub", "deep"), { recursive: true });
  fs.mkdirSync(path.join(root, "emptydir"));
  fs.writeFileSync(path.join(root, "a.ts"), "one two\nthree\n");
  fs.writeFileSync(path.join(root, "b.ts"), "bee\n");
  fs.writeFileSync(path.join(root, "big.ts"), "x".repeat(2048));
  fs.writeFileSync(path.join(root, "noeol.txt"), "tail");
  fs.writeFileSync(path.join(root, ".hidden.txt"), "hidden\n");
  fs.writeFileSync(path.join(root, "sub", "d.ts"), "dee\n");
  fs.writeFileSync(path.join(root, "sub", "deep", "e.ts"), "eee\n");
  const early = new Date("2020-01-01T00:00:00Z");
  const late = new Date("2021-01-01T00:00:00Z");
  fs.utimesSync(path.join(root, "a.ts"), early, early);
  fs.utimesSync(path.join(root, "b.ts"), early, early);
  fs.utimesSync(path.join(root, "big.ts"), late, late);
  return root;
}

function ctx(root: string, over: Partial<BuiltinCtx> = {}): BuiltinCtx {
  return { cwd: root, env: {}, stdin: "", ...over };
}

function call(
  cmd: string,
  args: string[],
  c: BuiltinCtx,
): { stdout: string; stderr: string; exitCode: number } {
  const res = dispatchStandardBuiltin(cmd, args, c);
  if (!res) throw new Error(`${cmd} was not handled`);
  return res;
}

describe("sh builtins posix: helpers", () => {
  test("formatLsSize formats byte sizes across units", () => {
    expect(formatLsSize(10)).toBe("10");
    expect(formatLsSize(1536)).toBe("1.5K");
    expect(formatLsSize(2 * 1024 ** 2)).toBe("2.0M");
    expect(formatLsSize(3 * 1024 ** 3)).toBe("3.0G");
    expect(formatLsSize(4 * 1024 ** 4)).toBe("4.0T");
  });

  test("decodeEscapes handles n, t, r, and backslash", () => {
    expect(decodeEscapes("a\\nb\\tc\\rd\\\\e")).toBe("a\nb\tc\rd\\e");
  });
});

describe("sh builtins posix: ls flags", () => {
  test("supports long options, combined flags, and invalid options", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(runLs(["--all"], c).stdout).toContain(".hidden.txt");
    expect(runLs(["--almost-all"], c).stdout).toContain(".hidden.txt");
    expect(runLs(["--human-readable", "-l"], c).stdout).toContain("K ");
    expect(runLs(["--recursive"], c).stdout).toContain("e.ts");
    expect(runLs(["--reverse"], c).stdout.split("\n")[0]).toBe("sub/");
    expect(runLs(["--color=never"], c).stdout).toContain("a.ts");
    expect(runLs(["--"], c).stdout).toContain("a.ts");
    expect(runLs(["-A"], c).stdout).toContain(".hidden.txt");
    expect(runLs(["-1", "-F", "-p"], c).stdout).toContain("a.ts");
    const bad = runLs(["-z"], c);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("invalid option");
  });

  test("sorts by time and size with tie-breaking and reverse", () => {
    const root = tempTree();
    const c = ctx(root);
    const byTime = runLs(["-t"], c).stdout.split("\n");
    expect(byTime.indexOf("big.ts")).toBeLessThan(byTime.indexOf("a.ts"));
    expect(byTime.indexOf("a.ts")).toBeLessThan(byTime.indexOf("b.ts"));
    const byTimeRev = runLs(["-tr"], c).stdout.split("\n");
    expect(byTimeRev.indexOf("a.ts")).toBeLessThan(byTimeRev.indexOf("big.ts"));
    const bySize = runLs(["-S"], c).stdout.split("\n");
    expect(bySize[0]).toBe("big.ts");
    const sameSize = runLs(["-S", "--", "b.ts", "noeol.txt"], c);
    expect(sameSize.exitCode).toBe(0);
    expect(sameSize.stdout).toContain("b.ts");
  });

  test("long format covers files, dirs, dirs-as-files, and multiple targets", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(runLs(["-lh", "a.ts"], c).stdout).toContain("a.ts");
    expect(runLs(["-ld"], c).stdout).toContain("d ");
    expect(runLs(["-d"], c).stdout).toBe(".\n");
    expect(runLs(["-ldh"], c).stdout).toMatch(/d .*\.\n/);
    expect(runLs(["-l", "sub"], c).stdout).toContain("d ");
    const multi = runLs(["sub", "emptydir"], c).stdout;
    expect(multi).toContain("sub:");
    expect(multi).toContain("emptydir:");
    const rec = runLs(["-R", "sub"], c).stdout;
    expect(rec).toContain("d.ts");
    expect(rec).toContain("sub/deep:");
    expect(rec).toContain("e.ts");
    const recDot = runLs(["-R", "."], c).stdout;
    expect(recDot).toContain("./sub/deep:");
    expect(recDot).toContain("e.ts");
    expect(runLs(["-a", "-l"], c).stdout).toContain(".hidden.txt");
    expect(runLs(["-l"], c).stdout).not.toContain(".hidden.txt");
  });
});

describe("sh builtins posix: cat", () => {
  test("numbers, squeezes, preserves raw text, and rejects bad flags", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(call("cat", ["a.ts"], c).stdout).toBe("one two\nthree\n");
    expect(call("cat", ["noeol.txt"], c).stdout).toBe("tail");
    expect(call("cat", ["-"], { ...c, stdin: "stdin\n" }).stdout).toBe(
      "stdin\n",
    );
    expect(
      call("cat", ["--number", "-"], { ...c, stdin: "a\nb\n" }).stdout,
    ).toBe("     1\ta\n     2\tb\n");
    expect(call("cat", ["-n", "-"], { ...c, stdin: "a\n" }).stdout).toBe(
      "     1\ta\n",
    );
    expect(call("cat", ["-b", "-"], { ...c, stdin: "a\n\nb\n" }).stdout).toBe(
      "     1\ta\n\n     2\tb\n",
    );
    expect(
      call("cat", ["--number-nonblank", "-"], { ...c, stdin: "a\n" }).stdout,
    ).toBe("     1\ta\n");
    expect(
      call("cat", ["-s", "-"], { ...c, stdin: "a\n\n\n\nb\n" }).stdout,
    ).toBe("a\n\nb\n");
    expect(
      call("cat", ["--squeeze-blank", "-"], { ...c, stdin: "a\n" }).stdout,
    ).toBe("a\n");
    expect(call("cat", ["-n", "-"], c).stdout).toBe("");
    expect(call("cat", ["-s", "-"], { ...c, stdin: "\r\n\r\n" }).stdout).toBe(
      "\r\n",
    );
    expect(call("cat", ["--", "a.ts"], c).stdout).toContain("one two");
    expect(call("cat", ["-x"], c).exitCode).toBe(1);
    expect(call("cat", ["--bogus"], c).exitCode).toBe(1);
    expect(call("cat", ["missing.ts"], c).exitCode).toBe(1);
    expect(call("cat", ["a.ts", "-"], { ...c, stdin: "z\n" }).stdout).toBe(
      "one two\nthree\nz\n",
    );
  });
});

describe("sh builtins posix: head and tail", () => {
  test("supports line counts, signs, bytes, headers, and errors", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(call("head", ["-n", "1", "a.ts"], c).stdout).toBe("one two\n");
    expect(call("head", ["--lines", "1", "a.ts"], c).stdout).toBe("one two\n");
    expect(call("head", ["--lines=1", "a.ts"], c).stdout).toBe("one two\n");
    expect(call("head", ["-n1", "a.ts"], c).stdout).toBe("one two\n");
    expect(call("head", ["-1", "a.ts"], c).stdout).toBe("one two\n");
    expect(call("head", ["-n", "-1", "a.ts"], c).stdout).toBe("one two\n");
    expect(call("head", ["-n", "+1", "a.ts"], c).stdout).toBe("one two\n");
    expect(call("head", ["-n", "0", "a.ts"], c).stdout).toBe("");
    expect(call("head", ["--", "a.ts"], c).stdout).toContain("three");
    expect(call("head", ["-c", "3", "a.ts"], c).stdout).toBe("one");
    expect(call("head", ["-c3", "a.ts"], c).stdout).toBe("one");
    expect(call("head", ["--bytes", "3", "a.ts"], c).stdout).toBe("one");
    expect(call("head", ["--bytes=3", "a.ts"], c).stdout).toBe("one");
    expect(call("tail", ["-c", "4", "a.ts"], c).stdout).toBe("ree\n");
    expect(call("head", ["a.ts", "b.ts"], c).stdout).toContain("==> a.ts <==");
    expect(call("head", ["a.ts", "b.ts"], c).stdout).toContain("==> b.ts <==");
    expect(call("head", ["-q", "a.ts", "b.ts"], c).stdout).not.toContain("==>");
    expect(call("head", ["--quiet", "a.ts", "b.ts"], c).stdout).not.toContain(
      "==>",
    );
    expect(call("head", ["--silent", "a.ts", "b.ts"], c).stdout).not.toContain(
      "==>",
    );
    expect(call("head", ["-v", "a.ts"], c).stdout).toContain("==> a.ts <==");
    expect(call("head", ["--verbose", "a.ts"], c).stdout).toContain(
      "==> a.ts <==",
    );
    expect(call("head", ["--missing"], c).exitCode).toBe(1);
    expect(call("head", ["-n", "x", "a.ts"], c).exitCode).toBe(1);
    expect(call("head", ["-c", "x", "a.ts"], c).exitCode).toBe(1);
    expect(call("head", ["missing.ts"], c).exitCode).toBe(1);
    expect(
      call("head", ["a.ts", "-"], { ...c, stdin: "s\n" }).stdout,
    ).toContain("==> - <==");
    expect(call("head", [], { ...c, stdin: "one two\nthree\n" }).stdout).toBe(
      "one two\nthree\n",
    );
  });

  test("tail handles + signs, zero counts, and stdin dash", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(call("tail", ["-n", "+2", "a.ts"], c).stdout).toBe("three\n");
    expect(call("tail", ["-n", "+0", "a.ts"], c).stdout).toBe(
      "one two\nthree\n",
    );
    expect(call("tail", ["-n", "0", "a.ts"], c).stdout).toBe("");
    expect(call("tail", ["-n", "-1", "a.ts"], c).stdout).toBe("three\n");
    expect(
      call("tail", ["-n", "1", "a.ts", "-"], { ...c, stdin: "s1\ns2\n" })
        .stdout,
    ).toBe("==> a.ts <==\nthree\n\n==> - <==\ns2\n");
    expect(call("tail", ["missing.ts"], c).exitCode).toBe(1);
  });
});

describe("sh builtins posix: wc", () => {
  test("counts newlines, words, bytes, and flags", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(call("wc", ["-l", "-"], { ...c, stdin: "a\nb\n" }).stdout).toBe(
      "2\n",
    );
    expect(call("wc", ["-l", "noeol.txt"], c).stdout).toBe("0 noeol.txt\n");
    expect(call("wc", ["-w", "a.ts"], c).stdout).toBe("3 a.ts\n");
    expect(call("wc", ["-c", "a.ts"], c).stdout).toBe("14 a.ts\n");
    expect(call("wc", ["-l", "a.ts", "b.ts"], c).stdout).toContain("total");
    expect(call("wc", ["-l", "a.ts", "b.ts"], c).stdout.split("\n")[0]).toBe(
      "2 a.ts",
    );
    expect(call("wc", ["a.ts", "b.ts"], c).stdout).toContain("total");
    expect(call("wc", ["missing.ts"], c).exitCode).toBe(1);
  });
});

describe("sh builtins posix: echo and printf", () => {
  test("echo handles combined flags and escapes", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(call("echo", ["-n", "hi"], c).stdout).toBe("hi");
    expect(call("echo", ["-e", "a\\nb"], c).stdout).toBe("a\nb\n");
    expect(call("echo", ["-ne", "a\\tb"], c).stdout).toBe("a\tb");
    expect(call("echo", ["-en", "a\\\\b"], c).stdout).toBe("a\\b");
    expect(call("echo", ["-x"], c).stdout).toBe("-x\n");
  });

  test("printf formats values and handles malformed formats", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(call("printf", [], c).exitCode).toBe(2);
    expect(call("printf", ["%s-%s", "a"], c).stdout).toBe("a-");
    expect(call("printf", ["%s", "a", "b"], c).stdout).toBe("ab");
    expect(call("printf", ["hi", "a"], c).stdout).toBe("hi");
    expect(call("printf", ["100%% ok"], c).stdout).toBe("100% ok");
    expect(call("printf", ["a%"], c).stdout).toBe("a%");
    expect(call("printf", ["%d %i %f", "3.9", "2", "1.5"], c).stdout).toBe(
      "3 2 1.500000",
    );
    expect(call("printf", ["%d %f", "x", "y"], c).stdout).toBe("0 0.000000");
    expect(call("printf", ["%z", "q"], c).stdout).toBe("%z");
    expect(call("printf", ["a\\nb\\n"], c).stdout).toBe("a\nb\n");
  });
});
