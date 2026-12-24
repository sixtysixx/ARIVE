import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ExecOptions, ExecResult } from "../src/core/exec.js";
import type { LocalTool } from "../src/core/results.js";
import {
  createVerifyTools,
  type VerifyDeps,
} from "../src/local/verify/tools.js";

const tempRoots: string[] = [];

function tempDir(prefix = "arive-verify-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempRoots) fs.rmSync(dir, { recursive: true, force: true });
});

interface RunCall {
  command: string;
  args: string[];
  options?: ExecOptions;
}

function makeRun(
  impl: (
    command: string,
    args: string[],
    options?: ExecOptions,
  ) => ExecResult | Promise<ExecResult>,
): {
  run: (
    command: string,
    args: string[],
    options?: ExecOptions,
  ) => Promise<ExecResult>;
  calls: RunCall[];
} {
  const calls: RunCall[] = [];
  const run = async (
    command: string,
    args: string[],
    options?: ExecOptions,
  ): Promise<ExecResult> => {
    calls.push({ command, args, options });
    return impl(command, args, options);
  };
  return { run, calls };
}

function exec(overrides: Partial<ExecResult> = {}): ExecResult {
  return {
    code: 0,
    stdout: "",
    stderr: "",
    truncated: false,
    signal: null,
    outcome: "exited",
    ...overrides,
  };
}

function fakeClock(): () => number {
  let value = 1_000;
  return () => {
    value += 25;
    return value;
  };
}

function toolsByName(deps?: VerifyDeps): Map<string, LocalTool> {
  return new Map(createVerifyTools(deps).map((tool) => [tool.name, tool]));
}

async function callTool(
  deps: VerifyDeps,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const tool = toolsByName(deps).get(name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return await tool.handler(args);
}

function body<T = Record<string, unknown>>(result: CallToolResult): T {
  const block = result.content[0];
  if (!block || block.type !== "text") {
    throw new Error("expected text content");
  }
  return JSON.parse(block.text) as T;
}

describe("verify tool surface", () => {
  test("exposes the Lean tools with short descriptions and a suggest chain", () => {
    const tools = createVerifyTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "verify_status",
      "verify_init",
      "verify_statement",
      "verify_lean",
    ]);
    for (const tool of tools) {
      expect(tool.description.length).toBeLessThan(80);
      expect(tool.suggest.useWhen.length).toBeGreaterThan(0);
    }
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("verify_status")?.suggest.next).toEqual([
      "verify_init",
      "verify_lean",
    ]);
    expect(byName.get("verify_init")?.suggest.next).toEqual([
      "verify_statement",
      "verify_lean",
    ]);
    expect(byName.get("verify_statement")?.suggest.next).toEqual([
      "verify_lean",
    ]);
    expect(byName.get("verify_lean")?.suggest.next).toBeUndefined();
  });

  test("honors ARIVE_*_BIN overrides and falls back for blank values", async () => {
    const overridden = makeRun(() => exec({ stdout: "v1\n" }));
    const result = await callTool(
      {
        run: overridden.run,
        env: {
          ARIVE_LEAN_BIN: " custom-lean ",
          ARIVE_LAKE_BIN: "custom-lake",
        },
        now: fakeClock(),
      },
      "verify_status",
      {},
    );
    expect(result.isError).toBeUndefined();
    expect(overridden.calls.map((call) => call.command)).toEqual([
      "custom-lean",
      "custom-lake",
    ]);
    expect(overridden.calls.map((call) => call.args)).toEqual([
      ["--version"],
      ["--version"],
    ]);
    expect(
      overridden.calls.every(
        (call) =>
          call.options?.timeoutMs === 5_000 &&
          call.options?.maxBytes === 64_000,
      ),
    ).toBe(true);

    const blank = makeRun(() => exec({ stdout: "v1\n" }));
    await callTool(
      {
        run: blank.run,
        env: { ARIVE_LEAN_BIN: "   ", ARIVE_LAKE_BIN: "" },
        now: fakeClock(),
      },
      "verify_status",
      {},
    );
    expect(blank.calls.map((call) => call.command)).toEqual(["lean", "lake"]);
  });

  test("returns errorResult when verify_lean's required path is missing", async () => {
    const { run } = makeRun(() => exec());
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_lean",
      {},
    );
    expect(result.isError).toBe(true);
    expect(body<{ error: string }>(result).error).toContain(
      "'path' is required for verify_lean",
    );
  });
});

describe("verify_status", () => {
  test("reports available versions from stdout and empty output", async () => {
    const { run } = makeRun((command) => {
      if (command === "lean") {
        return exec({ stdout: "\nLean (version 4.0.0)\nsecond line\n" });
      }
      return exec({ stdout: "", stderr: "" });
    });
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_status",
      {},
    );
    expect(result.isError).toBeUndefined();
    const payload = body<{
      ok: boolean;
      tools: Array<{
        name: string;
        available: boolean;
        version: string;
        install: string;
        error?: string;
      }>;
    }>(result);
    expect(payload.ok).toBe(true);
    const byName = new Map(payload.tools.map((entry) => [entry.name, entry]));
    expect(byName.get("lean")?.version).toBe("Lean (version 4.0.0)");
    expect(byName.get("lake")?.version).toBe("");
    for (const entry of payload.tools) {
      expect(entry.available).toBe(true);
      expect(entry.error).toBeUndefined();
      expect(entry.install).toBe("https://lean-lang.org/install/");
    }
  });

  test("falls back to stderr for the version", async () => {
    const { run } = makeRun((command) => {
      if (command === "lean") {
        return exec({ stdout: "", stderr: "Lean version from stderr\n" });
      }
      return exec({ stdout: "Lake version\n" });
    });
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_status",
      {},
    );
    const payload = body<{
      tools: Array<{ name: string; version: string }>;
    }>(result);
    const byName = new Map(payload.tools.map((entry) => [entry.name, entry]));
    expect(byName.get("lean")?.version).toBe("Lean version from stderr");
    expect(byName.get("lake")?.version).toBe("Lake version");
  });

  test("reports unavailable toolchains without setting isError", async () => {
    const stderrFail = makeRun((command) => {
      if (command === "lean") {
        return exec({ outcome: "exited", code: 1, stderr: "lean broke\n" });
      }
      return exec({ outcome: "timeout", code: null, stdout: "", stderr: "" });
    });
    const first = await callTool(
      { run: stderrFail.run, env: {}, now: fakeClock() },
      "verify_status",
      {},
    );
    expect(first.isError).toBeUndefined();
    const firstPayload = body<{
      ok: boolean;
      tools: Array<{
        name: string;
        available: boolean;
        version: string;
        error?: string;
      }>;
    }>(first);
    expect(firstPayload.ok).toBe(false);
    const firstByName = new Map(
      firstPayload.tools.map((entry) => [entry.name, entry]),
    );
    expect(firstByName.get("lean")?.error).toBe("lean broke");
    expect(firstByName.get("lake")?.error).toBe("timeout");
    for (const entry of firstPayload.tools) {
      expect(entry.available).toBe(false);
      expect(entry.version).toBe("");
    }

    const exitAndSpawn = makeRun((command) => {
      if (command === "lean") {
        return exec({ outcome: "exited", code: 2, stdout: "", stderr: "" });
      }
      return exec({
        outcome: "spawnError",
        code: null,
        stderr: "spawn error: ENOENT\n",
      });
    });
    const second = await callTool(
      { run: exitAndSpawn.run, env: {}, now: fakeClock() },
      "verify_status",
      {},
    );
    const secondPayload = body<{
      ok: boolean;
      tools: Array<{ name: string; error?: string }>;
    }>(second);
    expect(secondPayload.ok).toBe(false);
    const secondByName = new Map(
      secondPayload.tools.map((entry) => [entry.name, entry]),
    );
    expect(secondByName.get("lean")?.error).toBe("exit code 2");
    expect(secondByName.get("lake")?.error).toBe("spawn error: ENOENT");
  });

  test("falls back to stdout when stderr is empty for unavailable toolchains", async () => {
    const { run } = makeRun((command) => {
      if (command === "lean") {
        return exec({
          outcome: "exited",
          code: 3,
          stdout: "stdout reason\n",
          stderr: "",
        });
      }
      return exec({ stdout: "ok\n" });
    });
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_status",
      {},
    );
    const payload = body<{
      ok: boolean;
      tools: Array<{ name: string; available: boolean; error?: string }>;
    }>(result);
    expect(payload.ok).toBe(false);
    const byName = new Map(payload.tools.map((entry) => [entry.name, entry]));
    expect(byName.get("lean")?.error).toBe("stdout reason");
    expect(byName.get("lake")?.available).toBe(true);
  });

  test("reports a rejected version check without hiding the other tool", async () => {
    const { run } = makeRun((command) => {
      if (command === "lean") {
        throw new Error("runner exploded");
      }
      return exec({ stdout: "Lake version\n" });
    });
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_status",
      {},
    );
    expect(result.isError).toBeUndefined();
    const payload = body<{
      ok: boolean;
      tools: Array<{
        name: string;
        available: boolean;
        version: string;
        error?: string;
      }>;
    }>(result);
    expect(payload.ok).toBe(false);
    const byName = new Map(payload.tools.map((entry) => [entry.name, entry]));
    expect(byName.get("lean")?.available).toBe(false);
    expect(byName.get("lean")?.version).toBe("");
    expect(byName.get("lean")?.error).toBe("runner exploded");
    expect(byName.get("lake")?.available).toBe(true);
    expect(byName.get("lake")?.version).toBe("Lake version");
  });
});

describe("verify_init", () => {
  test("creates the Lean test scaffold in a new directory with a sanitized name", async () => {
    const parent = tempDir();
    const project = path.join(parent, "my-project");
    const { run } = makeRun(() => exec());
    const deps = { run, env: {}, now: fakeClock() };
    const result = await callTool(deps, "verify_init", { path: project });
    expect(result.isError).toBeUndefined();
    const payload = body<{
      ok: boolean;
      path: string;
      name: string;
      created: string[];
      existing: string[];
    }>(result);
    expect(payload.ok).toBe(true);
    expect(payload.path).toBe(project);
    expect(payload.name).toBe("my_project");
    expect(payload.created).toEqual([
      "lean-toolchain",
      "lakefile.lean",
      "Test.lean",
    ]);
    expect(payload.existing).toEqual([]);
    expect(fs.readFileSync(path.join(project, "lean-toolchain"), "utf8")).toBe(
      "leanprover/lean4:stable\n",
    );
    expect(
      fs.readFileSync(path.join(project, "lakefile.lean"), "utf8"),
    ).toContain("package my_project");
    expect(fs.readFileSync(path.join(project, "Test.lean"), "utf8")).toContain(
      "lean_test_trivial",
    );

    const again = await callTool(deps, "verify_init", { path: project });
    const againPayload = body<{ created: string[]; existing: string[] }>(again);
    expect(againPayload.created).toEqual([]);
    expect(againPayload.existing).toEqual([
      "lean-toolchain",
      "lakefile.lean",
      "Test.lean",
    ]);
  });

  test("preserves existing files and fills only missing ones", async () => {
    const project = tempDir();
    fs.writeFileSync(path.join(project, "lakefile.lean"), "custom lakefile\n");
    fs.writeFileSync(path.join(project, "Test.lean"), "custom test\n");
    const { run } = makeRun(() => exec());
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_init",
      { path: project },
    );
    const payload = body<{ created: string[]; existing: string[] }>(result);
    expect(payload.created).toEqual(["lean-toolchain"]);
    expect(payload.existing).toEqual(["lakefile.lean", "Test.lean"]);
    expect(fs.readFileSync(path.join(project, "lakefile.lean"), "utf8")).toBe(
      "custom lakefile\n",
    );
    expect(fs.readFileSync(path.join(project, "Test.lean"), "utf8")).toBe(
      "custom test\n",
    );
  });

  test("sanitizes explicit names and falls back for blank names", async () => {
    const { run } = makeRun(() => exec());
    const deps = { run, env: {}, now: fakeClock() };
    const numeric = path.join(tempDir(), "numeric");
    const numericResult = await callTool(deps, "verify_init", {
      path: numeric,
      name: "123 tests",
    });
    expect(body<{ name: string }>(numericResult).name).toBe("_123_tests");

    const blank = path.join(tempDir(), "blank");
    const blankResult = await callTool(deps, "verify_init", {
      path: blank,
      name: "   ",
    });
    expect(body<{ name: string }>(blankResult).name).toBe("LeanTests");
  });

  test("rejects a file path and a missing path argument", async () => {
    const { run } = makeRun(() => exec());
    const deps = { run, env: {}, now: fakeClock() };
    const file = path.join(tempDir(), "not-a-dir");
    fs.writeFileSync(file, "");
    const fileResult = await callTool(deps, "verify_init", { path: file });
    expect(fileResult.isError).toBe(true);
    expect(body<{ error: string }>(fileResult).error).toBe(
      `Path is a file: ${file}.`,
    );

    const missing = await callTool(deps, "verify_init", {});
    expect(missing.isError).toBe(true);
    expect(body<{ error: string }>(missing).error).toContain(
      "'path' is required for verify_init",
    );
  });
});

describe("verify_statement", () => {
  test("checks a theorem declaration with a temporary sorry proof", async () => {
    const { run, calls } = makeRun(() => exec());
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_statement",
      { statement: "theorem add_zero (n : Nat) : n + 0 = n" },
    );
    expect(result.isError).toBeUndefined();
    const payload = body<{
      ok: boolean;
      statement: string;
      source: string;
      command: string[];
      cwd: string;
      exitCode: number | null;
      outcome: string;
      timedOut: boolean;
      durationMs: number;
      stdout: string;
      stderr: string;
    }>(result);
    expect(payload.ok).toBe(true);
    expect(payload.statement).toBe("theorem add_zero (n : Nat) : n + 0 = n");
    expect(payload.source).toBe(
      "theorem add_zero (n : Nat) : n + 0 = n := by sorry\n",
    );
    expect(payload.command[0]).toBe("lean");
    expect(payload.command[1]).toMatch(/Statement\.lean$/);
    expect(payload.cwd).toBe(path.dirname(payload.command[1]!));
    expect(payload.exitCode).toBe(0);
    expect(payload.outcome).toBe("exited");
    expect(payload.timedOut).toBe(false);
    expect(payload.durationMs).toBe(25);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("lean");
    expect(calls[0]?.args).toEqual([payload.command[1]]);
    expect(calls[0]?.options).toEqual({
      cwd: payload.cwd,
      timeoutMs: 120_000,
      maxBytes: 512_000,
    });
    expect(fs.existsSync(payload.command[1]!)).toBe(false);
  });

  test("checks a bare proposition and preserves a statement with a proof", async () => {
    const { run } = makeRun(() => exec());
    const deps = { run, env: {}, now: fakeClock() };
    const bare = await callTool(deps, "verify_statement", {
      statement: "∀ n : Nat, n + 0 = n",
    });
    expect(body<{ source: string }>(bare).source).toBe(
      "example : ∀ n : Nat, n + 0 = n := by sorry\n",
    );
    const proof = await callTool(deps, "verify_statement", {
      statement: "theorem t : True := trivial",
    });
    expect(body<{ source: string }>(proof).source).toBe(
      "theorem t : True := trivial\n",
    );
  });

  test("supports imports and Lake project context from a directory or file", async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "lakefile.lean"), "");
    const existing = path.join(root, "Existing.lean");
    fs.writeFileSync(existing, "");
    const { run } = makeRun(() => exec());
    const deps = { run, env: {}, now: fakeClock() };

    const imported = await callTool(deps, "verify_statement", {
      statement: "theorem t : True",
      path: root,
      imports: ["Existing"],
    });
    const importedPayload = body<{
      ok: boolean;
      command: string[];
      cwd: string;
      source: string;
    }>(imported);
    expect(importedPayload.ok).toBe(true);
    expect(importedPayload.command.slice(0, 3)).toEqual([
      "lake",
      "env",
      "lean",
    ]);
    expect(importedPayload.command[3]).toMatch(/Statement\.lean$/);
    expect(importedPayload.cwd).toBe(root);
    expect(importedPayload.source).toBe(
      "import Existing\n\ntheorem t : True := by sorry\n",
    );

    const fromFile = await callTool(deps, "verify_statement", {
      statement: "True",
      path: existing,
    });
    const fromFilePayload = body<{
      command: string[];
      cwd: string;
      source: string;
    }>(fromFile);
    expect(fromFilePayload.command.slice(0, 3)).toEqual([
      "lake",
      "env",
      "lean",
    ]);
    expect(fromFilePayload.cwd).toBe(root);
    expect(fromFilePayload.source).toBe("example : True := by sorry\n");

    const outsideDir = tempDir();
    const outsideFile = path.join(outsideDir, "Standalone.lean");
    fs.writeFileSync(outsideFile, "");
    const outside = await callTool(deps, "verify_statement", {
      statement: "True",
      path: outsideFile,
    });
    const outsidePayload = body<{ command: string[]; cwd: string }>(outside);
    expect(outsidePayload.command[0]).toBe("lean");
    expect(outsidePayload.command[1]).toMatch(/Statement\.lean$/);
    expect(outsidePayload.cwd).toBe(outsideDir);

    const emptyDir = tempDir();
    const noLake = await callTool(deps, "verify_statement", {
      statement: "True",
      path: emptyDir,
    });
    expect(noLake.isError).toBe(true);
    expect(body<{ error: string }>(noLake).error).toBe(
      `No lakefile.lean or lakefile.toml found for ${emptyDir}.`,
    );

    const missingPath = path.join(tempDir(), "missing.lean");
    const missing = await callTool(deps, "verify_statement", {
      statement: "True",
      path: missingPath,
    });
    expect(missing.isError).toBe(true);
    expect(body<{ error: string }>(missing).error).toBe(
      `Path not found: ${missingPath}.`,
    );

    const txt = path.join(tempDir(), "notes.txt");
    fs.writeFileSync(txt, "");
    const wrongExt = await callTool(deps, "verify_statement", {
      statement: "True",
      path: txt,
    });
    expect(wrongExt.isError).toBe(true);
    expect(body<{ error: string }>(wrongExt).error).toBe(
      `Expected a .lean file or a directory: ${txt}.`,
    );
  });

  test("marks elaboration errors and timeouts as failures", async () => {
    const nonzero = makeRun(() => exec({ code: 1, stderr: "type mismatch\n" }));
    const failed = await callTool(
      { run: nonzero.run, env: {}, now: fakeClock() },
      "verify_statement",
      { statement: "theorem bad : 1 = 2" },
    );
    expect(failed.isError).toBe(true);
    const failedPayload = body<{
      ok: boolean;
      exitCode: number | null;
      stderr: string;
    }>(failed);
    expect(failedPayload.ok).toBe(false);
    expect(failedPayload.exitCode).toBe(1);
    expect(failedPayload.stderr).toBe("type mismatch\n");

    const timed = makeRun(() =>
      exec({ outcome: "timeout", code: null, truncated: true }),
    );
    const timeoutResult = await callTool(
      { run: timed.run, env: {}, now: fakeClock() },
      "verify_statement",
      { statement: "True" },
    );
    expect(timeoutResult.isError).toBe(true);
    const timeoutPayload = body<{
      ok: boolean;
      timedOut: boolean;
      outcome: string;
      truncated: boolean;
    }>(timeoutResult);
    expect(timeoutPayload.ok).toBe(false);
    expect(timeoutPayload.timedOut).toBe(true);
    expect(timeoutPayload.outcome).toBe("timeout");
    expect(timeoutPayload.truncated).toBe(true);
  });

  test("reports a spawn error with the Lean install link", async () => {
    const { run } = makeRun(() =>
      exec({
        outcome: "spawnError",
        code: null,
        stderr: "spawn error: ENOENT\n",
      }),
    );
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_statement",
      { statement: "True" },
    );
    expect(result.isError).toBe(true);
    const payload = body<{
      error: string;
      command: string[];
      cwd: string;
      install: string;
    }>(result);
    expect(payload.error).toContain("Failed to start lean");
    expect(payload.error).toContain("Install: https://lean-lang.org/install/");
    expect(payload.install).toBe("https://lean-lang.org/install/");
    expect(payload.cwd).toBe(path.dirname(payload.command[1]!));
  });

  test("validates statement, imports, and timeout", async () => {
    const { run } = makeRun(() => exec());
    const deps = { run, env: {}, now: fakeClock() };

    const missingStatement = await callTool(deps, "verify_statement", {});
    expect(missingStatement.isError).toBe(true);
    expect(body<{ error: string }>(missingStatement).error).toContain(
      "'statement' is required for verify_statement",
    );

    for (const imports of ["nope", ["ok", 5], ["   "]]) {
      const bad = await callTool(deps, "verify_statement", {
        statement: "True",
        imports,
      });
      expect(bad.isError).toBe(true);
      expect(body<{ error: string }>(bad).error).toBe(
        "imports must be an array of strings.",
      );
    }

    const badTimeout = await callTool(deps, "verify_statement", {
      statement: "True",
      timeout_ms: 0,
    });
    expect(badTimeout.isError).toBe(true);
    expect(body<{ error: string }>(badTimeout).error).toBe(
      "timeout_ms must be a positive number.",
    );
  });
});

describe("verify_lean", () => {
  test("runs lake env lean with a relative path inside a lakefile.lean project", async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "lakefile.lean"), "import Lake\n");
    const src = path.join(root, "src");
    fs.mkdirSync(src);
    const file = path.join(src, "Main.lean");
    fs.writeFileSync(file, "theorem x : True := trivial\n");
    const { run, calls } = makeRun(() => exec({ stdout: "ok\n" }));
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file },
    );
    expect(result.isError).toBeUndefined();
    const payload = body<{
      ok: boolean;
      command: string[];
      cwd: string;
      exitCode: number | null;
      outcome: string;
      timedOut: boolean;
      truncated: boolean;
      durationMs: number;
      sorries: string[];
    }>(result);
    expect(payload.ok).toBe(true);
    expect(payload.command).toEqual([
      "lake",
      "env",
      "lean",
      path.relative(root, file),
    ]);
    expect(payload.cwd).toBe(root);
    expect(payload.exitCode).toBe(0);
    expect(payload.outcome).toBe("exited");
    expect(payload.timedOut).toBe(false);
    expect(payload.truncated).toBe(false);
    expect(payload.durationMs).toBe(25);
    expect(payload.sorries).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("lake");
    expect(calls[0]?.args).toEqual(["env", "lean", path.relative(root, file)]);
    expect(calls[0]?.options).toEqual({
      cwd: root,
      timeoutMs: 120_000,
      maxBytes: 512_000,
    });
  });

  test("recognizes a lakefile.toml project", async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "lakefile.toml"), "");
    const file = path.join(root, "Main.lean");
    fs.writeFileSync(file, "");
    const { run, calls } = makeRun(() => exec());
    await callTool({ run, env: {}, now: fakeClock() }, "verify_lean", {
      path: file,
    });
    expect(calls[0]?.command).toBe("lake");
    expect(calls[0]?.args).toEqual(["env", "lean", path.relative(root, file)]);
    expect(calls[0]?.options?.cwd).toBe(root);
  });

  test("runs lean directly for a file outside a Lake project", async () => {
    const dir = tempDir();
    const file = path.join(dir, "Standalone.lean");
    fs.writeFileSync(file, "");
    const { run, calls } = makeRun(() => exec());
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file },
    );
    const payload = body<{ command: string[]; cwd: string }>(result);
    expect(payload.command).toEqual(["lean", file]);
    expect(payload.cwd).toBe(dir);
    expect(calls[0]?.command).toBe("lean");
    expect(calls[0]?.args).toEqual([file]);
    expect(calls[0]?.options?.cwd).toBe(dir);
  });

  test("builds a Lake project directory with and without a target", async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "lakefile.lean"), "");
    const plain = makeRun(() => exec());
    const result = await callTool(
      { run: plain.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: root },
    );
    const payload = body<{ command: string[]; cwd: string }>(result);
    expect(payload.command).toEqual(["lake", "build"]);
    expect(payload.cwd).toBe(root);
    expect(plain.calls[0]?.args).toEqual(["build"]);

    const targeted = makeRun(() => exec());
    const targetResult = await callTool(
      { run: targeted.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: root, target: "MyLib" },
    );
    const targetPayload = body<{ command: string[] }>(targetResult);
    expect(targetPayload.command).toEqual(["lake", "build", "MyLib"]);
    expect(targeted.calls[0]?.args).toEqual(["build", "MyLib"]);
  });

  test("rejects missing paths, non-lean files, file targets, and missing lakefiles", async () => {
    const { run } = makeRun(() => exec());
    const deps = { run, env: {}, now: fakeClock() };
    const dir = tempDir();

    const missingPath = path.join(dir, "missing.lean");
    const missing = await callTool(deps, "verify_lean", { path: missingPath });
    expect(missing.isError).toBe(true);
    expect(body<{ error: string }>(missing).error).toBe(
      `Path not found: ${missingPath}.`,
    );

    const txt = path.join(dir, "notes.txt");
    fs.writeFileSync(txt, "");
    const wrongExt = await callTool(deps, "verify_lean", { path: txt });
    expect(wrongExt.isError).toBe(true);
    expect(body<{ error: string }>(wrongExt).error).toBe(
      `Expected a .lean file or a directory: ${txt}.`,
    );

    const leanFile = path.join(dir, "A.lean");
    fs.writeFileSync(leanFile, "");
    const targetOnFile = await callTool(deps, "verify_lean", {
      path: leanFile,
      target: "A",
    });
    expect(targetOnFile.isError).toBe(true);
    expect(body<{ error: string }>(targetOnFile).error).toBe(
      "target is only valid when path is a Lake project directory.",
    );

    const emptyDir = tempDir();
    const noLake = await callTool(deps, "verify_lean", { path: emptyDir });
    expect(noLake.isError).toBe(true);
    expect(body<{ error: string }>(noLake).error).toBe(
      `No lakefile.lean or lakefile.toml found for ${emptyDir}.`,
    );
  });

  test("marks nonzero exits, timeouts, and sorry warnings as failures", async () => {
    const dir = tempDir();
    const file = path.join(dir, "Bad.lean");
    fs.writeFileSync(file, "");

    const nonzero = makeRun(() =>
      exec({ code: 2, stderr: "error: unknown identifier\n" }),
    );
    const failed = await callTool(
      { run: nonzero.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file },
    );
    expect(failed.isError).toBe(true);
    const failedPayload = body<{
      ok: boolean;
      exitCode: number | null;
      stderr: string;
    }>(failed);
    expect(failedPayload.ok).toBe(false);
    expect(failedPayload.exitCode).toBe(2);
    expect(failedPayload.stderr).toBe("error: unknown identifier\n");

    const timed = makeRun(() =>
      exec({ outcome: "timeout", code: null, truncated: true }),
    );
    const timeoutResult = await callTool(
      { run: timed.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file },
    );
    expect(timeoutResult.isError).toBe(true);
    const timeoutPayload = body<{
      ok: boolean;
      timedOut: boolean;
      outcome: string;
      truncated: boolean;
    }>(timeoutResult);
    expect(timeoutPayload.ok).toBe(false);
    expect(timeoutPayload.timedOut).toBe(true);
    expect(timeoutPayload.outcome).toBe("timeout");
    expect(timeoutPayload.truncated).toBe(true);

    const sorryLine = "warning: Main.lean:2:0: declaration uses 'sorry'";
    const sorryDouble = 'warning: Main.lean:3:0: declaration uses "sorry"';
    const sorry = makeRun(() =>
      exec({
        stdout: `\n${sorryLine}\n${sorryLine}\n`,
        stderr: `${sorryDouble}\n`,
      }),
    );
    const sorryResult = await callTool(
      { run: sorry.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file },
    );
    expect(sorryResult.isError).toBe(true);
    const sorryPayload = body<{ ok: boolean; sorries: string[] }>(sorryResult);
    expect(sorryPayload.ok).toBe(false);
    expect(sorryPayload.sorries).toEqual([sorryLine, sorryDouble]);
  });

  test("reports a spawn error with the Lean install link", async () => {
    const dir = tempDir();
    const file = path.join(dir, "A.lean");
    fs.writeFileSync(file, "");
    const { run } = makeRun(() =>
      exec({
        outcome: "spawnError",
        code: null,
        stderr: "spawn error: ENOENT\n",
      }),
    );
    const result = await callTool(
      { run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file },
    );
    expect(result.isError).toBe(true);
    const payload = body<{
      error: string;
      command: string[];
      cwd: string;
      install: string;
    }>(result);
    expect(payload.error).toBe(
      `Failed to start lean ${file}: spawn error: ENOENT. Install: https://lean-lang.org/install/`,
    );
    expect(payload.command).toEqual(["lean", file]);
    expect(payload.cwd).toBe(dir);
    expect(payload.install).toBe("https://lean-lang.org/install/");
  });

  test("clamps timeout_ms and rejects invalid values", async () => {
    const dir = tempDir();
    const file = path.join(dir, "A.lean");
    fs.writeFileSync(file, "");

    const low = makeRun(() => exec());
    await callTool({ run: low.run, env: {}, now: fakeClock() }, "verify_lean", {
      path: file,
      timeout_ms: 10,
    });
    expect(low.calls[0]?.options?.timeoutMs).toBe(1_000);

    const high = makeRun(() => exec());
    await callTool(
      { run: high.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file, timeout_ms: 9_999_999 },
    );
    expect(high.calls[0]?.options?.timeoutMs).toBe(600_000);

    const middle = makeRun(() => exec());
    await callTool(
      { run: middle.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file, timeout_ms: 2_500.9 },
    );
    expect(middle.calls[0]?.options?.timeoutMs).toBe(2_500);

    const nullTimeout = makeRun(() => exec());
    await callTool(
      { run: nullTimeout.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file, timeout_ms: null },
    );
    expect(nullTimeout.calls[0]?.options?.timeoutMs).toBe(120_000);

    const emptyTimeout = makeRun(() => exec());
    await callTool(
      { run: emptyTimeout.run, env: {}, now: fakeClock() },
      "verify_lean",
      { path: file, timeout_ms: "" },
    );
    expect(emptyTimeout.calls[0]?.options?.timeoutMs).toBe(120_000);

    for (const invalid of [0, -5, "abc", Number.NaN]) {
      const bad = await callTool(
        { run: makeRun(() => exec()).run, env: {}, now: fakeClock() },
        "verify_lean",
        { path: file, timeout_ms: invalid },
      );
      expect(bad.isError).toBe(true);
      expect(body<{ error: string }>(bad).error).toBe(
        "timeout_ms must be a positive number.",
      );
    }
  });
});
