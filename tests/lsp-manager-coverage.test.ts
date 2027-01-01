import { describe, expect, test } from "bun:test";
import {
  LANGUAGE_SPECS,
  languageForPath,
  serverSpecFor,
  projectRootFor,
  lspManager,
} from "../src/local/lsp/manager.js";

describe("lsp manager coverage", () => {
  test("LANGUAGE_SPECS has entries", () => {
    expect(LANGUAGE_SPECS.python).toBeDefined();
    expect(LANGUAGE_SPECS.typescript).toBeDefined();
  });

  test("languageForPath", () => {
    expect(languageForPath("foo.py")).toBe("python");
    expect(languageForPath("foo.ts")).toBe("typescript");
    expect(languageForPath("foo.unknown")).toBeUndefined();
  });

  test("serverSpecFor", () => {
    expect(serverSpecFor("python", () => true)?.command).toBe(
      "pyright-langserver",
    );
    expect(serverSpecFor("unknown")).toBeUndefined();
  });

  test("serverSpecFor falls back to uvx/bunx and disables otherwise", () => {
    expect(serverSpecFor("python", (c) => c === "uvx")).toEqual({
      command: "uvx",
      args: ["--from", "pyright", "pyright-langserver", "--stdio"],
    });
    expect(serverSpecFor("python", () => false)).toEqual({
      command: "pyright-langserver",
      args: ["--stdio"],
      disabled: true,
    });
  });

  test("projectRootFor", () => {
    const root = projectRootFor("src/local/lsp/manager.ts", "typescript");
    expect(typeof root).toBe("string");
  });

  test("lspManager shutdownAll", async () => {
    await lspManager.shutdownAll();
    expect(true).toBe(true);
  });
});

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { LspManager } from "../src/local/lsp/manager.js";

const fixture = path.resolve(import.meta.dir, "fixtures", "fake_lsp.ts");
const override = `${process.execPath} ${fixture}`;

function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return fn().finally(() => {
    for (const key of Object.keys(vars)) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "arive-lspmgr-"));
}

describe("lsp manager coverage extras", () => {
  test("serverSpecFor honors env overrides", async () => {
    await withEnv({ ARIVE_LSP_OVERRIDE: override }, async () => {
      const spec = serverSpecFor("typescript");
      expect(spec?.command).toBe(process.execPath);
      expect(spec?.args).toEqual([fixture]);
    });
    await withEnv(
      { ARIVE_LSP_OVERRIDE: undefined, ARIVE_LSP_OVERRIDE_PYTHON: override },
      async () => {
        expect(serverSpecFor("python")?.command).toBe(process.execPath);
      },
    );
  });

  test("projectRootFor finds wildcard markers and tolerates unreadable dirs", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "proj.sln"), "");
    const nested = path.join(dir, "src", "x");
    fs.mkdirSync(nested, { recursive: true });
    const file = path.join(nested, "a.cs");
    fs.writeFileSync(file, "class A {}\n");
    expect(projectRootFor(file, "csharp")).toBe(path.resolve(dir));

    // A file where a directory is expected makes readdirSync throw.
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "x");
    const result = projectRootFor(path.join(blocker, "child.cs"), "csharp");
    expect(typeof result).toBe("string");

    expect(typeof projectRootFor(dir, "typescript")).toBe("string");
  });

  test("session lifecycle covers didChange, unopened notify, exit degradation", async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    const file = path.join(root, "a.ts");
    fs.writeFileSync(file, "function A() {\n  return 1;\n}\n");

    await withEnv({ ARIVE_LSP_OVERRIDE: override }, async () => {
      const manager = new LspManager();
      expect(manager.degradedReason("typescript", root)).toBeUndefined();
      const session = await manager.sessionFor("typescript", root);
      expect(session.language).toBe("typescript");

      await manager.ensureOpen(session, file);
      fs.writeFileSync(file, "function A() {\n  return 2;\n}\n");
      await manager.ensureOpen(session, file);

      const other = path.join(root, "b.ts");
      fs.writeFileSync(other, "function B() {}\n");
      manager.notifyChanged(session, other, "function B() {}\n");

      const exited = new Promise<void>((resolve) => {
        session.client.onExit(() => resolve());
      });
      session.client.kill();
      await exited;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(manager.degradedReason("typescript", root)).toBeDefined();

      // A dead session is replaced on the next request.
      const restarted = await manager.sessionFor("typescript", root);
      expect(restarted).toBeDefined();
      await manager.shutdownAll();
    });
  });

  test("sessionFor rejects when resolved server is disabled", async () => {
    const root = tempDir();
    await withEnv(
      {
        ARIVE_LSP_OVERRIDE: undefined,
        ARIVE_LSP_OVERRIDE_PYTHON: undefined,
        PATH: "",
      },
      async () => {
        const manager = new LspManager();
        const message = await manager.sessionFor("python", root).then(
          () => "resolved",
          (error: Error) => error.message,
        );
        expect(message).toContain("is disabled");
      },
    );
  });

  test("sessionFor rejects for unknown language without an override", async () => {
    await withEnv({ ARIVE_LSP_OVERRIDE: undefined }, async () => {
      const manager = new LspManager();
      const message = await manager.sessionFor("unknownlang", tempDir()).then(
        () => "resolved",
        (error: Error) => error.message,
      );
      expect(message).toContain("No LSP server configured");
    });
  });

  test("start failure wraps the error and records degraded", async () => {
    const root = tempDir();
    await withEnv(
      { ARIVE_LSP_OVERRIDE: `${process.execPath} -e process.exit(1)` },
      async () => {
        const manager = new LspManager();
        const message = await manager.sessionFor("typescript", root).then(
          () => "resolved",
          (error: Error) => error.message,
        );
        expect(message).toContain("Failed to start LSP server");
        expect(manager.degradedReason("typescript", root)).toContain(
          "Failed to start LSP server",
        );
      },
    );
  });
});
