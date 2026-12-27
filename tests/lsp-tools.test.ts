import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createLspTools, shutdownLspTools } from "../src/local/lsp/tools.js";
import type { LocalTool } from "../src/core/results.js";

const toolsByName = new Map<string, LocalTool>();
let dir = "";
let originalCwd = "";
let samplePath = "";
let bPath = "";
let cPath = "";
let bigPath = "";

function payload(result: CallToolResult): any {
  const block = result.content[0];
  if (!block || block.type !== "text") {
    throw new Error("expected a text payload");
  }
  return JSON.parse(block.text);
}

async function call(
  name: string,
  args: { [k: string]: unknown },
): Promise<CallToolResult> {
  const tool = toolsByName.get(name) as LocalTool;
  return tool.handler(args);
}

function write(rel: string, content: string): string {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

beforeAll(() => {
  originalCwd = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-lsp-"));
  for (const t of createLspTools()) toolsByName.set(t.name, t);
  process.chdir(dir);
  write("go.mod", "module example.com/semtest\n\ngo 1.23\n");

  samplePath = write(
    "sample.go",
    [
      "package sample",
      "",
      "func Alpha(x int) int {",
      "\treturn x + 1",
      "}",
      "",
      "type Widget struct{}",
      "",
      "func (w Widget) Hug() string {",
      '\treturn "hug-body-marker"',
      "}",
      "",
      'const Label = "Alpha"',
      "",
      "// Alpha mentioned in a comment",
      "func CallAlpha() int { return Alpha(1) }",
      "",
    ].join("\n"),
  );

  bPath = write(
    "b.go",
    ["package sample", "", "func UseB() {", "\tAlpha(2)", "}", ""].join("\n"),
  );

  cPath = write(
    "c.go",
    ["package sample", "", "func UseC() {", "\tAlpha(3)", "}", ""].join("\n"),
  );

  const lines: string[] = [];
  lines.push("package sample");
  lines.push("");
  lines.push('func NearTarget() string { return "near-old" }');
  lines.push("");
  for (let i = 0; i < 140; i++) {
    lines.push(`func Filler${i}() string {`);
    lines.push(`\treturn "filler-body-${i}"`);
    lines.push("}");
    lines.push("");
    lines.push(`func FillerB${i}() string { return "filler-b-body-${i}" }`);
    lines.push("");
  }
  lines.push("func FarTarget() string {");
  lines.push('\treturn "far-old"');
  lines.push("}");
  lines.push("");
  bigPath = write("big.go", lines.join("\n"));
});

afterAll(async () => {
  await shutdownLspTools();
  process.chdir(originalCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

// gopls is an optional external dependency; CI does not install it. The fake-LSP
// suite in lsp-tools-coverage.test.ts covers the tool behavior without it.
const hasGopls = Bun.which("gopls") !== null;

describe.skipIf(!hasGopls)("semantic code tools (real gopls)", () => {
  test("get_symbols_overview on a 500+ line file returns symbols and zero bodies", async () => {
    const result = await call("get_symbols_overview", { path: bigPath });
    expect(result.isError).toBeUndefined();
    const text = JSON.stringify(payload(result));
    expect(fs.readFileSync(bigPath, "utf8").split("\n").length).toBeGreaterThan(
      500,
    );
    expect(text).toContain("FarTarget");
    expect(text).toContain("NearTarget");
    expect(text).not.toContain("filler-body-");
    expect(text).not.toContain("filler-b-body-");
    expect(text).not.toContain("far-old");
  }, 60000);

  test("find_symbol without body is at least 10x smaller than the file and has no body key", async () => {
    const result = await call("find_symbol", {
      name_path: "FarTarget",
      file: bigPath,
      include_body: false,
    });
    expect(result.isError).toBeUndefined();
    const data = payload(result);
    expect(data.matches.length).toBeGreaterThan(0);
    expect("body" in data.matches[0]).toBe(false);
    const fileLen = fs.readFileSync(bigPath, "utf8").length;
    expect(JSON.stringify(data).length * 10).toBeLessThan(fileLen);
  }, 60000);

  test("find_symbol with include_body returns only that body", async () => {
    const result = await call("find_symbol", {
      name_path: "Widget/Hug",
      file: samplePath,
      include_body: true,
    });
    expect(result.isError).toBeUndefined();
    const data = payload(result);
    expect(data.matches[0].body).toContain("hug-body-marker");
    expect(data.matches[0].body).not.toContain("CallAlpha");
  }, 60000);

  test("find_referencing_symbols finds callers in 3 files with file and line", async () => {
    const result = await call("find_referencing_symbols", {
      name_path: "Alpha",
    });
    expect(result.isError).toBeUndefined();
    const data = payload(result);
    const files = data.references.map((r: any) => r.file);
    expect(files).toContain(bPath);
    expect(files).toContain(cPath);
    expect(files).toContain(samplePath);
    const bRef = data.references.find(
      (r: any) => r.file === bPath && r.line === 4,
    );
    expect(bRef).toBeDefined();
    expect(bRef.snippet).toContain("Alpha(2)");
  }, 60000);

  test("insert_before/after place siblings at the symbol boundary", async () => {
    const before = await call("insert_before_symbol", {
      name_path: "Alpha",
      file: samplePath,
      content: "func BeforeAlpha() {}",
    });
    expect(before.isError).toBeUndefined();
    const after = await call("insert_after_symbol", {
      name_path: "Alpha",
      file: samplePath,
      content: "func AfterAlpha() {}",
    });
    expect(after.isError).toBeUndefined();
    const text = fs.readFileSync(samplePath, "utf8");
    expect(text.indexOf("BeforeAlpha")).toBeLessThan(
      text.indexOf("func Alpha"),
    );
    expect(text.indexOf("AfterAlpha")).toBeGreaterThan(
      text.indexOf("func Alpha"),
    );
    expect(text.indexOf("AfterAlpha")).toBeLessThan(
      text.indexOf("type Widget"),
    );
  }, 60000);

  test("get_diagnostics reports the gopls error for one file", async () => {
    const dPath = write(
      "diag.go",
      "package sample\n\nfunc Bad() int { return UndefinedThing }\n",
    );
    const result = await call("get_diagnostics", { path: dPath });
    expect(result.isError).toBeUndefined();
    const data = payload(result);
    expect(JSON.stringify(data)).toContain("UndefinedThing");
    expect(data.caveat).toContain("stale");
  }, 60000);

  test("replace_symbol_body is not line-offset dependent (far then near)", async () => {
    const far = await call("replace_symbol_body", {
      name_path: "FarTarget",
      file: bigPath,
      body: 'func FarTarget() string { return "far-new" }',
    });
    expect(far.isError).toBeUndefined();
    const near = await call("replace_symbol_body", {
      name_path: "NearTarget",
      file: bigPath,
      body: 'func NearTarget() string { return "near-new" }',
    });
    expect(near.isError).toBeUndefined();
    const text = fs.readFileSync(bigPath, "utf8");
    expect(text).toContain("far-new");
    expect(text).toContain("near-new");
    expect(text).not.toContain("far-old");
  }, 60000);

  test("rename_symbol renames identifiers only, leaving string and comment untouched", async () => {
    const result = await call("rename_symbol", {
      name_path: "Alpha",
      new_name: "Beta2",
      file: samplePath,
    });
    expect(result.isError).toBeUndefined();
    const aText = fs.readFileSync(samplePath, "utf8");
    const bText = fs.readFileSync(bPath, "utf8");
    expect(aText).toContain("func Beta2");
    expect(aText).toContain('"Alpha"');
    expect(aText).toContain("// Alpha mentioned in a comment");
    expect(bText).toContain("Beta2(2)");
  }, 60000);

  test("errors are specific: missing symbol and unsupported extension", async () => {
    const missing = await call("find_symbol", {
      name_path: "DoesNotExistXYZ",
      file: samplePath,
    });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(payload(missing))).toContain("not found");

    const xyz = write("thing.xyz", "hello\n");
    const unsupported = await call("get_symbols_overview", { path: xyz });
    expect(unsupported.isError).toBe(true);
    expect(JSON.stringify(payload(unsupported))).toContain(
      "No LSP server configured",
    );
  }, 60000);
});

describe("lsp tool descriptions", () => {
  test("every tool description contains a Do NOT use clause", () => {
    for (const tool of createLspTools()) {
      expect(tool.description).toContain("Do NOT use this when");
    }
  });
});
