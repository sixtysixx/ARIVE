import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  dispatchStandardBuiltin,
  runFd,
  runLs,
  runSearchBuiltin,
} from "../src/local/sh/builtins_fs.js";
import type { BuiltinCtx } from "../src/local/sh/builtins.js";

function tempTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arive-builtinsfs-"));
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, ".hiddendir"), { recursive: true });
  fs.mkdirSync(path.join(root, "emptydir"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "a.ts"),
    "hello world\nHELLO again\nplain\n",
  );
  fs.writeFileSync(path.join(root, "b.ts"), "hello b\n");
  fs.writeFileSync(path.join(root, "c.txt"), "hello txt\n");
  fs.writeFileSync(path.join(root, ".hidden.txt"), "hello hidden\n");
  fs.writeFileSync(path.join(root, "sub", "d.ts"), "hello deep\n");
  fs.writeFileSync(
    path.join(root, "node_modules", "skip.ts"),
    "hello skipped\n",
  );
  fs.writeFileSync(path.join(root, "bin.dat"), Buffer.from([104, 0, 105]));
  return root;
}

function ctx(root: string, over: Partial<BuiltinCtx> = {}): BuiltinCtx {
  return { cwd: root, env: {}, stdin: "", ...over };
}

describe("sh builtins_fs coverage: search", () => {
  test("runSearchBuiltin validates patterns and regexes", () => {
    const root = tempTree();
    expect(runSearchBuiltin(true, [], ctx(root)).exitCode).toBe(2);
    expect(runSearchBuiltin(false, ["["], ctx(root)).exitCode).toBe(2);
  });

  test("runSearchBuiltin handles stdin with line numbers, counts, and files-only", () => {
    const root = tempTree();
    const stdin = "alpha\nbeta\nalpha two\n";
    const withLines = runSearchBuiltin(
      false,
      ["-n", "alpha"],
      ctx(root, { stdin }),
    );
    expect(withLines.stdout).toBe("1:alpha\n3:alpha two\n");
    expect(
      runSearchBuiltin(false, ["-c", "alpha"], ctx(root, { stdin })).stdout,
    ).toBe("2\n");
    expect(
      runSearchBuiltin(false, ["-l", "alpha"], ctx(root, { stdin })).stdout,
    ).toBe("");
    expect(
      runSearchBuiltin(false, ["zzz"], ctx(root, { stdin })).exitCode,
    ).toBe(1);
  });

  test("runSearchBuiltin searches files with flags", () => {
    const root = tempTree();
    const c = ctx(root);
    const basic = runSearchBuiltin(true, ["hello", "a.ts"], c);
    expect(basic.stdout).toBe("1:hello world\n2:HELLO again\n");
    const noLines = runSearchBuiltin(true, ["-N", "hello", "a.ts"], c);
    expect(noLines.stdout).toBe("hello world\nHELLO again\n");
    expect(runSearchBuiltin(true, ["-i", "hello", "a.ts"], c).stdout).toContain(
      "HELLO again",
    );
    expect(runSearchBuiltin(true, ["hello", "a.ts"], c).stdout).toContain(
      "HELLO again",
    );
    expect(runSearchBuiltin(true, ["-S", "HELLO", "a.ts"], c).stdout).toBe(
      "2:HELLO again\n",
    );
    expect(runSearchBuiltin(true, ["-F", "hello.", "a.ts"], c).exitCode).toBe(
      1,
    );
    expect(runSearchBuiltin(false, ["-Fn", "hello", "a.ts"], c).stdout).toBe(
      "1:hello world\n",
    );
    expect(runSearchBuiltin(false, ["-i", "hello", "a.ts"], c).exitCode).toBe(
      0,
    );

    const dirSearch = runSearchBuiltin(true, ["hello", "."], c);
    expect(dirSearch.stdout).toContain("a.ts");
    expect(dirSearch.stdout).not.toContain("node_modules");
    expect(dirSearch.stdout).not.toContain(".hidden");

    const typed = runSearchBuiltin(true, ["-t", "ts", "hello", "."], c);
    expect(typed.stdout).toContain("a.ts");
    expect(typed.stdout).not.toContain("c.txt");
    expect(
      runSearchBuiltin(true, ["--type", "ts", "hello", "."], c).stdout,
    ).toContain("a.ts");

    const multi = runSearchBuiltin(
      false,
      ["-c", "-e", "hello", "-e", "HELLO", "a.ts"],
      c,
    );
    expect(multi.stdout).toContain("hello:");
    expect(
      runSearchBuiltin(true, ["--regexp", "hello", "a.ts"], c).stdout,
    ).toContain("hello");
    expect(
      runSearchBuiltin(true, ["--fixed-strings", "hello", "a.ts"], c).exitCode,
    ).toBe(0);
    expect(
      runSearchBuiltin(true, ["--ignore-case", "hello", "a.ts"], c).exitCode,
    ).toBe(0);
    expect(
      runSearchBuiltin(true, ["--line-number", "hello", "a.ts"], c).exitCode,
    ).toBe(0);
    expect(
      runSearchBuiltin(true, ["--no-line-number", "hello", "a.ts"], c).exitCode,
    ).toBe(0);
    expect(
      runSearchBuiltin(
        true,
        ["-I", "--no-heading", "-r", "-R", "hello", "a.ts"],
        c,
      ).exitCode,
    ).toBe(0);
    expect(
      runSearchBuiltin(true, ["--files-with-matches", "hello", "a.ts"], c)
        .stdout,
    ).toBe("a.ts\n");
    expect(runSearchBuiltin(true, ["-l", "hello", "."], c).stdout).toContain(
      "a.ts",
    );
    expect(runSearchBuiltin(true, ["--count", "hello", "a.ts"], c).stdout).toBe(
      "a.ts:2\n",
    );
    expect(runSearchBuiltin(true, ["-c", "hello", "."], c).stdout).toContain(
      "a.ts:2",
    );
    expect(
      runSearchBuiltin(
        true,
        ["--counts", "-e", "hello", "-e", "HELLO", "a.ts"],
        c,
      ).stdout,
    ).toContain("HELLO:");
    expect(runSearchBuiltin(true, ["-e", "hello", "a.ts"], c).exitCode).toBe(0);
    expect(runSearchBuiltin(true, ["hello", "bin.dat"], c).stdout).toBe("");
    expect(runSearchBuiltin(true, ["hello", "missing.ts"], c).exitCode).toBe(2);
    expect(
      runSearchBuiltin(true, ["hello", path.join(root, "..", "x")], {
        ...c,
        root,
      }).exitCode,
    ).toBe(1);
  });
});

describe("sh builtins_fs coverage: fd and ls", () => {
  test("runFd filters files and directories", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(runFd([], c).stdout).toContain("a.ts");
    expect(runFd(["-H"], c).stdout).toContain(".hidden.txt");
    expect(runFd(["--no-ignore"], c).stdout).toContain("skip.ts");
    expect(runFd(["-e", "ts"], c).stdout).not.toContain("c.txt");
    expect(runFd(["--extension", "ts"], c).stdout).not.toContain("c.txt");
    expect(runFd(["-t", "d"], c).stdout).toContain("sub");
    expect(runFd(["-t", "f"], c).stdout).toContain("a.ts");
    expect(runFd(["-t", "bogus"], c).stdout).toContain("a.ts");
    expect(runFd(["--type", "f"], c).stdout).toContain("a.ts");
    expect(runFd(["a\\.ts"], c).stdout).toBe("a.ts\n");
    expect(runFd(["sub"], c).stdout).toContain("d.ts");
    expect(runFd(["d\\.ts", "sub"], c).stdout).toContain("d.ts");
    expect(runFd(["x", "missing-dir"], c).exitCode).toBe(1);
    expect(
      runFd(["x", path.join(root, "..", "escape")], { ...c, root }).exitCode,
    ).toBe(1);
  });

  test("runLs lists files and directories", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(runLs([], c).stdout).toContain("a.ts");
    expect(runLs(["-a"], c).stdout).toContain(".hidden.txt");
    expect(runLs(["-l"], c).stdout).toContain("d ");
    expect(runLs(["-al"], c).stdout).toContain(".hidden.txt");
    expect(runLs(["a.ts"], c).stdout).toBe("a.ts\n");
    expect(runLs(["-l", "a.ts"], c).stdout).toContain("a.ts");
    expect(runLs(["missing"], c).exitCode).toBe(2);
    expect(runLs([path.join(root, "..", "x")], { ...c, root }).exitCode).toBe(
      1,
    );
    expect(runLs(["emptydir"], c).stdout).toBe("");
  });
});

describe("sh builtins_fs coverage: simple commands", () => {
  test("echo, pwd, true, false, export, unset, env, basename, dirname", () => {
    const root = tempTree();
    const c = ctx(root, { env: { FOO: "bar" } });
    expect(dispatchStandardBuiltin("echo", ["hi", "there"], c)?.stdout).toBe(
      "hi there\n",
    );
    expect(dispatchStandardBuiltin("echo", ["-n", "hi"], c)?.stdout).toBe("hi");
    expect(dispatchStandardBuiltin("pwd", [], c)?.stdout).toBe(`${root}\n`);
    expect(dispatchStandardBuiltin("true", [], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin(":", [], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("false", [], c)?.exitCode).toBe(1);
    expect(
      dispatchStandardBuiltin("export", ["A=1", "BAD"], c)?.envUpdates,
    ).toEqual({
      A: "1",
    });
    expect(dispatchStandardBuiltin("unset", ["FOO"], c)?.envUpdates).toEqual({
      FOO: undefined,
    });
    expect(dispatchStandardBuiltin("env", [], c)?.stdout).toContain("FOO=bar");
    expect(
      dispatchStandardBuiltin("basename", ["/x/y/file.ts", ".ts"], c)?.stdout,
    ).toBe("file\n");
    expect(dispatchStandardBuiltin("basename", [], c)?.stdout).toBe("\n");
    expect(
      dispatchStandardBuiltin("dirname", ["/x/y/file.ts"], c)?.stdout,
    ).toContain("y");
    expect(dispatchStandardBuiltin("dirname", [], c)?.stdout).toBe(".\n");
    expect(dispatchStandardBuiltin("realpath", ["a.ts"], c)?.stdout).toContain(
      "a.ts",
    );
    expect(dispatchStandardBuiltin("realpath", ["missing"], c)?.exitCode).toBe(
      1,
    );
    expect(dispatchStandardBuiltin("unknown-cmd", [], c)).toBeNull();
  });

  test("cd, cat, head, tail, wc, nl, compact", () => {
    const root = tempTree();
    const c = ctx(root, { stdin: "one two\nthree\n" });
    expect(dispatchStandardBuiltin("cd", [], c)?.cwdChange).toBe(root);
    expect(dispatchStandardBuiltin("cd", ["sub"], c)?.cwdChange).toBe(
      path.join(root, "sub"),
    );
    expect(dispatchStandardBuiltin("cd", ["missing"], c)?.exitCode).toBe(1);
    expect(dispatchStandardBuiltin("cd", ["a.ts"], c)?.exitCode).toBe(1);
    expect(
      dispatchStandardBuiltin("cd", [path.join(root, "..", "x")], {
        ...c,
        root,
      })?.exitCode,
    ).toBe(1);

    expect(dispatchStandardBuiltin("cat", [], c)?.stdout).toBe(
      "one two\nthree\n",
    );
    expect(dispatchStandardBuiltin("cat", ["a.ts"], c)?.stdout).toContain(
      "hello world",
    );
    expect(dispatchStandardBuiltin("cat", ["missing"], c)?.exitCode).toBe(1);
    expect(dispatchStandardBuiltin("cat", ["-n", "a.ts"], c)?.stdout).toContain(
      "hello",
    );

    expect(dispatchStandardBuiltin("head", ["-n", "1"], c)?.stdout).toBe(
      "one two\n",
    );
    expect(dispatchStandardBuiltin("head", ["-1"], c)?.stdout).toBe(
      "one two\n",
    );
    expect(dispatchStandardBuiltin("head", ["-n1"], c)?.stdout).toBe(
      "one two\n",
    );
    expect(dispatchStandardBuiltin("head", ["--lines", "1"], c)?.stdout).toBe(
      "one two\n",
    );
    expect(dispatchStandardBuiltin("head", ["a.ts"], c)?.stdout).toContain(
      "hello world",
    );
    expect(dispatchStandardBuiltin("tail", ["-n", "1"], c)?.stdout).toBe(
      "three\n",
    );
    expect(dispatchStandardBuiltin("tail", ["-1"], c)?.stdout).toBe("three\n");

    expect(dispatchStandardBuiltin("wc", ["-l"], c)?.stdout).toContain("2");
    expect(dispatchStandardBuiltin("wc", ["-w"], c)?.stdout).toContain("3");
    expect(dispatchStandardBuiltin("wc", ["-c"], c)?.stdout).toContain("14");
    expect(dispatchStandardBuiltin("wc", [], c)?.stdout).toContain("2 3 14");
    expect(dispatchStandardBuiltin("wc", ["-l", "a.ts"], c)?.stdout).toContain(
      "a.ts",
    );
    expect(
      dispatchStandardBuiltin("wc", ["a.ts", "b.ts"], c)?.stdout,
    ).toContain("total");
    expect(dispatchStandardBuiltin("wc", ["missing"], c)?.exitCode).toBe(1);

    expect(dispatchStandardBuiltin("nl", [], c)?.stdout).toContain(
      "     1\tone two",
    );
    expect(dispatchStandardBuiltin("nl", [], ctx(root))?.stdout).toBe("");
    expect(dispatchStandardBuiltin("compact", [], c)?.stdout).toContain(
      "one two",
    );
    expect(dispatchStandardBuiltin("compact", ["a.ts"], c)?.stdout).toContain(
      "hello",
    );
    expect(dispatchStandardBuiltin("compact", ["missing"], c)?.exitCode).toBe(
      1,
    );
  });

  test("sort, uniq, stat, du", () => {
    const root = tempTree();
    const c = ctx(root, { stdin: "b\na\n10\n2\na\n" });
    expect(dispatchStandardBuiltin("sort", [], c)?.stdout).toBe(
      "10\n2\na\na\nb\n",
    );
    expect(
      dispatchStandardBuiltin("sort", ["-r"], c)?.stdout.split("\n")[0],
    ).toBe("b");
    expect(
      dispatchStandardBuiltin("sort", ["-n"], c)?.stdout.split("\n").at(-2),
    ).toBe("10");
    expect(
      dispatchStandardBuiltin("sort", ["-u"], c)
        ?.stdout.split("\n")
        .filter((l) => l === "a").length,
    ).toBe(1);
    expect(dispatchStandardBuiltin("sort", ["-rnu"], c)?.stdout).toContain(
      "10",
    );
    expect(dispatchStandardBuiltin("sort", ["a.ts"], c)?.exitCode).toBe(0);

    const uniqCtx = ctx(root, { stdin: "x\nx\ny\n" });
    expect(dispatchStandardBuiltin("uniq", [], uniqCtx)?.stdout).toBe("x\ny\n");
    expect(dispatchStandardBuiltin("uniq", ["-c"], uniqCtx)?.stdout).toContain(
      "   2 x",
    );
    expect(dispatchStandardBuiltin("uniq", ["a.ts"], uniqCtx)?.exitCode).toBe(
      0,
    );
    expect(
      dispatchStandardBuiltin("uniq", ["missing"], uniqCtx)?.exitCode,
    ).toBe(1);

    expect(dispatchStandardBuiltin("stat", ["a.ts"], c)?.stdout).toContain(
      "type=file",
    );
    expect(dispatchStandardBuiltin("stat", ["sub"], c)?.stdout).toContain(
      "type=dir",
    );
    expect(dispatchStandardBuiltin("stat", ["missing"], c)?.exitCode).toBe(1);
    expect(dispatchStandardBuiltin("stat", [], c)?.stdout).toBe("");
    expect(dispatchStandardBuiltin("du", ["a.ts"], c)?.stdout).toContain("K");
    expect(dispatchStandardBuiltin("du", ["."], c)?.stdout).toContain("K\t.");
    expect(dispatchStandardBuiltin("du", ["missing"], c)?.exitCode).toBe(1);
  });

  test("file mutation commands", () => {
    const root = tempTree();
    const written: string[] = [];
    const c = ctx(root, {
      onWriteFile: (abs) => written.push(abs),
      stdin: "data\n",
    });

    expect(dispatchStandardBuiltin("mkdir", ["newdir"], c)?.exitCode).toBe(0);
    expect(fs.existsSync(path.join(root, "newdir"))).toBe(true);
    expect(
      dispatchStandardBuiltin("mkdir", [path.join(root, "..", "x")], {
        ...c,
        root,
      })?.exitCode,
    ).toBe(1);

    expect(dispatchStandardBuiltin("touch", ["newfile.txt"], c)?.exitCode).toBe(
      0,
    );
    expect(fs.existsSync(path.join(root, "newfile.txt"))).toBe(true);
    expect(dispatchStandardBuiltin("touch", ["newfile.txt"], c)?.exitCode).toBe(
      0,
    );
    expect(
      dispatchStandardBuiltin("touch", [path.join(root, "..", "x")], {
        ...c,
        root,
      })?.exitCode,
    ).toBe(1);

    expect(dispatchStandardBuiltin("rm", ["newfile.txt"], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("rm", ["missing-file"], c)?.exitCode).toBe(
      1,
    );
    expect(
      dispatchStandardBuiltin("rm", ["-f", "missing-file"], c)?.exitCode,
    ).toBe(0);
    expect(dispatchStandardBuiltin("rm", ["-r", "newdir"], c)?.exitCode).toBe(
      0,
    );
    expect(dispatchStandardBuiltin("rm", ["-R", "emptydir"], c)?.exitCode).toBe(
      0,
    );

    expect(
      dispatchStandardBuiltin("cp", ["a.ts", "copy.ts"], c)?.exitCode,
    ).toBe(0);
    expect(fs.existsSync(path.join(root, "copy.ts"))).toBe(true);
    expect(
      dispatchStandardBuiltin("mv", ["copy.ts", "moved.ts"], c)?.exitCode,
    ).toBe(0);
    expect(fs.existsSync(path.join(root, "moved.ts"))).toBe(true);
    expect(dispatchStandardBuiltin("cp", ["a.ts"], c)?.exitCode).toBe(1);
    expect(
      dispatchStandardBuiltin("cp", ["missing.ts", "x.ts"], c)?.exitCode,
    ).toBe(1);

    expect(dispatchStandardBuiltin("tee", ["out.txt"], c)?.stdout).toBe(
      "data\n",
    );
    expect(fs.readFileSync(path.join(root, "out.txt"), "utf8")).toBe("data\n");
    expect(dispatchStandardBuiltin("tee", ["-a", "out.txt"], c)?.exitCode).toBe(
      0,
    );
    expect(fs.readFileSync(path.join(root, "out.txt"), "utf8")).toBe(
      "data\ndata\n",
    );
    expect(
      dispatchStandardBuiltin("tee", [path.join(root, "..", "x")], {
        ...c,
        root,
      })?.exitCode,
    ).toBe(1);
    expect(written.length).toBeGreaterThan(0);
  });

  test("dispatches delegated builtins", () => {
    const root = tempTree();
    const c = ctx(root, { stdin: "hello\n" });
    expect(dispatchStandardBuiltin("rg", ["hello"], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("grep", ["hello"], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("fd", [], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("find", [], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("ls", [], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("cut", ["-c", "1"], c)?.stdout).toBe("h\n");
    expect(dispatchStandardBuiltin("tr", ["a-z", "A-Z"], c)?.stdout).toBe(
      "HELLO\n",
    );
    expect(dispatchStandardBuiltin("awk", ["{print $1}"], c)?.stdout).toBe(
      "hello\n",
    );
    expect(
      dispatchStandardBuiltin("jq", ["."], ctx(root, { stdin: '{"a":1}' }))
        ?.stdout,
    ).toContain('"a": 1');
    expect(dispatchStandardBuiltin("sed", ["s/h/H/"], c)?.stdout).toBe(
      "Hello\n",
    );
    expect(dispatchStandardBuiltin("diff", ["a.ts", "b.ts"], c)?.exitCode).toBe(
      1,
    );
    expect(dispatchStandardBuiltin("outline", ["a.ts"], c)?.exitCode).toBe(0);
    expect(dispatchStandardBuiltin("slice", ["a.ts:1-1"], c)?.stdout).toContain(
      "L1:",
    );
  });
});

describe("sh builtins_fs coverage extras 2", () => {
  test("fd tolerates a file as search root and dotted extensions", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(runFd(["x", "a.ts"], c).stdout).toBe("");
    expect(runFd(["-e", ".ts"], c).stdout).not.toContain("c.txt");
    expect(runFd(["--extension", ".ts"], c).stdout).not.toContain("c.txt");
  });

  test("combined short flags in search are parsed", () => {
    const root = tempTree();
    const c = ctx(root);
    expect(runSearchBuiltin(true, ["-Fi", "hello", "a.ts"], c).exitCode).toBe(
      0,
    );
    expect(
      runSearchBuiltin(true, ["-nN", "hello", "a.ts"], c).stdout,
    ).not.toContain(":");
    expect(runSearchBuiltin(true, ["-Fl", "hello", "a.ts"], c).stdout).toBe(
      "a.ts\n",
    );
    expect(runSearchBuiltin(true, ["-Fc", "hello", "a.ts"], c).stdout).toBe(
      "a.ts:2\n",
    );
  });

  test("unreadable files are skipped during search", () => {
    const root = tempTree();
    const c = ctx(root);
    const readFile = (abs: string): Buffer => {
      if (abs.endsWith("a.ts")) throw new Error("read failed");
      return fs.readFileSync(abs);
    };
    const out = runSearchBuiltin(true, ["hello", "."], c, readFile);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("b.ts");
    expect(out.stdout).not.toContain("a.ts");
  });
});
