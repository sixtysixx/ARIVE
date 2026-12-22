import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expandGlob, runShellCommand } from "../src/local/sh/shell.js";

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-shell-posix-"));
  fs.writeFileSync(path.join(dir, "a.ts"), "one\ntwo\nthree\n");
  fs.writeFileSync(path.join(dir, "b.ts"), "bee\n");
  fs.writeFileSync(path.join(dir, "c.txt"), "see\n");
  fs.writeFileSync(path.join(dir, "a+b1.ts"), "plus\n");
  fs.writeFileSync(path.join(dir, ".hidden.ts"), "hidden\n");
  fs.mkdirSync(path.join(dir, "sub", "deep"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sub", "d.ts"), "dee\n");
  fs.writeFileSync(path.join(dir, "sub", "deep", "e.ts"), "eee\n");
  fs.mkdirSync(path.join(dir, ".hdir"));
  fs.writeFileSync(path.join(dir, ".hdir", "x.ts"), "hidden dir\n");
  return dir;
}

describe("sh shell posix: glob expansion", () => {
  test("expands *, ?, [] classes, and recursive ** in commands", async () => {
    const dir = tempDir();
    expect((await runShellCommand("echo *.ts", dir)).stdout).toBe(
      "a+b1.ts a.ts b.ts\n",
    );
    expect((await runShellCommand("echo ?.ts", dir)).stdout).toBe(
      "a.ts b.ts\n",
    );
    expect((await runShellCommand("echo [ab].ts", dir)).stdout).toBe(
      "a.ts b.ts\n",
    );
    expect((await runShellCommand("echo [!a]*.ts", dir)).stdout).toBe("b.ts\n");
    expect((await runShellCommand("echo a+b?.ts", dir)).stdout).toBe(
      "a+b1.ts\n",
    );
    expect((await runShellCommand("echo */*.ts", dir)).stdout).toBe(
      "sub/d.ts\n",
    );
    expect((await runShellCommand("echo **/*.ts", dir)).stdout).toBe(
      "a+b1.ts a.ts b.ts sub/d.ts sub/deep/e.ts\n",
    );
    expect((await runShellCommand("echo */*.ts", dir)).stdout).not.toContain(
      ".hdir",
    );
  });

  test("keeps literals for unclosed classes, no matches, quotes, and invalid classes", async () => {
    const dir = tempDir();
    expect((await runShellCommand("echo [abc.ts", dir)).stdout).toBe(
      "[abc.ts\n",
    );
    expect((await runShellCommand("echo zzz*.ts", dir)).stdout).toBe(
      "zzz*.ts\n",
    );
    expect((await runShellCommand('echo "*.ts"', dir)).stdout).toBe("*.ts\n");
    expect((await runShellCommand("echo '*.ts'", dir)).stdout).toBe("*.ts\n");
    expect((await runShellCommand("echo \\*.ts", dir)).stdout).toBe("*.ts\n");
    expect((await runShellCommand("echo [z-a]", dir)).stdout).toBe("[z-a]\n");
    expect((await runShellCommand("echo [ab]*.ts", dir)).stdout).toBe(
      "a+b1.ts a.ts b.ts\n",
    );
    expect((await runShellCommand("echo .*.ts", dir)).stdout).toBe(
      ".hidden.ts\n",
    );
  });

  test("expands tilde for unquoted tokens", async () => {
    const dir = tempDir();
    const home = os.homedir();
    expect((await runShellCommand("echo ~", dir)).stdout).toBe(`${home}\n`);
    expect((await runShellCommand("echo ~/x", dir)).stdout).toBe(
      `${path.join(home, "x")}\n`,
    );
    expect((await runShellCommand("echo ~foo", dir)).stdout).toBe("~foo\n");
    expect((await runShellCommand('echo "~"', dir)).stdout).toBe("~\n");
  });
});

describe("sh shell posix: expandGlob helper", () => {
  test("handles literal, missing, and non-directory paths", () => {
    const dir = tempDir();
    expect(expandGlob(".", dir)).toEqual(["."]);
    expect(expandGlob("missing/zzz.ts", dir)).toEqual([]);
    expect(expandGlob("sub/*.ts", dir)).toEqual(["sub/d.ts"]);
    expect(expandGlob("a.ts/nested", dir)).toEqual([]);
    expect(expandGlob(".*.ts", dir)).toEqual([".hidden.ts"]);
    expect(expandGlob("/", dir)).toEqual(["/"]);
  });

  test("handles drive-letter and unix-absolute prefixes", () => {
    const dir = tempDir();
    const fwd = dir.replace(/\\/g, "/");
    if (process.platform === "win32") {
      const matches = expandGlob(`${fwd}/a*.ts`, dir);
      expect(matches).toContain(`${fwd}/a.ts`);
    } else {
      expect(expandGlob("C:/nope/*.ts", dir)).toEqual([]);
      const matches = expandGlob(`${fwd}/a*.ts`, dir);
      expect(matches).toContain(`${fwd}/a.ts`);
    }
  });

  test("filters matches that escape the allowed root", () => {
    const dir = tempDir();
    const root = path.join(dir, "sub");
    expect(expandGlob("*.ts", root, root)).toEqual(["d.ts"]);
    expect(expandGlob("../a.ts", root, root)).toEqual([]);
    expect(expandGlob("../*.ts", dir, root)).toEqual([]);
  });
});

describe("sh shell posix: input redirection", () => {
  test("reads stdin from files, /dev/null, and reports missing files", async () => {
    const dir = tempDir();
    expect((await runShellCommand("wc -l < a.ts", dir)).stdout).toBe("3\n");
    expect((await runShellCommand("head -n 1 < a.ts", dir)).stdout).toBe(
      "one\n",
    );
    const missing = await runShellCommand("cat < missing.ts", dir);
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("missing.ts");
    const devNull = await runShellCommand("cat < /dev/null", dir);
    expect(devNull.stdout).toBe("");
    expect(devNull.exitCode).toBe(0);
    const noTarget = await runShellCommand("echo <", dir).then(
      () => "resolved",
      (err: Error) => err.message,
    );
    expect(noTarget).toContain("missing redirect target after '<'");
  });
});
