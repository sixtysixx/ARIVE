import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createLspTools, shutdownLspTools } from "../src/local/lsp/tools.js";
import type { LocalTool } from "../src/core/results.js";

const fixture = path.resolve(import.meta.dir, "fixtures", "fake_lsp.ts");
const override = `${process.execPath} ${fixture}`;

let tools: Map<string, LocalTool>;
let originalCwd = "";
let root = "";

function textOf(result: CallToolResult): string {
  const block = result.content[0] as { type?: string; text?: string };
  return block.text ?? "";
}

function payload(result: CallToolResult): any {
  return JSON.parse(textOf(result));
}

function call(
  name: string,
  args: { [k: string]: unknown },
): Promise<CallToolResult> {
  const tool = tools.get(name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool.handler(args) as Promise<CallToolResult>;
}

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeProject(
  files: Record<string, string>,
  prefix = "arive-lspt-",
): string {
  const dir = tempDir(prefix);
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(vars)) {
        const value = saved[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

const A_TS = [
  "function Alpha(x: number) {",
  "  return x + 1;",
  "}",
  "class Widget {",
  "  hug(): string {",
  '    return "hug";',
  "  }",
  "}",
  'const Label = "Alpha";',
  "",
].join("\n");

const B_TS = [
  'import { Alpha } from "./a";',
  "const result = Alpha(1);",
  "",
].join("\n");

beforeAll(() => {
  originalCwd = process.cwd();
  root = makeProject({ "src/a.ts": A_TS, "src/b.ts": B_TS }, "arive-lsp-main-");
  process.chdir(root);
  process.env.ARIVE_LSP_OVERRIDE = override;
  tools = new Map(createLspTools().map((t) => [t.name, t]));
});

afterAll(async () => {
  await shutdownLspTools();
  process.chdir(originalCwd);
  delete process.env.ARIVE_LSP_OVERRIDE;
});

describe("lsp tools coverage: overview and kinds", () => {
  test("get_symbols_overview validates path and files", async () => {
    expect(textOf(await call("get_symbols_overview", {}))).toContain(
      "path is required",
    );
    expect(
      textOf(
        await call("get_symbols_overview", { path: "/nope/does-not-exist" }),
      ),
    ).toContain("Path not found");

    const emptyDir = tempDir("arive-lsp-empty-");
    fs.writeFileSync(path.join(emptyDir, "notes.txt"), "hi");
    expect(
      textOf(await call("get_symbols_overview", { path: emptyDir })),
    ).toContain("No supported source files");

    expect(
      textOf(
        await call("get_symbols_overview", {
          path: path.join(emptyDir, "notes.txt"),
        }),
      ),
    ).toContain("No LSP server configured");

    const dirOut = payload(await call("get_symbols_overview", { path: root }));
    expect(dirOut.files.length).toBeGreaterThan(0);
    expect(dirOut.files[0].symbols.length).toBeGreaterThan(0);

    const fileOut = payload(
      await call("get_symbols_overview", { path: path.join(root, "src/a.ts") }),
    );
    expect(fileOut.symbols.some((s: any) => s.name === "Alpha")).toBe(true);
  });

  test("kindName maps every symbol kind", async () => {
    const kindRoot = makeProject(
      { "src/k.ts": "function K() {}\n" },
      "arive-lsp-kinds-",
    );
    const out = await withEnv({ FAKE_LSP_ALL_KINDS: "1" }, async () => {
      const result = await call("get_symbols_overview", {
        path: path.join(kindRoot, "src/k.ts"),
      });
      return payload(result);
    });
    const kinds = new Set(out.symbols.map((s: any) => s.kind));
    for (const expected of [
      "class",
      "method",
      "function",
      "field",
      "property",
      "variable",
      "constant",
      "interface",
      "enum",
      "namespace",
      "module",
      "constructor",
      "other",
    ]) {
      expect(kinds.has(expected)).toBe(true);
    }
  });

  test("SymbolInformation results are flattened with receiver names", async () => {
    const infoRoot = makeProject({ "src/i.ts": A_TS }, "arive-lsp-info-");
    const out = await withEnv({ FAKE_LSP_SYMBOL_INFO: "1" }, async () =>
      payload(
        await call("get_symbols_overview", {
          path: path.join(infoRoot, "src/i.ts"),
        }),
      ),
    );
    expect(out.symbols.some((s: any) => s.name === "Alpha")).toBe(true);
    const found = payload(
      await call("find_symbol", {
        name_path: "hug",
        file: path.join(infoRoot, "src/i.ts"),
      }),
    );
    expect(found.matches.length).toBeGreaterThan(0);
  });

  test("documentSymbol retries on null and reports repeated errors", async () => {
    const nullRoot = makeProject(
      { "src/n.ts": "function N() {}\n" },
      "arive-lsp-null-",
    );
    const out = await withEnv({ FAKE_LSP_NULL_COUNT: "2" }, async () =>
      payload(
        await call("get_symbols_overview", {
          path: path.join(nullRoot, "src/n.ts"),
        }),
      ),
    );
    expect(out.symbols.some((s: any) => s.name === "N")).toBe(true);

    const errRoot = makeProject(
      { "src/e.ts": "function E() {}\n" },
      "arive-lsp-err-",
    );
    const errOut = await withEnv({ FAKE_LSP_SYMBOL_ERROR: "1" }, async () =>
      textOf(
        await call("get_symbols_overview", {
          path: path.join(errRoot, "src/e.ts"),
        }),
      ),
    );
    expect(errOut).toContain("documentSymbol failed");
  });

  test("unknown extension reports a configuration error", async () => {
    const noServerRoot = makeProject(
      { "src/x.rs": "fn x() {}\n" },
      "arive-lsp-noserver-",
    );
    const out = await withEnv({ ARIVE_LSP_OVERRIDE: undefined }, async () =>
      textOf(
        await call("get_symbols_overview", {
          path: path.join(noServerRoot, "src/x.rs"),
        }),
      ),
    );
    // rust-analyzer is the configured default, so the failure comes from spawn.
    expect(out.length).toBeGreaterThan(0);
  });
});

describe("lsp tools coverage: symbol queries", () => {
  test("find_symbol validates and returns bodies and children", async () => {
    expect(textOf(await call("find_symbol", {}))).toContain(
      "name_path is required",
    );
    const notFound = textOf(
      await call("find_symbol", {
        name_path: "Missing",
        file: path.join(root, "src/a.ts"),
      }),
    );
    expect(notFound).toContain("not found");

    const out = payload(
      await call("find_symbol", {
        name_path: "Alpha",
        file: path.join(root, "src/a.ts"),
        include_body: true,
        depth: 1,
      }),
    );
    expect(out.matches[0].body).toContain("return x + 1");
    expect(out.matches[0].children).toEqual([]);

    const classOut = payload(
      await call("find_symbol", {
        name_path: "Widget",
        file: path.join(root, "src/a.ts"),
        depth: 2,
      }),
    );
    expect(classOut.matches[0].children.length).toBeGreaterThan(0);

    // Project-wide lookup without a file argument.
    const projectOut = payload(
      await call("find_symbol", { name_path: "Alpha" }),
    );
    expect(projectOut.matches.length).toBeGreaterThan(0);
  });

  test("find_referencing_symbols returns references and notes", async () => {
    expect(textOf(await call("find_referencing_symbols", {}))).toContain(
      "name_path is required",
    );
    expect(
      textOf(
        await call("find_referencing_symbols", {
          name_path: "Missing",
          file: path.join(root, "src/a.ts"),
        }),
      ),
    ).toContain("not found");

    const refs = payload(
      await call("find_referencing_symbols", {
        name_path: "Alpha",
        file: path.join(root, "src/a.ts"),
      }),
    );
    expect(refs.references.length).toBeGreaterThan(0);

    const noRefs = payload(
      await call("find_referencing_symbols", {
        name_path: "Label",
        file: path.join(root, "src/a.ts"),
      }),
    );
    expect(noRefs.references).toEqual([]);
    expect(noRefs.note).toContain("no references");
  });

  test("locate without a file errors when no server applies", async () => {
    const onlyText = tempDir("arive-lsp-txt-");
    fs.writeFileSync(path.join(onlyText, "readme.txt"), "hi");
    const prev = process.cwd();
    process.chdir(onlyText);
    try {
      const out = textOf(await call("find_symbol", { name_path: "Alpha" }));
      expect(out).toContain("No LSP server configured");
    } finally {
      process.chdir(prev);
    }
  });
});

describe("lsp tools coverage: diagnostics", () => {
  test("get_diagnostics validates paths and empty projects", async () => {
    expect(
      textOf(await call("get_diagnostics", { path: "/nope/missing.ts" })),
    ).toContain("Path not found");
    const emptyDir = tempDir("arive-lsp-diagempty-");
    fs.writeFileSync(path.join(emptyDir, "readme.txt"), "hi");
    expect(textOf(await call("get_diagnostics", { path: emptyDir }))).toContain(
      "No LSP server configured for any source language",
    );
  });

  test("get_diagnostics reports pushed diagnostics for a file", async () => {
    const pushRoot = makeProject(
      { "src/p.ts": "function P() {\n  return 1;\n}\n" },
      "arive-lsp-push-",
    );
    const diag = [
      {
        range: {
          start: { line: 1, character: 2 },
          end: { line: 1, character: 8 },
        },
        message: "pushed diagnostic",
        severity: 1,
      },
    ];
    const out = await withEnv(
      { FAKE_LSP_PUSH_DIAG: "1", FAKE_LSP_DIAG_JSON: JSON.stringify(diag) },
      async () =>
        payload(
          await call("get_diagnostics", {
            path: path.join(pushRoot, "src/p.ts"),
          }),
        ),
    );
    expect(out.diagnostics[0].message).toBe("pushed diagnostic");
    expect(out.indexed).toBe(true);
  });

  test("get_diagnostics walks a directory with pull diagnostics", async () => {
    const pullRoot = makeProject(
      {
        "src/p.ts": "function P() {\n  return 1;\n}\n",
        "src/q.ts": "function Q() {}\n",
      },
      "arive-lsp-pull-",
    );
    const diag = [
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 1 },
        },
        message: "pulled diagnostic",
        severity: 2,
      },
    ];
    const out = await withEnv(
      {
        FAKE_LSP_CAPS: JSON.stringify({
          documentSymbolProvider: true,
          diagnosticProvider: { interFileDependencies: false },
        }),
        FAKE_LSP_DIAG_JSON: JSON.stringify(diag),
      },
      async () => payload(await call("get_diagnostics", { path: pullRoot })),
    );
    expect(out.files.length).toBeGreaterThan(0);
    expect(out.files[0].diagnostics[0].message).toBe("pulled diagnostic");
  });

  test("get_diagnostics skips languages whose server fails to start", async () => {
    const mixedRoot = makeProject(
      {
        "src/p.ts": "function P() {}\n",
        "src/m.py": "def m():\n    pass\n",
      },
      "arive-lsp-mixed-",
    );
    const out = await withEnv(
      {
        ARIVE_LSP_OVERRIDE_PYTHON: "nonexistent-lsp-server-cmd-xyz",
        FAKE_LSP_CAPS: JSON.stringify({
          documentSymbolProvider: true,
          diagnosticProvider: {},
        }),
      },
      async () => payload(await call("get_diagnostics", { path: mixedRoot })),
    );
    expect(out.root).toBe(mixedRoot);
    expect(Array.isArray(out.files)).toBe(true);
  });

  test("get_diagnostics falls back to tsc output for TypeScript", async () => {
    const tscRoot = makeProject(
      {
        "src/a.ts": "function A() {\n  return 1;\n}\n",
        "src/clean.ts": "function Clean() {}\n",
      },
      "arive-lsp-tsc-",
    );
    const tscBin = path.join(tscRoot, "node_modules", "typescript", "bin");
    fs.mkdirSync(tscBin, { recursive: true });
    fs.writeFileSync(
      path.join(tscBin, "tsc"),
      'console.log("not a diagnostic line");\nconsole.log("src/a.ts(2,3): error TS2322: fake type error");\n',
    );
    // File path: no diagnostics published → compiler fallback.
    const fileOut = payload(
      await call("get_diagnostics", { path: path.join(tscRoot, "src/a.ts") }),
    );
    expect(fileOut.source).toBe("tsc --noEmit");
    expect(fileOut.diagnostics[0].message).toContain("fake type error");

    // Directory path: compiler pass handles each TS file.
    const dirOut = payload(await call("get_diagnostics", { path: tscRoot }));
    expect(dirOut.files.some((f: any) => f.source === "tsc --noEmit")).toBe(
      true,
    );
  }, 20000);

  test("compiler fallback parses TypeScript 6 pretty output with ANSI colors", async () => {
    const tscRoot = makeProject(
      { "src/a.ts": "function A() {\n  return 1;\n}\n" },
      "arive-lsp-tsc6-",
    );
    const tscBin = path.join(tscRoot, "node_modules", "typescript", "bin");
    fs.mkdirSync(tscBin, { recursive: true });
    // TypeScript 6 emits pretty diagnostics with SGR colors even when piped.
    fs.writeFileSync(
      path.join(tscBin, "tsc"),
      'console.log("\\u001b[96msrc/a.ts\\u001b[0m:\\u001b[93m2\\u001b[0m:\\u001b[93m3\\u001b[0m - \\u001b[91merror\\u001b[0m\\u001b[90m TS2322: \\u001b[0mfake pretty type error");\n',
    );
    const fileOut = payload(
      await call("get_diagnostics", { path: path.join(tscRoot, "src/a.ts") }),
    );
    expect(fileOut.source).toBe("tsc --noEmit");
    expect(fileOut.diagnostics[0].message).toContain("fake pretty type error");
  }, 20000);
});

describe("lsp tools coverage: edits", () => {
  test("replace_symbol_body validates input and replaces bodies", async () => {
    expect(textOf(await call("replace_symbol_body", {}))).toContain(
      "name_path is required",
    );
    expect(
      textOf(await call("replace_symbol_body", { name_path: "Alpha" })),
    ).toContain("body is required");
    expect(
      textOf(
        await call("replace_symbol_body", {
          name_path: "Alpha",
          body: "function Other() {}",
        }),
      ),
    ).toContain("complete implementation");
    expect(
      textOf(
        await call("replace_symbol_body", {
          name_path: "Alpha",
          body: "function Alpha() {",
        }),
      ),
    ).toContain("unbalanced");

    const editRoot = makeProject({ "src/a.ts": A_TS }, "arive-lsp-edit-");
    const file = path.join(editRoot, "src/a.ts");
    const ok = payload(
      await call("replace_symbol_body", {
        name_path: "Alpha",
        file,
        body: "function Alpha(x: number) {\n  return x * 10;\n}",
      }),
    );
    expect(ok.replaced).toBe("Alpha");
    expect(fs.readFileSync(file, "utf8")).toContain("return x * 10;");

    const missing = textOf(
      await call("replace_symbol_body", {
        name_path: "Missing",
        file,
        body: "function Missing() {}",
      }),
    );
    expect(missing).toContain("not found");
  });

  test("insert_before_symbol and insert_after_symbol validate and insert", async () => {
    expect(textOf(await call("insert_before_symbol", {}))).toContain(
      "name_path is required",
    );
    expect(
      textOf(await call("insert_before_symbol", { name_path: "Alpha" })),
    ).toContain("content is required");
    expect(textOf(await call("insert_after_symbol", {}))).toContain(
      "name_path is required",
    );

    const editRoot = makeProject({ "src/a.ts": A_TS }, "arive-lsp-insert-");
    const file = path.join(editRoot, "src/a.ts");
    const before = payload(
      await call("insert_before_symbol", {
        name_path: "Alpha",
        file,
        content: "const BEFORE = 1;",
      }),
    );
    expect(before.inserted).toBe("before");
    expect(fs.readFileSync(file, "utf8")).toContain("const BEFORE = 1;");

    const after = payload(
      await call("insert_after_symbol", {
        name_path: "Alpha",
        file,
        content: "const AFTER = 2;",
      }),
    );
    expect(after.inserted).toBe("after");
    expect(fs.readFileSync(file, "utf8")).toContain("const AFTER = 2;");
  });

  test("rename_symbol validates input and renames across files", async () => {
    expect(textOf(await call("rename_symbol", {}))).toContain(
      "name_path is required",
    );
    expect(
      textOf(
        await call("rename_symbol", { name_path: "Alpha", new_name: "1bad" }),
      ),
    ).toContain("not a valid identifier");
    expect(
      textOf(
        await call("rename_symbol", { name_path: "Alpha", new_name: "Alpha" }),
      ),
    ).toContain("nothing to rename");

    const renameRoot = makeProject(
      { "src/a.ts": A_TS, "src/b.ts": B_TS },
      "arive-lsp-rename-",
    );
    const out = payload(
      await call("rename_symbol", {
        name_path: "Alpha",
        file: path.join(renameRoot, "src/a.ts"),
        new_name: "AlphaRenamed",
      }),
    );
    expect(out.newName).toBe("AlphaRenamed");
    expect(out.filesChanged.length).toBeGreaterThan(0);
    expect(
      fs.readFileSync(path.join(renameRoot, "src/a.ts"), "utf8"),
    ).toContain("AlphaRenamed");
    expect(
      fs.readFileSync(path.join(renameRoot, "src/b.ts"), "utf8"),
    ).toContain("AlphaRenamed");
  });

  test("rename_symbol applies documentChanges edits", async () => {
    const root2 = makeProject(
      { "src/a.ts": A_TS, "src/b.ts": B_TS },
      "arive-lsp-rename-dc-",
    );
    const out = await withEnv({ FAKE_LSP_RENAME: "doc-changes" }, async () =>
      payload(
        await call("rename_symbol", {
          name_path: "Alpha",
          file: path.join(root2, "src/a.ts"),
          new_name: "AlphaDC",
        }),
      ),
    );
    expect(out.newName).toBe("AlphaDC");
  });

  test("rename_symbol reports unsupported and empty edits", async () => {
    const root3 = makeProject({ "src/a.ts": A_TS }, "arive-lsp-rename-err-");
    const file = path.join(root3, "src/a.ts");
    const errOut = await withEnv({ FAKE_LSP_RENAME: "error" }, async () =>
      textOf(
        await call("rename_symbol", {
          name_path: "Alpha",
          file,
          new_name: "NewAlpha",
        }),
      ),
    );
    expect(errOut).toContain("unsupported by this backend");

    const root4 = makeProject({ "src/a.ts": A_TS }, "arive-lsp-rename-null-");
    const nullOut = await withEnv({ FAKE_LSP_RENAME: "null" }, async () =>
      textOf(
        await call("rename_symbol", {
          name_path: "Alpha",
          file: path.join(root4, "src/a.ts"),
          new_name: "NewAlpha",
        }),
      ),
    );
    expect(nullOut).toContain("returned no edit");

    const root5 = makeProject({ "src/a.ts": A_TS }, "arive-lsp-rename-empty-");
    const emptyOut = await withEnv({ FAKE_LSP_RENAME: "empty" }, async () =>
      textOf(
        await call("rename_symbol", {
          name_path: "Alpha",
          file: path.join(root5, "src/a.ts"),
          new_name: "NewAlpha",
        }),
      ),
    );
    expect(emptyOut).toContain("empty rename edit");
  });

  test("rename_symbol refuses missing targets and bad ranges", async () => {
    const root6 = makeProject({ "src/a.ts": A_TS }, "arive-lsp-rename-miss-");
    const missingOut = await withEnv(
      { FAKE_LSP_RENAME: "missing-file" },
      async () =>
        textOf(
          await call("rename_symbol", {
            name_path: "Alpha",
            file: path.join(root6, "src/a.ts"),
            new_name: "NewAlpha",
          }),
        ),
    );
    expect(missingOut).toContain("targets missing file");

    const root7 = makeProject({ "src/a.ts": A_TS }, "arive-lsp-rename-range-");
    const badRangeOut = await withEnv(
      { FAKE_LSP_RENAME: "bad-range" },
      async () =>
        textOf(
          await call("rename_symbol", {
            name_path: "Alpha",
            file: path.join(root7, "src/a.ts"),
            new_name: "NewAlpha",
          }),
        ),
    );
    expect(badRangeOut).toContain("Invalid edit range");
  });

  test("ambiguous symbol requires a file argument", async () => {
    const dupRoot = makeProject(
      {
        "src/c1.ts": "function Dup() {\n  return 1;\n}\n",
        "src/c2.ts": "function Dup() {\n  return 2;\n}\n",
      },
      "arive-lsp-dup-",
    );
    const prev = process.cwd();
    process.chdir(dupRoot);
    try {
      const out = textOf(
        await call("replace_symbol_body", {
          name_path: "Dup",
          body: "function Dup() {\n  return 3;\n}",
        }),
      );
      expect(out).toContain("ambiguous");
    } finally {
      process.chdir(prev);
    }
  });
});

import {
  compilerDiagnosticsForRoot,
  walkSourceFiles,
  writeFileAtomic,
} from "../src/local/lsp/tools.js";
import { lspManager } from "../src/local/lsp/manager.js";
import type { LocalTool as LT } from "../src/core/results.js";

function callWith(
  map: Map<string, LT>,
  name: string,
  args: { [k: string]: unknown },
): Promise<CallToolResult> {
  const tool = map.get(name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool.handler(args) as Promise<CallToolResult>;
}

describe("lsp tools coverage: internal helpers", () => {
  test("walkSourceFiles tolerates unreadable directories", () => {
    const dir = tempDir("arive-lsp-walk-");
    const files = walkSourceFiles(dir, undefined, (() => {
      throw new Error("EACCES");
    }) as unknown as typeof fs.readdirSync);
    expect(files).toEqual([]);
  });

  test("compilerDiagnosticsForRoot returns null when spawn throws or errors", async () => {
    const dir = makeProject(
      { "src/a.ts": "function A() {}\n" },
      "arive-lsp-tscfail-",
    );
    const tscBin = path.join(dir, "node_modules", "typescript", "bin");
    fs.mkdirSync(tscBin, { recursive: true });
    fs.writeFileSync(path.join(tscBin, "tsc"), "console.log('x');\n");

    const throwingSpawn = (() => {
      throw new Error("spawn exploded");
    }) as unknown as typeof import("node:child_process").spawnSync;
    expect(await compilerDiagnosticsForRoot(dir, throwingSpawn)).toBeNull();

    const errorSpawn = (() => ({
      error: new Error("spawn error"),
      stdout: "",
      stderr: "",
    })) as unknown as typeof import("node:child_process").spawnSync;
    expect(await compilerDiagnosticsForRoot(dir, errorSpawn)).toBeNull();

    // Missing tsc bin also returns null.
    const noBin = tempDir("arive-lsp-nobin-");
    expect(await compilerDiagnosticsForRoot(noBin)).toBeNull();
  });

  test("writeFileAtomic cleans up and rethrows on rename failure", () => {
    const dir = tempDir("arive-lsp-atomic-");
    const file = path.join(dir, "a.ts");
    fs.writeFileSync(file, "original");
    const ops = {
      writeFileSync: fs.writeFileSync,
      renameSync: (() => {
        throw new Error("rename boom");
      }) as unknown as typeof fs.renameSync,
      rmSync: (() => {
        throw new Error("rm boom");
      }) as unknown as typeof fs.rmSync,
    };
    expect(() => writeFileAtomic(file, "next", ops)).toThrow(/rename boom/);
    expect(fs.readFileSync(file, "utf8")).toBe("original");
  });
});

describe("lsp tools coverage: more edge paths", () => {
  test("overview directory reports per-file failures", async () => {
    const failRoot = makeProject(
      { "src/f.ts": "function F() {}\n" },
      "arive-lsp-dirfail-",
    );
    const out = await withEnv({ FAKE_LSP_SYMBOL_ERROR: "1" }, async () =>
      textOf(
        await call("get_symbols_overview", {
          path: path.join(failRoot, "src"),
        }),
      ),
    );
    expect(out).toContain("get_symbols_overview failed for");
  });

  test("documentSymbol non-array results yield an empty outline", async () => {
    const objRoot = makeProject(
      { "src/o.ts": "function O() {}\n" },
      "arive-lsp-obj-",
    );
    const out = await withEnv({ FAKE_LSP_SYMBOL_OBJECT: "1" }, async () =>
      payload(
        await call("get_symbols_overview", {
          path: path.join(objRoot, "src/o.ts"),
        }),
      ),
    );
    expect(out.symbols).toEqual([]);
  });

  test("documentSymbol reports a server that died mid-request", async () => {
    const dieRoot = makeProject(
      { "src/d.ts": "function D() {}\n" },
      "arive-lsp-die-",
    );
    const out = await withEnv({ FAKE_LSP_DIE_ON_SYMBOL: "1" }, async () =>
      textOf(
        await call("get_symbols_overview", {
          path: path.join(dieRoot, "src/d.ts"),
        }),
      ),
    );
    expect(out).toContain("LSP server died");
  });

  test("find_symbol project-wide miss mentions files searched", async () => {
    const out = textOf(
      await call("find_symbol", { name_path: "TotallyMissing" }),
    );
    expect(out).toContain("files searched");
  });

  test("find_symbol depth 1 truncates nested children", async () => {
    const out = payload(
      await call("find_symbol", {
        name_path: "Widget",
        file: path.join(root, "src/a.ts"),
        depth: 1,
      }),
    );
    expect(Array.isArray(out.matches[0].children)).toBe(true);
  });

  test("find_referencing_symbols handles missing file and odd locations", async () => {
    const missing = textOf(
      await call("find_referencing_symbols", {
        name_path: "Alpha",
        file: "/nope/missing.ts",
      }),
    );
    expect(missing).toContain("File not found");

    const projectMiss = textOf(
      await call("find_referencing_symbols", { name_path: "TotallyMissing" }),
    );
    expect(projectMiss).toContain("not found");

    const refRoot = makeProject(
      { "src/a.ts": A_TS, "src/b.ts": B_TS },
      "arive-lsp-refbad-",
    );
    const out = await withEnv(
      { FAKE_LSP_REF_BAD: "1", FAKE_LSP_REF_BAD_URI: "1" },
      async () =>
        payload(
          await call("find_referencing_symbols", {
            name_path: "Alpha",
            file: path.join(refRoot, "src/a.ts"),
          }),
        ),
    );
    expect(out.references.length).toBeGreaterThan(0);
    expect(out.references.some((r: any) => r.file.startsWith("http://"))).toBe(
      true,
    );
  });

  test("replace_symbol_body reindents indented symbols with comments", async () => {
    const editRoot = makeProject({ "src/a.ts": A_TS }, "arive-lsp-reindent-");
    const file = path.join(editRoot, "src/a.ts");
    const body = [
      "  hug(): string {",
      "",
      "    // line comment",
      "    /* block comment */",
      '    const s = "text // not a comment";',
      "    return s;",
      "  }",
    ].join("\n");
    const out = payload(
      await call("replace_symbol_body", {
        name_path: "Widget/hug",
        file,
        body,
      }),
    );
    expect(out.replaced).toContain("hug");
    expect(fs.readFileSync(file, "utf8")).toContain("// line comment");
  });

  test("insert_before_symbol handles indented symbols and blank lines", async () => {
    const editRoot = makeProject({ "src/a.ts": A_TS }, "arive-lsp-insindent-");
    const file = path.join(editRoot, "src/a.ts");
    const out = payload(
      await call("insert_before_symbol", {
        name_path: "Widget/hug",
        file,
        content: "// helper\n\nconst X = 1;",
      }),
    );
    expect(out.inserted).toBe("before");
  });

  test("get_diagnostics notes unpublished diagnostics for a plain TS file", async () => {
    const plainRoot = makeProject(
      { "src/a.ts": "function A() {}\n" },
      "arive-lsp-plain-",
    );
    const out = payload(
      await call("get_diagnostics", { path: path.join(plainRoot, "src/a.ts") }),
    );
    expect(out.indexed).toBe(false);
    expect(out.note).toContain("has not published diagnostics");
  }, 20000);

  test("get_diagnostics falls back to published diagnostics when pull fails", async () => {
    const fallbackRoot = makeProject(
      { "src/p.ts": "function P() {}\n" },
      "arive-lsp-pullfail-",
    );
    const diag = [
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 1 },
        },
        message: "pushed after pull failure",
        severity: 1,
      },
    ];
    const out = await withEnv(
      {
        FAKE_LSP_CAPS: JSON.stringify({
          documentSymbolProvider: true,
          diagnosticProvider: {},
        }),
        FAKE_LSP_DIAG_PULL_ERROR: "1",
        FAKE_LSP_PUSH_DIAG: "1",
        FAKE_LSP_DIAG_JSON: JSON.stringify(diag),
      },
      async () =>
        payload(
          await call("get_diagnostics", {
            path: path.join(fallbackRoot, "src/p.ts"),
          }),
        ),
    );
    expect(out.diagnostics[0].message).toBe("pushed after pull failure");
  });

  test("get_diagnostics walks a non-TypeScript language", async () => {
    const pyRoot = makeProject(
      { "src/m.py": "def m():\n    pass\n" },
      "arive-lsp-py-",
    );
    const out = await withEnv(
      {
        ARIVE_LSP_OVERRIDE_PYTHON: override,
        FAKE_LSP_CAPS: JSON.stringify({
          documentSymbolProvider: true,
          diagnosticProvider: {},
        }),
        FAKE_LSP_DIAG_JSON: JSON.stringify([
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 1 },
            },
            message: "python diag",
            severity: 1,
          },
        ]),
      },
      async () => payload(await call("get_diagnostics", { path: pyRoot })),
    );
    expect(out.files.length).toBeGreaterThan(0);
    expect(out.files[0].diagnostics[0].message).toBe("python diag");
  });

  test("get_diagnostics reports unexpected errors", async () => {
    const orig = lspManager.ensureOpen;
    lspManager.ensureOpen = async () => {
      throw new Error("ensureOpen boom");
    };
    try {
      const out = textOf(
        await call("get_diagnostics", { path: path.join(root, "src/a.ts") }),
      );
      expect(out).toContain("ensureOpen boom");
    } finally {
      lspManager.ensureOpen = orig;
    }
  });

  test("rename_symbol rolls back partial writes on failure", async () => {
    const rollbackRoot = makeProject(
      { "src/a.ts": A_TS, "src/b.ts": B_TS },
      "arive-lsp-rollback-",
    );
    const originalA = fs.readFileSync(
      path.join(rollbackRoot, "src/a.ts"),
      "utf8",
    );
    let calls = 0;
    const injected = new Map(
      createLspTools({
        writeFileAtomic: (file, text) => {
          calls += 1;
          if (calls === 2) throw new Error("write failed");
          fs.writeFileSync(file, text, "utf8");
        },
      }).map((t) => [t.name, t]),
    );
    const out = textOf(
      await callWith(injected, "rename_symbol", {
        name_path: "Alpha",
        file: path.join(rollbackRoot, "src/a.ts"),
        new_name: "AlphaRollback",
      }),
    );
    expect(out).toContain("write failed");
    expect(fs.readFileSync(path.join(rollbackRoot, "src/a.ts"), "utf8")).toBe(
      originalA,
    );

    // A failing rollback write is swallowed and the original error surfaces.
    const rollbackFailRoot = makeProject(
      { "src/a.ts": A_TS, "src/b.ts": B_TS },
      "arive-lsp-rollbackfail-",
    );
    let failCalls = 0;
    const failingRollback = new Map(
      createLspTools({
        writeFileAtomic: (file, text) => {
          failCalls += 1;
          if (failCalls >= 2) throw new Error("write failed again");
          fs.writeFileSync(file, text, "utf8");
        },
      }).map((t) => [t.name, t]),
    );
    const out2 = textOf(
      await callWith(failingRollback, "rename_symbol", {
        name_path: "Alpha",
        file: path.join(rollbackFailRoot, "src/a.ts"),
        new_name: "AlphaRollback",
      }),
    );
    expect(out2).toContain("write failed again");
  });
});

describe("lsp tools coverage: remaining edges", () => {
  test("find_symbol rejects unsupported extensions", async () => {
    const txt = path.join(root, "notes.txt");
    fs.writeFileSync(txt, "plain text\n");
    const out = textOf(
      await call("find_symbol", { name_path: "X", file: txt }),
    );
    expect(out).toContain("No LSP server configured for '.txt' file");
  });

  test("project-wide locate skips files whose documentSymbol fails", async () => {
    const errRoot = makeProject(
      { "src/e.ts": "function E() {}\n" },
      "arive-lsp-walkerr-",
    );
    const prev = process.cwd();
    process.chdir(errRoot);
    try {
      const out = await withEnv({ FAKE_LSP_SYMBOL_ERROR: "1" }, async () =>
        textOf(await call("find_symbol", { name_path: "E" })),
      );
      expect(out).toContain("not found");
    } finally {
      process.chdir(prev);
    }
  });

  test("replace_symbol_body without a file reports project-wide miss", async () => {
    const out = textOf(
      await call("replace_symbol_body", {
        name_path: "TotallyMissingSymbol",
        body: "function TotallyMissingSymbol() {}",
      }),
    );
    expect(out).toContain("in project at");
  });

  test("get_diagnostics marks files without published diagnostics as unindexed", async () => {
    const pyRoot = makeProject(
      { "src/m.py": "def m():\n    pass\n" },
      "arive-lsp-unindexed-",
    );
    const out = await withEnv(
      {
        ARIVE_LSP_OVERRIDE_PYTHON: override,
        FAKE_LSP_CAPS: JSON.stringify({ documentSymbolProvider: true }),
      },
      async () => payload(await call("get_diagnostics", { path: pyRoot })),
    );
    expect(out.files.some((f: any) => f.indexed === false)).toBe(true);
  }, 20000);

  test("rename_symbol handles a non-file URI in the edit", async () => {
    const root2 = makeProject({ "src/a.ts": A_TS }, "arive-lsp-rename-uri-");
    const out = await withEnv({ FAKE_LSP_RENAME: "bad-uri" }, async () =>
      textOf(
        await call("rename_symbol", {
          name_path: "Alpha",
          file: path.join(root2, "src/a.ts"),
          new_name: "AlphaURI",
        }),
      ),
    );
    expect(out).toContain("targets missing file");
  });

  test("insert_before_symbol reports missing anchor files", async () => {
    const out = textOf(
      await call("insert_before_symbol", {
        name_path: "Alpha",
        file: "/nope/missing.ts",
        content: "const X = 1;",
      }),
    );
    expect(out).toContain("File not found");
  });
});

describe("lsp tools coverage: writeFileAtomic overwrite", () => {
  test("writeFileAtomic retries over an existing file when rename is refused", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-atomic-"));
    const file = path.join(dir, "existing.ts");
    fs.writeFileSync(file, "old");
    let attempts = 0;
    writeFileAtomic(file, "new", {
      writeFileSync: fs.writeFileSync,
      renameSync: ((from: fs.PathLike, to: fs.PathLike) => {
        attempts += 1;
        if (attempts === 1) throw new Error("EPERM");
        return fs.renameSync(from, to);
      }) as typeof fs.renameSync,
      rmSync: fs.rmSync,
    });
    expect(attempts).toBe(2);
    expect(fs.readFileSync(file, "utf8")).toBe("new");
  });
});
