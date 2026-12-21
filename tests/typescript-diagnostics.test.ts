import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createLspTools, shutdownLspTools } from "../src/local/lsp/tools.js";

const toolsByName = new Map(createLspTools().map((t) => [t.name, t]));
const tempFile = path.resolve(
  import.meta.dir,
  "..",
  "src",
  "tmp-broken-diagnostics-probe.ts",
);

async function callDiagnostics(absPath: string) {
  const tool = toolsByName.get("get_diagnostics")!;
  const result = (await tool.handler({ path: absPath })) as CallToolResult;
  return JSON.parse(
    result.content[0].type === "text" ? result.content[0].text : "{}",
  ) as Record<string, unknown>;
}

async function cleanup() {
  if (fs.existsSync(tempFile)) fs.rmSync(tempFile, { force: true });
  await shutdownLspTools();
}
afterAll(cleanup);

// The handler starts the TypeScript language server before the compiler
// fallback. CI does not install it; the fake-LSP suite covers the fallback
// itself without external binaries.
const hasTsLsp = Bun.which("typescript-language-server") !== null;

describe.skipIf(!hasTsLsp)(
  "typescript diagnostics via compiler fallback",
  () => {
    test("reports real errors from the TypeScript compiler for a broken file", async () => {
      fs.writeFileSync(
        tempFile,
        'export function boom(): number { return "not a number"; }\nexport const x = undefinedNonexistentSymbol;\n',
      );
      try {
        const payload = await callDiagnostics(tempFile);
        expect(payload.indexed).toBe(true);
        expect(payload.source).toBe("tsc --noEmit");
        const diags = payload.diagnostics as Array<{ message: string }>;
        expect(diags.length).toBeGreaterThanOrEqual(2);
        expect(
          diags.some(
            (d) =>
              d.message.includes("not a number") ||
              d.message.includes("number"),
          ),
        ).toBe(true);
      } finally {
        await cleanup();
      }
    }, 120_000);

    test("project walk reports real TypeScript errors from the compiler fallback", async () => {
      fs.writeFileSync(
        tempFile,
        'export function boom2(): number { return "nope"; }\nexport const y = undefinedNonexistentSymbol2;\n',
      );
      try {
        const result = (await toolsByName
          .get("get_diagnostics")!
          .handler({} as Record<string, unknown>)) as CallToolResult;
        const payload = JSON.parse(
          result.content[0].type === "text" ? result.content[0].text : "{}",
        ) as {
          files: Array<{
            file: string;
            diagnostics: Array<{ message: string }>;
            source?: string;
          }>;
        };
        const entry = payload.files.find(
          (f) => path.resolve(f.file) === tempFile,
        );
        expect(entry).toBeDefined();
        expect(entry!.source).toBe("tsc --noEmit");
        expect(entry!.diagnostics.length).toBeGreaterThanOrEqual(1);
      } finally {
        await cleanup();
      }
    }, 180_000);

    test("reports a clean file as indexed with zero diagnostics", async () => {
      const payload = await callDiagnostics(
        path.resolve(import.meta.dir, "..", "src", "local", "lsp", "types.ts"),
      );
      expect(payload.indexed).toBe(true);
      expect((payload.diagnostics as unknown[]).length).toBe(0);
    }, 120_000);
  },
);
