import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// A tiny scripted LSP server for coverage tests. It implements just enough of
// the protocol (initialize, documentSymbol, references, rename, diagnostics)
// and exposes env switches for error and edge-case paths.

let buffer = Buffer.alloc(0);
const opened = new Map<string, string>();
let nullRemaining = process.env.FAKE_LSP_NULL_COUNT
  ? Number(process.env.FAKE_LSP_NULL_COUNT)
  : 0;

function send(msg: unknown): void {
  const body = JSON.stringify(msg);
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function sendRaw(text: string): void {
  process.stdout.write(text);
}

interface SymbolRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

function braceRange(lines: string[], startLine: number): SymbolRange {
  let depth = 0;
  let seenBrace = false;
  for (let i = startLine; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    for (const ch of line) {
      if (ch === "{") {
        depth += 1;
        seenBrace = true;
      } else if (ch === "}") {
        depth -= 1;
      }
    }
    if (seenBrace && depth <= 0) {
      return {
        start: { line: startLine, character: 0 },
        end: { line: i, character: line.length },
      };
    }
  }
  return {
    start: { line: startLine, character: 0 },
    end: { line: lines.length - 1, character: (lines.at(-1) ?? "").length },
  };
}

interface DocSymbol {
  name: string;
  kind: number;
  range: SymbolRange;
  selectionRange: SymbolRange;
  children?: DocSymbol[];
}

function symbolsFor(text: string): DocSymbol[] {
  const lines = text.split("\n");
  const symbols: DocSymbol[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fn = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/.exec(line);
    if (fn) {
      symbols.push({
        name: fn[1] as string,
        kind: 12,
        range: braceRange(lines, i),
        selectionRange: {
          start: { line: i, character: 0 },
          end: { line: i, character: line.length },
        },
      });
      continue;
    }
    const cls = /^(?:export\s+)?class\s+(\w+)/.exec(line);
    if (cls) {
      const range = braceRange(lines, i);
      const children: DocSymbol[] = [];
      for (let j = i + 1; j <= range.end.line && j < lines.length; j += 1) {
        const childLine = lines[j] ?? "";
        const method = /^\s+(?:async\s+)?(\w+)\s*\(/.exec(childLine);
        if (method) {
          children.push({
            name: method[1] as string,
            kind: 6,
            range: braceRange(lines, j),
            selectionRange: {
              start: { line: j, character: 0 },
              end: { line: j, character: childLine.length },
            },
          });
        }
      }
      symbols.push({
        name: cls[1] as string,
        kind: 5,
        range,
        selectionRange: {
          start: { line: i, character: 0 },
          end: { line: i, character: line.length },
        },
        ...(children.length ? { children } : {}),
      });
      continue;
    }
    const constant = /^(?:export\s+)?const\s+(\w+)/.exec(line);
    if (constant) {
      symbols.push({
        name: constant[1] as string,
        kind: 14,
        range: {
          start: { line: i, character: 0 },
          end: { line: i, character: line.length },
        },
        selectionRange: {
          start: { line: i, character: 0 },
          end: { line: i, character: line.length },
        },
      });
    }
  }
  return symbols;
}

function flatten(symbols: DocSymbol[]): DocSymbol[] {
  const out: DocSymbol[] = [];
  for (const s of symbols) {
    out.push(s);
    if (s.children) out.push(...flatten(s.children));
  }
  return out;
}

function fileForUri(uri: string): string | undefined {
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        visit(full);
      } else if (entry.isFile() && /\.(ts|js)$/.test(entry.name)) {
        out.push(full);
      }
    }
  };
  visit(root);
  return out;
}

function wordOccurrences(
  text: string,
  word: string,
): Array<{ line: number; character: number }> {
  const out: Array<{ line: number; character: number }> = [];
  const re = new RegExp(`\\b${word}\\b`, "g");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(lines[i] ?? "")) !== null) {
      out.push({ line: i, character: m.index });
    }
  }
  return out;
}

function handle(msg: Record<string, unknown>): void {
  const id = msg.id as number | undefined;
  const method = msg.method as string | undefined;
  const params = (msg.params ?? {}) as Record<string, unknown>;

  if (method === undefined) return; // response to our own request

  const respond = (result: unknown): void => {
    send({ jsonrpc: "2.0", id, result });
  };
  const fail = (code: number, message: string): void => {
    send({ jsonrpc: "2.0", id, error: { code, message } });
  };

  if (method === "initialize") {
    const capsRaw = process.env.FAKE_LSP_CAPS;
    let capabilities: Record<string, unknown> = {
      documentSymbolProvider: true,
    };
    if (capsRaw) {
      try {
        capabilities = JSON.parse(capsRaw) as Record<string, unknown>;
      } catch {
        capabilities = { documentSymbolProvider: true };
      }
    }
    if (process.env.FAKE_LSP_APPLY_EDIT === "1") {
      send({
        jsonrpc: "2.0",
        id: 9001,
        method: "workspace/applyEdit",
        params: { edit: {} },
      });
    }
    if (process.env.FAKE_LSP_JUNK === "1") {
      // No Content-Length header, then a valid frame with malformed JSON body.
      sendRaw("X-Junk: 1\r\n\r\n");
      const body = "{not json";
      sendRaw(`Content-Length: ${body.length}\r\n\r\n${body}`);
    }
    respond({ capabilities });
    return;
  }

  if (method === "shutdown") {
    respond(null);
    return;
  }

  if (method === "textDocument/didOpen") {
    const td = params.textDocument as { uri?: string; text?: string };
    if (td?.uri) opened.set(td.uri, td.text ?? "");
    if (process.env.FAKE_LSP_PUSH_DIAG === "1" && td?.uri) {
      const itemsRaw = process.env.FAKE_LSP_DIAG_JSON ?? "[]";
      let items: unknown = [];
      try {
        items = JSON.parse(itemsRaw);
      } catch {
        items = [];
      }
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri: td.uri, diagnostics: items },
      });
    }
    return;
  }

  if (method === "textDocument/didChange") {
    const td = params.textDocument as { uri?: string };
    const changes = params.contentChanges as Array<{ text?: string }>;
    if (td?.uri && changes?.[0]?.text !== undefined) {
      opened.set(td.uri, changes[0].text as string);
    }
    return;
  }

  if (method === "textDocument/documentSymbol") {
    if (process.env.FAKE_LSP_DIE_ON_SYMBOL === "1") {
      process.exit(0);
    }
    if (process.env.FAKE_LSP_SYMBOL_OBJECT === "1") {
      respond({ not: "an array" });
      return;
    }
    if (process.env.FAKE_LSP_SYMBOL_ERROR === "1") {
      fail(-32000, "documentSymbol exploded");
      return;
    }
    if (nullRemaining > 0) {
      nullRemaining -= 1;
      respond(null);
      return;
    }
    const td = params.textDocument as { uri?: string };
    const file = td?.uri ? fileForUri(td.uri) : undefined;
    let text = td?.uri ? opened.get(td.uri) : undefined;
    if (text === undefined && file) {
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        text = "";
      }
    }
    if (process.env.FAKE_LSP_ALL_KINDS === "1") {
      const kinds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 23];
      respond(
        kinds.map((kind, index) => ({
          name: `sym${kind}`,
          kind,
          range: {
            start: { line: index, character: 0 },
            end: { line: index, character: 5 },
          },
          selectionRange: {
            start: { line: index, character: 0 },
            end: { line: index, character: 5 },
          },
        })),
      );
      return;
    }
    const symbols = symbolsFor(text ?? "");
    if (process.env.FAKE_LSP_SYMBOL_INFO === "1") {
      const flat = flatten(symbols);
      respond(
        flat.map((s) => {
          const isChild = s.kind === 6;
          return {
            name: isChild ? `(Widget).${s.name}` : s.name,
            kind: s.kind,
            containerName: !isChild && s.name === "Label" ? "mod" : undefined,
            location: { uri: td?.uri, range: s.range },
          };
        }),
      );
      return;
    }
    respond(symbols);
    return;
  }

  if (method === "textDocument/references") {
    const td = params.textDocument as { uri?: string };
    const position = params.position as {
      line?: number;
      character?: number;
    };
    const file = td?.uri ? fileForUri(td.uri) : undefined;
    if (!file || !position) {
      respond([]);
      return;
    }
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      respond([]);
      return;
    }
    const lines = text.split("\n");
    const lineText = lines[position.line ?? 0] ?? "";
    const symbols = flatten(symbolsFor(text));
    const hit = symbols.find(
      (s) =>
        s.selectionRange.start.line === position.line ||
        (s.range.start.line <= (position.line ?? 0) &&
          s.range.end.line >= (position.line ?? 0)),
    );
    const word =
      hit?.name ??
      /[A-Za-z_$][A-Za-z0-9_$]*/.exec(
        lineText.slice(position.character ?? 0),
      )?.[0] ??
      "";
    if (!word) {
      respond([]);
      return;
    }
    const locations: Array<{
      uri: string;
      range: SymbolRange;
    }> = [];
    if (process.env.FAKE_LSP_REF_BAD === "1") {
      locations.push({
        uri: pathToFileURL(path.dirname(file)).href,
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 1 },
        },
      });
    }
    if (process.env.FAKE_LSP_REF_BAD_URI === "1") {
      locations.push({
        uri: "http://example.com/remote.ts",
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 1 },
        },
      });
    }
    for (const f of sourceFiles(path.dirname(file))) {
      let ftext = "";
      try {
        ftext = fs.readFileSync(f, "utf8");
      } catch {
        continue;
      }
      for (const occ of wordOccurrences(ftext, word)) {
        if (f === file && occ.line === (position.line ?? 0)) continue;
        locations.push({
          uri: pathToFileURL(f).href,
          range: {
            start: { line: occ.line, character: occ.character },
            end: { line: occ.line, character: occ.character + word.length },
          },
        });
      }
    }
    respond(locations);
    return;
  }

  if (method === "textDocument/rename") {
    if (process.env.FAKE_LSP_RENAME === "error") {
      fail(-32000, "rename unsupported");
      return;
    }
    if (process.env.FAKE_LSP_RENAME === "null") {
      respond(null);
      return;
    }
    if (process.env.FAKE_LSP_RENAME === "empty") {
      respond({ changes: {} });
      return;
    }
    const td = params.textDocument as { uri?: string };
    const position = params.position as { line?: number; character?: number };
    const newName = String(params.newName ?? "");
    const file = td?.uri ? fileForUri(td.uri) : undefined;
    if (!file || !position) {
      respond(null);
      return;
    }
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      respond(null);
      return;
    }
    const symbols = flatten(symbolsFor(text));
    const hit = symbols.find(
      (s) =>
        s.range.start.line <= (position.line ?? 0) &&
        s.range.end.line >= (position.line ?? 0),
    );
    const word = hit?.name ?? "";
    if (!word) {
      respond(null);
      return;
    }
    const changes: Record<string, unknown[]> = {};
    for (const f of sourceFiles(path.dirname(file))) {
      let ftext = "";
      try {
        ftext = fs.readFileSync(f, "utf8");
      } catch {
        continue;
      }
      const occ = wordOccurrences(ftext, word);
      if (!occ.length) continue;
      const uri = pathToFileURL(f).href;
      if (process.env.FAKE_LSP_RENAME === "bad-range") {
        changes[uri] = [
          {
            range: {
              start: { line: 1, character: 0 },
              end: { line: 0, character: 0 },
            },
            newText: newName,
          },
        ];
        continue;
      }
      if (process.env.FAKE_LSP_RENAME === "bad-uri") {
        changes["http://example.com/ghost.ts"] = [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 1 },
            },
            newText: newName,
          },
        ];
        continue;
      }
      if (process.env.FAKE_LSP_RENAME === "missing-file") {
        changes[pathToFileURL(path.join(path.dirname(f), "ghost.ts")).href] = [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 1 },
            },
            newText: newName,
          },
        ];
        continue;
      }
      changes[uri] = occ.map((o) => ({
        range: {
          start: { line: o.line, character: o.character },
          end: { line: o.line, character: o.character + word.length },
        },
        newText: newName,
      }));
    }
    if (process.env.FAKE_LSP_RENAME === "doc-changes") {
      respond({
        documentChanges: Object.entries(changes).map(([uri, edits]) => ({
          textDocument: { uri },
          edits,
        })),
      });
      return;
    }
    respond({ changes });
    return;
  }

  if (method === "textDocument/diagnostic") {
    if (process.env.FAKE_LSP_DIAG_PULL_ERROR === "1") {
      fail(-32000, "pull diagnostics failed");
      return;
    }
    const itemsRaw = process.env.FAKE_LSP_DIAG_JSON ?? "[]";
    let items: unknown = [];
    try {
      items = JSON.parse(itemsRaw);
    } catch {
      items = [];
    }
    respond({ items });
    return;
  }

  if (method === "never/answer") {
    // Deliberately unanswered, for request-timeout tests.
    return;
  }

  if (id !== undefined) {
    respond(null);
  }
}

process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString("utf8");
    const m = /Content-Length:\s*(\d+)/i.exec(header);
    if (!m) {
      buffer = buffer.subarray(headerEnd + 4);
      continue;
    }
    const len = Number(m[1]);
    const total = headerEnd + 4 + len;
    if (buffer.length < total) return;
    const body = buffer.subarray(headerEnd + 4, total).toString("utf8");
    buffer = buffer.subarray(total);
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(body) as Record<string, unknown>;
    } catch {
      continue;
    }
    handle(msg);
  }
});

if (process.env.FAKE_LSP_STDERR) {
  process.stderr.write(process.env.FAKE_LSP_STDERR);
}
if (process.env.FAKE_LSP_EXIT_ON_INIT === "1") {
  process.exit(3);
}
