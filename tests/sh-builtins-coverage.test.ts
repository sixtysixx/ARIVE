import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  checkPathWithinRoot,
  normalizeWindowsPath,
  readInputLines,
  resolvePathScoped,
  resolveRootDir,
  runAwk,
  runCut,
  runDiff,
  runJq,
  runOutline,
  runSed,
  runSlice,
  runTr,
  type BuiltinCtx,
} from "../src/local/sh/builtins.js";

function tempDir(prefix = "arive-builtins-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function ctx(over: Partial<BuiltinCtx> = {}): BuiltinCtx {
  return { cwd: process.cwd(), env: {}, stdin: "", ...over };
}

describe("sh builtins coverage: paths", () => {
  test("normalizeWindowsPath handles drive forms", () => {
    expect(normalizeWindowsPath("/c/Users/foo")).toBe("C:\\Users\\foo");
    expect(normalizeWindowsPath("/c")).toBe("C:\\");
    expect(normalizeWindowsPath("c:/foo/bar")).toBe("C:\\foo\\bar");
    expect(normalizeWindowsPath("C:")).toBe("C:\\");
    expect(normalizeWindowsPath("plain/path")).toBe("plain/path");
  });

  test("resolveRootDir validates input", () => {
    expect(() => resolveRootDir("  ")).toThrow(/cannot be empty/);
    const dir = tempDir();
    expect(resolveRootDir(dir)).toBe(fs.realpathSync(dir));
    const file = path.join(dir, "f.txt");
    fs.writeFileSync(file, "x");
    expect(() => resolveRootDir(file)).toThrow(/not a directory/);
  });

  test("checkPathWithinRoot blocks escapes and resolves new paths", () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, "sub"));
    const inside = checkPathWithinRoot(
      root,
      path.join(root, "sub", "new", "file.txt"),
      "write",
    );
    expect(inside.startsWith(fs.realpathSync(root))).toBe(true);
    expect(() =>
      checkPathWithinRoot(root, path.join(root, "..", "outside.txt"), "read"),
    ).toThrow(/escapes allowed root/);
  });

  test("checkPathWithinRoot unlinks symlinks by their own name", () => {
    const root = tempDir();
    const target = path.join(root, "target.txt");
    fs.writeFileSync(target, "x");
    const link = path.join(root, "link.txt");
    fs.symlinkSync(target, link, "file");
    const resolved = checkPathWithinRoot(root, link, "unlink");
    expect(path.basename(resolved)).toBe("link.txt");
    const resolvedRead = checkPathWithinRoot(root, link, "read");
    expect(fs.realpathSync(resolvedRead)).toBe(fs.realpathSync(target));
  });

  test("resolvePathScoped respects root and relative paths", () => {
    const root = tempDir();
    const rel = resolvePathScoped(root, "sub/file.txt", root, "write");
    expect(rel.startsWith(fs.realpathSync(root))).toBe(true);
    expect(resolvePathScoped(root, "plain.txt", undefined, "read")).toBe(
      path.resolve(root, "plain.txt"),
    );
  });
});

describe("sh builtins coverage: readInputLines", () => {
  test("reads stdin, dash, files, and errors", () => {
    const fromStdin = readInputLines([], ctx({ stdin: "a\nb\n" }), "cut");
    expect(fromStdin).toEqual({ ok: true, lines: ["a", "b"] });
    const empty = readInputLines(["-"], ctx({ stdin: "" }), "cut");
    expect(empty).toEqual({ ok: true, lines: [] });
    const dash = readInputLines(["-"], ctx({ stdin: "x\n" }), "cut");
    expect(dash).toEqual({ ok: true, lines: ["x"] });

    const dir = tempDir();
    const file = path.join(dir, "in.txt");
    fs.writeFileSync(file, "one\ntwo\n");
    const fromFile = readInputLines(
      [file, "-"],
      ctx({ cwd: dir, stdin: "three\n" }),
      "cut",
    );
    expect(fromFile).toEqual({ ok: true, lines: ["one", "two", "three"] });

    const missing = readInputLines(
      [path.join(dir, "nope.txt")],
      ctx({ cwd: dir }),
      "cut",
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.res.stderr).toContain("cut:");

    const root = tempDir();
    const blocked = readInputLines(
      [path.join(root, "..", "escape.txt")],
      ctx({ cwd: root, root }),
      "cut",
    );
    expect(blocked.ok).toBe(false);
  });
});

describe("sh builtins coverage: cut and tr", () => {
  test("cut handles fields, chars, delimiters, and errors", () => {
    const base = ctx({ stdin: "a,b,c\nd,e,f\nplain\n" });
    expect(runCut(["-d,", "-f1,3"], base).stdout).toBe("a,c\nd,f\nplain\n");
    expect(runCut(["-d", ",", "-f", "2-"], base).stdout).toBe(
      "b,c\ne,f\nplain\n",
    );
    expect(runCut(["-d,", "-f", "1", "-s"], base).stdout).toBe("a\nd\n");
    expect(runCut(["-c", "1-2"], ctx({ stdin: "hello\nworld\n" })).stdout).toBe(
      "he\nwo\n",
    );
    expect(runCut(["-c1-2"], ctx({ stdin: "hello\n" })).stdout).toBe("he\n");
    expect(runCut(["--characters", "2"], ctx({ stdin: "abc\n" })).stdout).toBe(
      "b\n",
    );
    expect(runCut(["-b", "1"], ctx({ stdin: "abc\n" })).stdout).toBe("a\n");
    expect(
      runCut(["-f", "1", "--delimiter", ":"], ctx({ stdin: "x:y\n" })).stdout,
    ).toBe("x\n");
    expect(
      runCut(["-f", "1", "--fields", "1"], ctx({ stdin: "x\n" })).stdout,
    ).toBe("x\n");
    const badFlag = runCut(["-z"], base);
    expect(badFlag.exitCode).toBe(1);
    expect(badFlag.stderr).toContain("unsupported flag");
    const noSpec = runCut([], base);
    expect(noSpec.exitCode).toBe(1);
    expect(runCut(["-d", ":", "-f", "1-2"], ctx({ stdin: "" })).stdout).toBe(
      "",
    );
  });

  test("tr handles delete, squeeze, and translation", () => {
    expect(runTr(["-d", "aeiou"], ctx({ stdin: "hello" })).stdout).toBe("hll");
    expect(runTr(["-s", " "], ctx({ stdin: "a   b" })).stdout).toBe("a b");
    expect(runTr(["-ds", "a"], ctx({ stdin: "aaab" })).stdout).toBe("b");
    expect(runTr(["-sd", "a"], ctx({ stdin: "aaab" })).stdout).toBe("b");
    expect(runTr(["a-z", "A-Z"], ctx({ stdin: "abc" })).stdout).toBe("ABC");
    expect(runTr(["-d", "[:digit:]"], ctx({ stdin: "a1b2" })).stdout).toBe(
      "ab",
    );
    expect(runTr(["-d", "[:space:]"], ctx({ stdin: "a b\tc\nd" })).stdout).toBe(
      "abcd",
    );
    expect(runTr(["\\n", " "], ctx({ stdin: "a\nb" })).stdout).toBe("a b");
    expect(runTr(["-s", "a"], ctx({ stdin: "aaab" })).stdout).toBe("ab");
    expect(runTr(["abc", "xyz"], ctx({ stdin: "a" })).stdout).toBe("x");
  });
});

describe("sh builtins coverage: awk", () => {
  test("validates program and supports fields and arithmetic", () => {
    expect(runAwk([], ctx()).exitCode).toBe(2);
    const data = ctx({ stdin: "a 1\nb 2\n" });
    expect(runAwk(["{print $1}"], data).stdout).toBe("a\nb\n");
    expect(runAwk(["{print $0}"], data).stdout).toBe("a 1\nb 2\n");
    expect(runAwk(["-F,"], ctx({ stdin: "x,y\n" })).stdout).toBe("");
    expect(
      runAwk(["-F", ",", "{print $2}"], ctx({ stdin: "x,y\n" })).stdout,
    ).toBe("y\n");
    expect(
      runAwk(["-F\\t", "{print $2}"], ctx({ stdin: "x\ty\n" })).stdout,
    ).toBe("y\n");
    expect(
      runAwk(["-v", "n=5", "{print n}"], ctx({ stdin: "line\n" })).stdout,
    ).toBe("5\n");
    expect(runAwk(["{print $1 + $2}"], ctx({ stdin: "2 3\n" })).stdout).toBe(
      "5\n",
    );
    expect(
      runAwk(
        ["{print $1 - 1; print $1 * 2; print $1 / 2; print $1 / 0}"],
        ctx({ stdin: "4\n" }),
      ).stdout,
    ).toBe("3\n8\n2\n0\n");
    expect(runAwk(["{print NR, NF}"], ctx({ stdin: "a b c\n" })).stdout).toBe(
      "1 3\n",
    );
    expect(runAwk(["{print FS, OFS}"], ctx({ stdin: "x\n" })).stdout).toBe(
      "/\\s+/  \n",
    );
    expect(runAwk(['{print "lit\\tval"}'], ctx({ stdin: "x\n" })).stdout).toBe(
      "lit\tval\n",
    );
    expect(runAwk(["{print 'q'}"], ctx({ stdin: "x\n" })).stdout).toBe("q\n");
  });

  test("supports patterns, BEGIN/END, counters, and printf", () => {
    const data = ctx({ stdin: "keep 1\ndrop 2\nkeep 3\n" });
    expect(runAwk(["/keep/ {print $1}"], data).stdout).toBe("keep\nkeep\n");
    expect(runAwk(["/keep/"], data).stdout).toBe("keep 1\nkeep 3\n");
    expect(
      runAwk(['BEGIN {print "start"} {print $1} END {print "end"}'], data)
        .stdout,
    ).toBe("start\nkeep\ndrop\nkeep\nend\n");
    expect(runAwk(["BEGIN {x = 1; x++; x += 2; print x}"], data).stdout).toBe(
      "4\n",
    );
    expect(runAwk(['BEGIN {OFS = ","} {print $1, $2}'], data).stdout).toBe(
      "keep,1\ndrop,2\nkeep,3\n",
    );
    expect(
      runAwk(['BEGIN {FS = ","} {print $2}'], ctx({ stdin: "a,b\n" })).stdout,
    ).toBe("b\n");
    expect(runAwk(['{printf "%s=%d\\n", $1, $2}'], data).stdout).toBe(
      "keep=1\ndrop=2\nkeep=3\n",
    );
    expect(runAwk(["{print}"], ctx({ stdin: "x\n" })).stdout).toBe("x\n");
    expect(runAwk(["{}"], ctx({ stdin: "x\n" })).stdout).toBe("");
    expect(
      runAwk(["{print 42; print unknownvar}"], ctx({ stdin: "x\n" })).stdout,
    ).toBe("42\n\n");
  });

  test("reads files and handles -- separator", () => {
    const dir = tempDir();
    const file = path.join(dir, "data.txt");
    fs.writeFileSync(file, "f1 f2\n");
    expect(runAwk(["{print $1}", "--", file], ctx({ cwd: dir })).stdout).toBe(
      "f1\n",
    );
  });
});

describe("sh builtins coverage: jq", () => {
  test("filters JSON and handles options", () => {
    const data = ctx({ stdin: '{"a":1,"b":{"c":2},"arr":[10,20]}' });
    expect(runJq([], data).stdout).toContain('"a": 1');
    expect(runJq(["-c", "."], data).stdout).toBe(
      '{"a":1,"b":{"c":2},"arr":[10,20]}\n',
    );
    expect(runJq(["-r", ".b.c"], data).stdout).toBe("2\n");
    expect(runJq(["-rc", ".arr"], data).stdout).toBe("[10,20]\n");
    expect(runJq(["-cr", ".arr[0]"], data).stdout).toBe("10\n");
    expect(runJq([".arr[-1]"], data).stdout).toBe("20\n");
    expect(runJq(['.["a"]'], data).stdout).toBe("1\n");
    expect(runJq([".arr[]"], data).stdout).toBe("10\n20\n");
    expect(runJq([".b | .c"], data).stdout).toBe("2\n");
    expect(runJq(["keys"], data).stdout).toContain('"a"');
    expect(runJq(["length"], data).stdout).toBe("3\n");
    expect(runJq(["type"], data).stdout).toBe('"object"\n');
    expect(runJq([".missing"], data).stdout).toBe("null\n");
    expect(runJq(["-s", "."], ctx({ stdin: "1\n2\n" })).stdout).toBe(
      "[\n  1,\n  2\n]\n",
    );
    expect(runJq(["keys"], ctx({ stdin: "[1,2]" })).stdout).toContain("0");
    expect(runJq(["length"], ctx({ stdin: '"abc"' })).stdout).toBe("3\n");
    expect(runJq(["length"], ctx({ stdin: "true" })).stdout).toBe("0\n");
    expect(runJq(["type"], ctx({ stdin: "null" })).stdout).toBe('"null"\n');
    expect(runJq(["type"], ctx({ stdin: "[1]" })).stdout).toBe('"array"\n');
    expect(runJq([".x"], ctx({ stdin: "[1,2]" })).stdout).toBe("null\n");
    expect(runJq(["[0]"], ctx({ stdin: "[1,2]" })).stdout).toBe("1\n");
    expect(runJq(["keys"], ctx({ stdin: "5" })).stdout).toBe("null\n");
    expect(runJq(["length"], ctx({ stdin: "5" })).stdout).toBe("0\n");
    expect(runJq(["[]"], ctx({ stdin: '{"a":1}' })).stdout).toBe("1\n");
  });

  test("handles NDJSON, parse errors, and files", () => {
    expect(runJq(["."], ctx({ stdin: '{"a":1}\n{"b":2}\n' })).stdout).toContain(
      '"b": 2',
    );
    const parseErr = runJq(["."], ctx({ stdin: "not json" }));
    expect(parseErr.exitCode).toBe(4);
    expect(parseErr.stderr).toContain("parse error");

    const dir = tempDir();
    const file = path.join(dir, "data.json");
    fs.writeFileSync(file, '{"x":7}');
    expect(runJq([".x", file], ctx({ cwd: dir })).stdout).toBe("7\n");
    expect(runJq([".x", "-"], ctx({ cwd: dir, stdin: '{"x":8}' })).stdout).toBe(
      "8\n",
    );
    const missing = runJq(
      [".x", path.join(dir, "missing.json")],
      ctx({ cwd: dir }),
    );
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("jq:");
    expect(runJq(["."], ctx({ stdin: "   " })).stdout).toBe("");
  });
});

describe("sh builtins coverage: outline, slice, diff, sed", () => {
  test("outline reports declarations and misses", () => {
    const dir = tempDir();
    const file = path.join(dir, "a.ts");
    fs.writeFileSync(
      file,
      [
        "# Heading",
        "function foo() {}",
        "class Bar {}",
        "plain line",
        "## Sub",
      ].join("\n"),
    );
    const out = runOutline([file], ctx({ cwd: dir }));
    expect(out.stdout).toContain("L1: # Heading");
    expect(out.stdout).toContain("function foo");
    const plain = path.join(dir, "plain.txt");
    fs.writeFileSync(plain, "nothing here\n");
    expect(runOutline([plain], ctx({ cwd: dir })).stdout).toContain(
      "no structural headings",
    );
    expect(runOutline([], ctx({ cwd: dir })).exitCode).toBe(2);
    const blocked = runOutline(
      [path.join(dir, "..", "x.ts")],
      ctx({ cwd: dir, root: dir }),
    );
    expect(blocked.exitCode).toBe(1);
  });

  test("slice handles ranges and errors", () => {
    const dir = tempDir();
    const file = path.join(dir, "lines.txt");
    fs.writeFileSync(file, "one\ntwo\nthree\nfour\n");
    expect(runSlice([`${file}:2-3`], ctx({ cwd: dir })).stdout).toBe(
      "L2: two\nL3: three\n",
    );
    expect(runSlice([`${file}:2`], ctx({ cwd: dir })).stdout).toContain(
      "L2: two",
    );
    expect(runSlice([file], ctx({ cwd: dir })).stdout).toContain("L1: one");
    expect(runSlice([`${file}:99-100`], ctx({ cwd: dir })).stdout).toBe("");
    expect(runSlice([], ctx({ cwd: dir })).exitCode).toBe(2);
    const blocked = runSlice(
      [path.join(dir, "..", "x.txt")],
      ctx({ cwd: dir, root: dir }),
    );
    expect(blocked.exitCode).toBe(1);
  });

  test("diff reports differences and errors", () => {
    const dir = tempDir();
    const a = path.join(dir, "a.txt");
    const b = path.join(dir, "b.txt");
    const c = path.join(dir, "c.txt");
    fs.writeFileSync(a, "same\ndiff1\nonly-a\n");
    fs.writeFileSync(b, "same\ndiff2\n");
    fs.writeFileSync(c, "same\ndiff1\nonly-a\n");
    expect(runDiff([a, c], ctx({ cwd: dir })).exitCode).toBe(0);
    const out = runDiff([a, b], ctx({ cwd: dir }));
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain("-diff1");
    expect(out.stdout).toContain("+diff2");
    expect(out.stdout).toContain("-only-a");
    expect(runDiff([a], ctx({ cwd: dir })).exitCode).toBe(2);
    const blocked = runDiff(
      [a, path.join(dir, "..", "x.txt")],
      ctx({ cwd: dir, root: dir }),
    );
    expect(blocked.exitCode).toBe(1);
  });

  test("sed handles ranges, substitutions, and errors", () => {
    const data = ctx({ stdin: "one\ntwo\nthree\n" });
    expect(runSed(["2,3p"], data).stdout).toBe("two\nthree\n");
    expect(runSed(["1,99p"], data).stdout).toBe("one\ntwo\nthree\n");
    expect(runSed(["s/o/O/g"], data).stdout).toBe("One\ntwO\nthree\n");
    expect(runSed(["-n", "s/o/O/g"], data).stdout).toBe("One\ntwO\n");
    expect(runSed(["-e", "s/t/T/"], data).stdout).toBe("one\nTwo\nThree\n");
    expect(runSed(["s/\\t/X/"], ctx({ stdin: "a\tb\n" })).stdout).toBe("aXb\n");
    expect(runSed(["s/a/b/"], data).stdout).toBe("one\ntwo\nthree\n");
    expect(runSed(["bad"], data).exitCode).toBe(2);
    expect(runSed([], data).exitCode).toBe(2);
    const dir = tempDir();
    const file = path.join(dir, "in.txt");
    fs.writeFileSync(file, "foo\n");
    expect(runSed(["s/foo/bar/", file], ctx({ cwd: dir })).stdout).toBe(
      "bar\n",
    );
    const blocked = runSed(
      ["s/a/b/", path.join(dir, "..", "x.txt")],
      ctx({ cwd: dir, root: dir }),
    );
    expect(blocked.exitCode).toBe(1);
    expect(runSed(["-e"], data).exitCode).toBe(2);
    expect(runSed(["--quiet", "s/a/b/"], data).stdout).toBe("");
  });
});

describe("sh builtins coverage extras 2", () => {
  test("cut reads files and awk handles bare statements", () => {
    const dir = tempDir();
    const file = path.join(dir, "data.txt");
    fs.writeFileSync(file, "a:b:c\nd:e:f\n");
    expect(runCut(["-d:", "-f", "2", file], ctx({ cwd: dir })).stdout).toBe(
      "b\ne\n",
    );

    expect(runAwk(["print $1"], ctx({ stdin: "hello world\n" })).stdout).toBe(
      "hello\n",
    );
    expect(runAwk(['BEGIN {printf "plain"}'], ctx({ stdin: "" })).stdout).toBe(
      "plain\n",
    );
    expect(runAwk(["{print }"], ctx({ stdin: "line\n" })).stdout).toBe(
      "line\n",
    );
  });

  test("jq returns null for missing keys on non-objects", () => {
    expect(runJq(['.[0]["a"]'], ctx({ stdin: "[5]" })).stdout).toBe("null\n");
    expect(runJq([".a"], ctx({ stdin: "5" })).stdout).toBe("null\n");
  });
});
