import { describe, expect, test } from "bun:test";
import type {
  LspPosition,
  LspRange,
  LspTextEdit,
  LspDocumentSymbol,
  LspSymbolInformation,
  LspLocation,
  LspDiagnostic,
  LspTextDocumentEdit,
  LspWorkspaceEdit,
  LspInitializeResult,
} from "../src/local/lsp/types.js";

describe("lsp types coverage", () => {
  test("LspPosition", () => {
    const p: LspPosition = { line: 1, character: 2 };
    expect(p.line).toBe(1);
    expect(p.character).toBe(2);
  });

  test("LspRange", () => {
    const r: LspRange = {
      start: { line: 0, character: 0 },
      end: { line: 1, character: 5 },
    };
    expect(r.start.line).toBe(0);
    expect(r.end.character).toBe(5);
  });

  test("LspTextEdit", () => {
    const e: LspTextEdit = {
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 3 },
      },
      newText: "abc",
    };
    expect(e.newText).toBe("abc");
  });

  test("LspDocumentSymbol", () => {
    const s: LspDocumentSymbol = {
      name: "foo",
      kind: 1,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 3 },
      },
      selectionRange: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 3 },
      },
    };
    expect(s.name).toBe("foo");
  });

  test("LspSymbolInformation", () => {
    const s: LspSymbolInformation = {
      name: "bar",
      kind: 2,
      location: {
        uri: "file:///x",
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 3 },
        },
      },
    };
    expect(s.name).toBe("bar");
  });

  test("LspLocation", () => {
    const l: LspLocation = {
      uri: "file:///x",
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 3 },
      },
    };
    expect(l.uri).toBe("file:///x");
  });

  test("LspDiagnostic", () => {
    const d: LspDiagnostic = {
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 3 },
      },
      message: "error",
      severity: 1,
      source: "tsc",
      code: 123,
    };
    expect(d.message).toBe("error");
  });

  test("LspTextDocumentEdit", () => {
    const e: LspTextDocumentEdit = {
      textDocument: { uri: "file:///x" },
      edits: [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 3 },
          },
          newText: "abc",
        },
      ],
    };
    expect(e.textDocument.uri).toBe("file:///x");
  });

  test("LspWorkspaceEdit", () => {
    const e: LspWorkspaceEdit = {
      changes: {
        "file:///x": [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 3 },
            },
            newText: "abc",
          },
        ],
      },
    };
    expect(Object.keys(e.changes ?? {}).length).toBe(1);
  });

  test("LspInitializeResult", () => {
    const r: LspInitializeResult = { capabilities: {} };
    expect(r.capabilities).toEqual({});
  });
});
