import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  checkCommandExists,
  defaultLspCliDeps,
  detectProjectLanguages,
  normalizeSpawnResult,
  runInstallCommand,
  runLspDoctor,
  runLspInstall,
  type LspCliDeps,
} from "../src/cli/lsp.js";

function tempDir(prefix = "arive-lsp-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeDeps(overrides: Partial<LspCliDeps> = {}): LspCliDeps {
  return {
    commandExists: () => false,
    run: () => ({ code: 0, output: "" }),
    detectProjectLanguages: () => [],
    cwd: () => "/fake",
    ...overrides,
  };
}

describe("checkCommandExists", () => {
  test("rejects empty and whitespace commands", () => {
    expect(checkCommandExists("")).toBe(false);
    expect(checkCommandExists("   ")).toBe(false);
  });

  test("finds a command on PATH and misses absent ones", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "fake-cmd-xyz"), "");
    const origPath = process.env.PATH;
    process.env.PATH = dir;
    try {
      expect(checkCommandExists("fake-cmd-xyz")).toBe(true);
      expect(checkCommandExists("no-such-cmd-xyz")).toBe(false);
    } finally {
      process.env.PATH = origPath;
    }
  });

  test("returns false when PATH is unset (covers nullish + empty segment)", () => {
    const origPath = process.env.PATH;
    delete process.env.PATH;
    try {
      expect(checkCommandExists("anything")).toBe(false);
    } finally {
      process.env.PATH = origPath;
    }
  });
});

describe("normalizeSpawnResult", () => {
  test("defaults null status/stdout/stderr", () => {
    expect(
      normalizeSpawnResult({ status: null, stdout: null, stderr: null }),
    ).toEqual({ code: 1, output: "\n" });
  });

  test("passes through real values", () => {
    expect(
      normalizeSpawnResult({ status: 0, stdout: "x", stderr: "y" }),
    ).toEqual({ code: 0, output: "x\ny" });
  });
});

describe("runInstallCommand", () => {
  test("runs a shell command and captures output", () => {
    const res = runInstallCommand("echo hello-arive");
    expect(res.code).toBe(0);
    expect(res.output).toContain("hello-arive");
  });
});

describe("detectProjectLanguages", () => {
  test("finds languages from source files", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "main.ts"), "");
    fs.writeFileSync(path.join(dir, "script.py"), "");
    const langs = detectProjectLanguages(dir);
    expect(langs).toContain("typescript");
    expect(langs).toContain("python");
  });

  test("returns empty for a directory with no source files", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "readme.txt"), "");
    expect(detectProjectLanguages(dir)).toEqual([]);
  });
});

describe("runLspDoctor", () => {
  test("reports available servers", () => {
    const out = runLspDoctor(fakeDeps({ commandExists: () => true }));
    expect(out).toContain("arive lsp doctor");
    expect(out).toContain("✓");
    expect(out).toMatch(/\d+\/\d+ language servers available/);
  });

  test("reports missing servers", () => {
    const out = runLspDoctor(fakeDeps({ commandExists: () => false }));
    expect(out).toContain("✗");
    expect(out).toMatch(/0\/\d+ language servers available/);
  });

  test("handles a language with no server configured", () => {
    const specs = {
      noserver: {
        languageId: "noserver",
        extensions: [".xyz"],
        rootMarkers: [],
      },
      withserver: {
        languageId: "withserver",
        extensions: [".abc"],
        server: { command: "some-server", args: [] },
        rootMarkers: [],
      },
    };
    const out = runLspDoctor(fakeDeps({ commandExists: () => true }), specs);
    expect(out).toContain("(no server configured)");
    expect(out).toContain("✗ noserver");
    expect(out).toContain("✓ withserver");
    expect(out).toContain("1/2 language servers available");
  });
});

describe("runLspInstall", () => {
  test("reports when no languages are targeted", () => {
    const out = runLspInstall(fakeDeps({ detectProjectLanguages: () => [] }));
    expect(out).toContain("No languages to install");
  });

  test("installs via strategy on success", () => {
    const runs: string[] = [];
    const out = runLspInstall(
      fakeDeps({
        commandExists: () => false,
        run: (cmd) => {
          runs.push(cmd);
          return { code: 0, output: "ok" };
        },
      }),
      { languages: ["typescript"] },
    );
    expect(out).toContain("✓ typescript: installed");
    expect(runs).toEqual([
      "npm install -g typescript-language-server typescript",
    ]);
  });

  test("reports install failure", () => {
    const out = runLspInstall(
      fakeDeps({
        commandExists: () => false,
        run: () => ({ code: 1, output: "boom error" }),
      }),
      { languages: ["typescript"] },
    );
    expect(out).toContain("✗ typescript: install failed (exit 1)");
    expect(out).toContain("boom error");
  });

  test("reports already-installed servers", () => {
    const out = runLspInstall(fakeDeps({ commandExists: () => true }), {
      languages: ["typescript"],
    });
    expect(out).toContain("✓ typescript: already installed");
  });

  test("reports manual install for languages without a strategy", () => {
    const out = runLspInstall(fakeDeps({ commandExists: () => false }), {
      languages: ["cpp"],
    });
    expect(out).toContain("! cpp: manual install required");
    expect(out).toContain("clangd");
  });

  test("reports unknown languages with no server", () => {
    const out = runLspInstall(fakeDeps({ commandExists: () => false }), {
      languages: ["definitely-not-a-language"],
    });
    expect(out).toContain(
      "✗ definitely-not-a-language: no LSP server configured",
    );
  });

  test("covers the manual-hint fallback for a language with no hint", () => {
    // serverSpecFor reads ARIVE_LSP_OVERRIDE_<LANG> dynamically; this override
    // gives "testlang" a server spec with no install strategy or manual hint.
    process.env.ARIVE_LSP_OVERRIDE_TESTLANG = "/bin/true";
    try {
      const out = runLspInstall(fakeDeps({ commandExists: () => false }), {
        languages: ["testlang"],
      });
      expect(out).toContain("manual install required");
      expect(out).toContain("see the language server docs");
    } finally {
      delete process.env.ARIVE_LSP_OVERRIDE_TESTLANG;
    }
  });

  test("uses --all to target every language", () => {
    const out = runLspInstall(fakeDeps({ commandExists: () => true }), {
      all: true,
    });
    expect(out).toContain("already installed");
  });

  test("falls back to project detection with an empty languages array", () => {
    const out = runLspInstall(
      fakeDeps({
        commandExists: () => false,
        detectProjectLanguages: () => ["go"],
        cwd: () => "/proj",
      }),
      { languages: [] },
    );
    expect(out).toContain("✓ go: installed");
  });

  test("default opts triggers project detection", () => {
    const out = runLspInstall(
      fakeDeps({
        commandExists: () => false,
        detectProjectLanguages: () => ["rust"],
      }),
    );
    expect(out).toContain("✓ rust: installed");
  });
});

describe("defaultLspCliDeps", () => {
  test("wires the real implementations", () => {
    expect(typeof defaultLspCliDeps.commandExists).toBe("function");
    expect(typeof defaultLspCliDeps.run).toBe("function");
    expect(typeof defaultLspCliDeps.detectProjectLanguages).toBe("function");
    expect(typeof defaultLspCliDeps.cwd()).toBe("string");
  });
});
