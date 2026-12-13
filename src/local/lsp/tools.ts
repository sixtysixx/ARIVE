import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { pathToFileURL, fileURLToPath } from "url";
import { errorResult, textResult, type LocalTool } from "../../core/results.js";
import { LspClient } from "./client.js";
import {
  LANGUAGE_SPECS,
  languageForPath,
  lspManager,
  projectRootFor,
  serverSpecFor,
  type LspSession,
} from "./manager.js";
import type {
  LspDiagnostic,
  LspDocumentSymbol,
  LspLocation,
  LspRange,
  LspSymbolInformation,
  LspTextEdit,
  LspWorkspaceEdit,
} from "./types.js";

export async function shutdownLspTools(): Promise<void> {
  await lspManager.shutdownAll();
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  ".venv",
  "venv",
  ".next",
  ".turbo",
  "coverage",
  "__pycache__",
  ".idea",
  ".vscode",
]);

interface FlatSymbol {
  name: string;
  kind: string;
  kindId: number;
  qualifiedName: string;
  file: string;
  range: LspRange;
  selectionRange: LspRange;
  depth: number;
  node: OutlineNode;
}

interface OutlineNode {
  name: string;
  kind: string;
  qualifiedName: string;
  line: number;
  file: string;
  children?: OutlineNode[];
}

function kindName(kindId: number): string {
  switch (kindId) {
    case 5:
      return "class";
    case 6:
      return "method";
    case 12:
      return "function";
    case 8:
      return "field";
    case 7:
      return "property";
    case 13:
      return "variable";
    case 14:
      return "constant";
    case 11:
      return "interface";
    case 10:
      return "enum";
    case 4:
      return "namespace";
    case 2:
      return "module";
    case 3:
      return "namespace";
    case 9:
      return "constructor";
    case 23:
      return "class";
    default:
      return "other";
  }
}

function genericRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  const fallback = dir;
  for (;;) {
    for (const spec of Object.values(LANGUAGE_SPECS)) {
      for (const marker of spec.rootMarkers) {
        if (marker.includes("*")) continue;
        try {
          if (fs.existsSync(path.join(dir, marker))) return dir;
        } catch {
          // keep walking
        }
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return fallback;
    dir = parent;
  }
}

function walkSourceFiles(root: string, language?: string): string[] {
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
        if (!SKIP_DIRS.has(entry.name)) visit(full);
      } else if (entry.isFile()) {
        const lang = languageForPath(entry.name);
        if (lang && (!language || lang === language)) out.push(full);
      }
    }
  };
  visit(root);
  out.sort();
  return out;
}

function flattenSymbols(
  symbols: LspDocumentSymbol[] | LspSymbolInformation[],
  file: string,
): FlatSymbol[] {
  const out: FlatSymbol[] = [];
  const isInfo = (
    s: LspDocumentSymbol | LspSymbolInformation,
  ): s is LspSymbolInformation => "location" in s;
  const walkDoc = (
    syms: LspDocumentSymbol[],
    parents: string[],
    depth: number,
  ): OutlineNode[] => {
    const nodes: OutlineNode[] = [];
    for (const s of syms) {
      const recv = /^\(([^)]+)\)\.(.+)$/.exec(s.name);
      const displayName = recv ? recv[2] : s.name;
      const qualified = [
        ...parents,
        ...(recv ? [recv[1]] : []),
        displayName,
      ].join("/");
      const node: OutlineNode = {
        name: displayName,
        kind: kindName(s.kind),
        qualifiedName: qualified,
        line: s.selectionRange.start.line + 1,
        file,
      };
      const childrenTree = s.children?.length
        ? walkDoc(
            s.children,
            [...parents, ...(recv ? [recv[1]] : []), displayName],
            depth + 1,
          )
        : undefined;
      if (childrenTree?.length) node.children = childrenTree;
      nodes.push(node);
      out.push({
        name: displayName,
        kind: kindName(s.kind),
        kindId: s.kind,
        qualifiedName: qualified,
        file,
        range: s.range,
        selectionRange: s.selectionRange,
        depth,
        node,
      });
    }
    return nodes;
  };
  if (symbols.length && symbols.some(isInfo)) {
    for (const s of symbols as LspSymbolInformation[]) {
      const recvInfo = /^\(([^)]+)\)\.(.+)$/.exec(s.name);
      const infoName = recvInfo ? recvInfo[2] : s.name;
      const qualified = recvInfo
        ? `${recvInfo[1]}/${infoName}`
        : s.containerName
          ? `${s.containerName}/${s.name}`
          : s.name;
      out.push({
        name: infoName,
        kind: kindName(s.kind),
        kindId: s.kind,
        qualifiedName: qualified,
        file,
        range: s.location.range,
        selectionRange: s.location.range,
        depth: qualified.split("/").length - 1,
        node: {
          name: infoName,
          kind: kindName(s.kind),
          qualifiedName: qualified,
          line: s.location.range.start.line + 1,
          file,
        },
      });
    }
    return out;
  }
  walkDoc(symbols as LspDocumentSymbol[], [], 0);
  return out;
}

function outlineTree(
  symbols: LspDocumentSymbol[] | LspSymbolInformation[],
  file: string,
): OutlineNode[] {
  return flattenSymbols(symbols, file)
    .filter((s) => s.depth === 0)
    .map((s) => s.node);
}

async function documentSymbols(
  session: LspSession,
  absFile: string,
): Promise<FlatSymbol[]> {
  const uri = pathToFileURL(absFile).href;
  const caps = session.client.serverCapabilities as { [k: string]: unknown };
  if (
    caps.documentSymbolProvider === undefined ||
    caps.documentSymbolProvider === false
  ) {
    // Some servers omit the flag at top level; try the request anyway and only
    // fail if it errors. A missing capability plus a failed request is specific.
  }
  await lspManager.ensureOpen(session, absFile);
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await session.client.request<
        LspDocumentSymbol[] | LspSymbolInformation[] | null
      >("textDocument/documentSymbol", { textDocument: { uri } }, 20000);
      if (Array.isArray(result)) return flattenSymbols(result, absFile);
      if (result === null) {
        lastError = "server returned null (document may not be indexed yet)";
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }
      return [];
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (!session.client.isAlive())
        throw new Error(
          `LSP server died while reading symbols from ${absFile}: ${lastError}`,
        );
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  throw new Error(
    `documentSymbol failed for ${absFile} in ${session.language} session: ${lastError}`,
  );
}

interface Located {
  session: LspSession;
  root: string;
  symbols: FlatSymbol[];
  searchedFiles: string[];
}

/**
 * TypeScript fallback: this server never pushes diagnostics for opened files in some setups,
 * so when the LSP publishes nothing we ask the compiler itself (tsc --noEmit on the project
 * root) and report only that file's errors. Returns null when unavailable/timed out.
 */
function looseKey(p: string): string {
  // Windows paths may differ in case from tsc's output casing; compare loosely.
  return path.normalize(path.resolve(p)).toLowerCase();
}

async function compilerDiagnosticsForRoot(
  root: string,
): Promise<Map<string, LspDiagnostic[]> | null> {
  const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");
  if (!fs.existsSync(tscBin)) return null;
  let output: string;
  try {
    const res = spawnSync(process.execPath, [tscBin, "--noEmit"], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (res.error) return null;
    output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  } catch {
    return null;
  }
  const byFile = new Map<string, LspDiagnostic[]>();
  for (const line of output.split(/\r?\n/)) {
    const m =
      /^(?<file>[^()]+)\((?<line>\d+),(?<col>\d+)\): error TS\d+: (?<msg>.*)$/.exec(
        line.trim(),
      );
    if (!m || !m.groups) continue;
    const file = path.resolve(root, m.groups.file.trim());
    const lineNo = Number(m.groups.line) - 1;
    const col = Math.max(0, Number(m.groups.col) - 1);
    const entry: LspDiagnostic = {
      range: {
        start: { line: lineNo, character: col },
        end: { line: lineNo, character: col + 1 },
      },
      severity: 1,
      message: m.groups.msg.trim(),
    };
    const key = looseKey(file);
    byFile.set(key, [...(byFile.get(key) ?? []), entry]);
  }
  return byFile;
}

async function sessionForFile(
  absFile: string,
): Promise<{ session: LspSession; root: string; language: string }> {
  const language = languageForPath(absFile);
  if (!language) {
    const ext = path.extname(absFile).toLowerCase() || "(no extension)";
    throw new Error(
      `No LSP server configured for '${ext}' file ${absFile}. Supported extensions follow the server table in the task description.`,
    );
  }
  if (!serverSpecFor(language)) {
    throw new Error(
      `No LSP server configured for ${language} ('${path.extname(absFile).toLowerCase()}'). Install the standard ${language} language server or set ARIVE_LSP_OVERRIDE_${language.toUpperCase()}.`,
    );
  }
  const root = projectRootFor(absFile, language);
  const session = await lspManager.sessionFor(language, root);
  return { session, root, language };
}

async function collectSymbols(absFile: string): Promise<FlatSymbol[]> {
  const { session } = await sessionForFile(absFile);
  return documentSymbols(session, absFile);
}

async function locate(namePath: string, file?: string): Promise<Located> {
  if (file) {
    const abs = path.resolve(file);
    if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);
    const { session, root } = await sessionForFile(abs);
    const symbols = await documentSymbols(session, abs);
    return { session, root, symbols, searchedFiles: [abs] };
  }
  const root = genericRoot(process.cwd());
  const files = walkSourceFiles(root);
  const byLanguage = new Map<string, string[]>();
  for (const f of files) {
    const lang = languageForPath(f) as string;
    const list = byLanguage.get(lang) ?? [];
    list.push(f);
    byLanguage.set(lang, list);
  }
  const symbols: FlatSymbol[] = [];
  let session: LspSession | undefined;
  for (const [lang, langFiles] of byLanguage) {
    if (!serverSpecFor(lang)) continue;
    const langRoot = projectRootFor(langFiles[0] as string, lang);
    session = await lspManager.sessionFor(lang, langRoot);
    for (const f of langFiles) {
      const found = await documentSymbols(session, f).catch(
        () => [] as FlatSymbol[],
      );
      symbols.push(...found);
    }
  }
  if (!session) {
    throw new Error(
      `No LSP server configured for any source language under ${root}.`,
    );
  }
  return { session, root, symbols, searchedFiles: files };
}

function scoreMatch(namePath: string, sym: FlatSymbol): number {
  const stem = path.basename(sym.file).replace(/\.[^.]+$/, "");
  const leaf = namePath.split("/").pop() ?? namePath;
  if (sym.qualifiedName === namePath) return 3;
  if (`${stem}/${sym.qualifiedName}` === namePath) return 3;
  if (sym.qualifiedName.endsWith(`/${namePath}`)) return 2;
  if (`${stem}/${sym.qualifiedName}`.endsWith(`/${namePath}`)) return 2;
  if (sym.name === leaf && !namePath.includes("/")) return 1;
  if (sym.name === leaf) return 1;
  return 0;
}

function bestMatches(namePath: string, symbols: FlatSymbol[]): FlatSymbol[] {
  const scored = symbols
    .map((s) => ({ s, score: scoreMatch(namePath, s) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const top = scored[0]?.score ?? 0;
  return scored.filter((x) => x.score === top).map((x) => x.s);
}

function truncateNode(node: OutlineNode, depth: number): OutlineNode {
  if (depth <= 0) {
    const { children, ...rest } = node;
    void children;
    return rest;
  }
  const copy: OutlineNode = { ...node };
  if (node.children)
    copy.children = node.children.map((c) => truncateNode(c, depth - 1));
  return copy;
}

function lineAt(text: string, line1: number): string {
  return text.split("\n")[line1 - 1] ?? "";
}

function snippetFor(file: string, line1: number): string {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
  return lineAt(text, line1).trim();
}

function positionToOffset(
  text: string,
  pos: { line: number; character: number },
): number {
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < pos.line && i < lines.length; i++) {
    offset += (lines[i]?.length ?? 0) + 1;
  }
  const lineText = lines[pos.line] ?? "";
  return offset + Math.min(pos.character, lineText.length);
}

function rangeText(text: string, range: LspRange): string {
  return text.slice(
    positionToOffset(text, range.start),
    positionToOffset(text, range.end),
  );
}

function indentOfLine(text: string, line0: number): string {
  const line = text.split("\n")[line0] ?? "";
  const m = /^[ \t]*/.exec(line);
  return m ? m[0] : "";
}

function lineStartOffset(text: string, line0: number): number {
  return positionToOffset(text, { line: line0, character: 0 });
}

function lineEndOffset(text: string, line0: number): number {
  const lines = text.split("\n");
  return positionToOffset(text, {
    line: line0,
    character: (lines[line0] ?? "").length,
  });
}

function reindent(
  content: string,
  indent: string,
  firstLineAlreadyIndented: boolean,
): string {
  if (!indent) return content;
  return content
    .split("\n")
    .map((line, i) => {
      if (i === 0 && firstLineAlreadyIndented) return line;
      if (!line.trim()) return line;
      return line.startsWith(indent) ? line : indent + line;
    })
    .join("\n");
}

function writeFileAtomic(absFile: string, text: string): void {
  const tmp = `${absFile}.arive-tmp-${process.pid}-${Math.floor(Math.random() * 1e9)}`;
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, absFile);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best effort
    }
    throw err;
  }
}

async function locateUnique(
  namePath: string,
  file: string | undefined,
  verb: string,
): Promise<{ sym: FlatSymbol; session: LspSession }> {
  const located = await locate(namePath, file);
  const matches = bestMatches(namePath, located.symbols);
  if (!matches.length) {
    const where = file
      ? ` in ${path.resolve(file)}`
      : ` in project at ${located.root}`;
    throw new Error(
      `Symbol '${namePath}' not found${where}. Call get_symbols_overview to confirm the qualified name.`,
    );
  }
  const distinct = new Map<string, FlatSymbol>();
  for (const m of matches) {
    distinct.set(
      `${m.file}:${m.selectionRange.start.line}:${m.selectionRange.start.character}:${m.qualifiedName}`,
      m,
    );
  }
  const uniq = [...distinct.values()];
  if (uniq.length > 1) {
    const list = uniq
      .slice(0, 5)
      .map(
        (m) =>
          `${m.qualifiedName} (${m.file}:${m.selectionRange.start.line + 1})`,
      )
      .join(", ");
    throw new Error(
      `Symbol '${namePath}' is ambiguous for ${verb}: ${uniq.length} matches (${list}). Pass file to disambiguate.`,
    );
  }
  return { sym: uniq[0] as FlatSymbol, session: located.session };
}

function applyTextEdits(original: string, edits: LspTextEdit[]): string {
  const spans = edits.map((e) => ({
    start: positionToOffset(original, e.range.start),
    end: positionToOffset(original, e.range.end),
    newText: e.newText,
  }));
  for (const s of spans) {
    if (s.start < 0 || s.end < s.start || s.end > original.length) {
      throw new Error(
        `Invalid edit range [${s.start}, ${s.end}] for file of ${original.length} chars; refusing to apply a partial rename.`,
      );
    }
  }
  spans.sort((a, b) => b.start - a.start);
  let text = original;
  for (const s of spans) {
    text = text.slice(0, s.start) + s.newText + text.slice(s.end);
  }
  return text;
}

function workspaceEditsByFile(
  edit: LspWorkspaceEdit | undefined,
): Map<string, LspTextEdit[]> {
  const byFile = new Map<string, LspTextEdit[]>();
  if (!edit) return byFile;
  if (edit.changes) {
    for (const [uri, edits] of Object.entries(edit.changes)) {
      byFile.set(uri, edits);
    }
  }
  if (edit.documentChanges) {
    for (const dc of edit.documentChanges) {
      byFile.set(dc.textDocument.uri, dc.edits);
    }
  }
  return byFile;
}

function balancedCode(code: string): boolean {
  let stripped = "";
  let i = 0;
  let quote: string | null = null;
  while (i < code.length) {
    const ch = code[i] as string;
    const next = code[i + 1] ?? "";
    if (quote) {
      if (ch === "\\") i += 2;
      else if (ch === quote) {
        quote = null;
        i++;
      } else i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    stripped += ch;
    i++;
  }
  const pairs: { [k: string]: string } = { "(": ")", "[": "]", "{": "}" };
  const closers = new Set([")", "]", "}"]);
  const stack: string[] = [];
  for (const ch of stripped) {
    if (pairs[ch]) stack.push(pairs[ch] as string);
    else if (closers.has(ch)) {
      if (stack.pop() !== ch) return false;
    }
  }
  return stack.length === 0;
}

const OVERVIEW_DESC =
  "Return the structural outline of a file or directory: every symbol, its kind, its qualified name, and its line number — but no implementations.\n**Use this when** you have been given a file path and need to know what is in it before deciding what to read — orienting in unfamiliar code, confirming a symbol exists, surveying a directory's API surface, or deciding which of several candidate files to open. It is almost always the correct first call on a file you have not seen.\n**Do NOT use this when** you already know the exact symbol you need (call `find_symbol` directly — the overview is an extra round trip), or when the file is under ~50 lines (just read it; the outline is not cheaper at that size).\n**Cost:** cheap, typically a few hundred tokens even for a large file.";

const FIND_DESC =
  "Fetch exactly one symbol — or a small matched set — without reading the containing file. This is the highest-leverage tool available: it is what makes a codebase too large to fit in context still workable.\n**Use this when** you know (or can guess) the name of the function or class you need to read, edit, or reason about. Set `include_body: true` when you need to understand or modify the implementation. Leave it false when you only need to confirm the symbol exists or learn its signature.\n**Do NOT use this when** you don't yet know what's in the file — call `get_symbols_overview` first, or you will guess wrong names and burn turns on misses. Do not use it with `include_body: true` on a symbol you merely want to locate; bodies of large functions are the single most expensive thing this server can return.\n**Cost:** outline-level metadata is cheap; `include_body: true` costs proportionally to the function's size. Pay it deliberately.";

const REFS_DESC =
  "Find every place a symbol is used across the whole project, as file path and line number with a short surrounding snippet.\n**Use this when** you are about to change a symbol's signature, behavior, or name and need to know what will break; when you are tracing how a function is actually called in practice; or when you are deciding whether something is dead code before deleting it.\n**Do NOT use this when** you only need to find one call site and you already know where it is (read that file directly); or when you are looking for a *string* or a *concept* rather than a symbol — this tool resolves identifiers, it does not search text, so it will return nothing for a comment, a config key, or a dynamically-dispatched name.\n**Cost:** one call typically replaces five file reads plus a grep.";

const DIAG_DESC =
  "Report compile errors and type warnings the language server has found, for one file or the whole project.\n**Use this when** you have just made an edit and want to verify it landed cleanly; when you are diagnosing why code fails to build without shelling out to a compiler; or when you need to know whether a proposed change is type-safe before committing to it.\n**Do NOT use this when** you want to know whether a change is *correct* — diagnostics catch type and syntax errors, not logic errors, and a clean diagnostics result is not evidence that behavior is right. Do not use it as a substitute for running tests.\n**Caveat:** results are only as fresh as the language server's index. If you edited seconds ago, the server may not have re-analyzed; a suspiciously clean result right after a broken edit means the index is stale, not that the code is fine.";

const REPLACE_DESC =
  "Replace the entire implementation of one named function or method, locating it by symbol name so you never handle line numbers or whitespace matching. Line numbers go stale the instant anything above them changes; symbol names do not.\n**Use this when** you are rewriting a function wholesale — more than roughly half its body changes, or the change spans the whole implementation.\n**Do NOT use this when** you are making a small, surgical edit (one line, one condition, one renamed variable inside the body) — use your harness's ordinary file-edit tool for that. Rewriting a 200-line function to change one `if` re-emits 200 lines, costs far more tokens than the edit is worth, and risks silently altering code you did not intend to touch. Also do not use this to *delete* a symbol (use `safe_delete` semantics or the harness's edit tool) or to append to a function (the body is replaced, not merged).\n**Cost:** proportional to the *new* body's length, not the change's size. This is why it is wrong for small edits.\n**Requires:** the body you pass must be a complete, syntactically valid implementation.";

function insertDesc(position: "before" | "after"): string {
  return `Insert new code immediately ${position} a named symbol, at the symbol boundary rather than at a line number.\n**Use this when** you are adding a helper function adjacent to its only caller, adding a method to a class at a specific position, or adding an import or declaration adjacent to a related one — anywhere the *position relative to a symbol* is what you mean.\n**Do NOT use this when** you are inserting at the top or bottom of a file, or at an arbitrary line, where there is no meaningful anchor symbol — use the harness's edit tool. Do not use it to insert *into* a function body; it inserts as a sibling, not a child.\n**Caveat:** if the anchor symbol does not exist, the call fails rather than guessing a location. That is intentional.`;
}

const RENAME_DESC =
  "Rename a symbol everywhere it is used across the project, scope-aware — it renames the identifier and only the identifier, leaving string literals, comments, and unrelated same-named symbols untouched.\n**Use this when** you are renaming anything that is referenced from more than one place, or when the old name also appears in strings or comments and you must not touch those. This is the correct tool for any rename that crosses a file boundary.\n**Do NOT use this when** you are renaming a local variable inside a function you are already rewriting (fold it into the rewrite); when the name is not a symbol at all but a string, config key, or dynamically-dispatched name (this tool will find nothing — search text instead); or when you intend to change behavior at the same time (rename first, separately, so the two changes are independently reviewable).\n**Caveat:** atomic and project-wide — a rename you did not intend to be global will be global. Confirm scope before calling. If the language server cannot perform a safe rename for this language, this tool returns a clear error. It never silently degrades to text substitution.";

function strArg(
  args: { [k: string]: unknown },
  key: string,
): string | undefined {
  const v = args[key];
  return typeof v === "string" && v.length ? v : undefined;
}

export function createLspTools(): LocalTool[] {
  const readOnly = {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  };
  return [
    {
      name: "get_symbols_overview",
      description: OVERVIEW_DESC,
      annotations: readOnly,
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
      handler: async (args) => {
        try {
          const raw = strArg(args, "path");
          if (!raw)
            return errorResult(
              "path is required: pass a file or directory path.",
            );
          const abs = path.resolve(raw);
          if (!fs.existsSync(abs))
            return errorResult(
              `Path not found: ${abs}. Pass an existing file or directory.`,
            );
          const stat = fs.statSync(abs);
          if (stat.isDirectory()) {
            const files = walkSourceFiles(abs);
            if (!files.length)
              return errorResult(
                `No supported source files found under directory ${abs}.`,
              );
            const outFiles: { file: string; symbols: OutlineNode[] }[] = [];
            for (const f of files) {
              try {
                const found = await collectSymbols(f);
                outFiles.push({ file: f, symbols: outlineTreeFromFlat(found) });
              } catch (err) {
                const message =
                  err instanceof Error ? err.message : String(err);
                return errorResult(
                  `get_symbols_overview failed for ${f}: ${message}`,
                );
              }
            }
            return textResult({ path: abs, files: outFiles });
          }
          const language = languageForPath(abs);
          if (!language) {
            const ext = path.extname(abs).toLowerCase() || "(no extension)";
            return errorResult(
              `No LSP server configured for '${ext}' (${abs}). Supported: ${Object.values(
                LANGUAGE_SPECS,
              )
                .flatMap((s) => s.extensions)
                .join(", ")}.`,
            );
          }
          const found = await collectSymbols(abs);
          return textResult({ path: abs, symbols: outlineTreeFromFlat(found) });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: "find_symbol",
      description: FIND_DESC,
      annotations: readOnly,
      inputSchema: {
        type: "object",
        properties: {
          name_path: { type: "string" },
          include_body: { type: "boolean" },
          depth: { type: "integer" },
          file: { type: "string" },
        },
        required: ["name_path"],
      },
      handler: async (args) => {
        try {
          const namePath = strArg(args, "name_path");
          if (!namePath)
            return errorResult(
              "name_path is required: pass a qualified name such as MyClass/my_method or module/parse_request.",
            );
          const includeBody = args.include_body === true;
          const depth =
            typeof args.depth === "number"
              ? Math.max(0, Math.floor(args.depth))
              : 0;
          const file = strArg(args, "file");
          const located = await locate(namePath, file);
          const matches = bestMatches(namePath, located.symbols);
          if (!matches.length) {
            const where = file
              ? ` in ${path.resolve(file)}`
              : ` in project at ${located.root} (${located.searchedFiles.length} files searched)`;
            return errorResult(
              `Symbol '${namePath}' not found${where}. Call get_symbols_overview on the likely file to confirm the qualified name; do not guess variants repeatedly.`,
            );
          }
          const payload = matches.map((m) => {
            const base: { [k: string]: unknown } = {
              name: m.name,
              kind: m.kind,
              qualifiedName: m.qualifiedName,
              file: m.file,
              line: m.selectionRange.start.line + 1,
              range: m.range,
              selectionRange: m.selectionRange,
            };
            if (depth > 0)
              base.children = truncateNode(m.node, depth).children ?? [];
            if (includeBody) {
              const text = fs.readFileSync(m.file, "utf8");
              base.body = rangeText(text, m.range);
            }
            return base;
          });
          return textResult({ name_path: namePath, matches: payload });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: "find_referencing_symbols",
      description: REFS_DESC,
      annotations: readOnly,
      inputSchema: {
        type: "object",
        properties: {
          name_path: { type: "string" },
          file: { type: "string" },
        },
        required: ["name_path"],
      },
      handler: async (args) => {
        try {
          const namePath = strArg(args, "name_path");
          if (!namePath)
            return errorResult(
              "name_path is required: pass the qualified symbol whose references you need.",
            );
          const file = strArg(args, "file");
          const located = await locate(namePath, file);
          const matches = bestMatches(namePath, located.symbols);
          if (!matches.length) {
            const where = file
              ? ` in ${path.resolve(file)}`
              : ` in project at ${located.root}`;
            return errorResult(
              `Symbol '${namePath}' not found${where}; cannot look up references for an unknown symbol. Call get_symbols_overview first.`,
            );
          }
          const seen = new Set<string>();
          const refs: {
            file: string;
            line: number;
            character: number;
            snippet: string;
            symbol: string;
          }[] = [];
          for (const m of matches) {
            const uri = pathToFileURL(m.file).href;
            const locations = await located.session.client
              .request<LspLocation[] | null>(
                "textDocument/references",
                {
                  textDocument: { uri },
                  position: m.selectionRange.start,
                  context: { includeDeclaration: false },
                },
                30000,
              )
              .catch(() => null);
            if (!locations) continue;
            for (const loc of locations) {
              let refFile = loc.uri;
              try {
                refFile = fileURLToPath(loc.uri);
              } catch {
                // keep uri form
              }
              const key2 = `${refFile}:${loc.range.start.line}:${loc.range.start.character}`;
              if (seen.has(key2)) continue;
              seen.add(key2);
              refs.push({
                file: refFile,
                line: loc.range.start.line + 1,
                character: loc.range.start.character + 1,
                snippet: snippetFor(refFile, loc.range.start.line + 1),
                symbol: m.qualifiedName,
              });
            }
          }
          refs.sort((a, b) =>
            a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
          );
          if (!refs.length) {
            return textResult({
              name_path: namePath,
              references: [],
              note: `Symbol '${namePath}' resolves, but the language server reported no references. It may be unused, dynamically dispatched, or not yet indexed.`,
            });
          }
          return textResult({ name_path: namePath, references: refs });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: "get_diagnostics",
      description: DIAG_DESC,
      annotations: readOnly,
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
      },
      handler: async (args) => {
        try {
          const raw = strArg(args, "path");
          const caveat =
            "Results are only as fresh as the language server index; a clean result seconds after a broken edit may mean the index is stale, not that the code is fine. Diagnostics do not prove correctness — run tests.";
          let walkRoot: string | undefined;
          if (raw) {
            const abs = path.resolve(raw);
            if (!fs.existsSync(abs))
              return errorResult(`Path not found: ${abs}.`);
            if (fs.statSync(abs).isDirectory()) {
              walkRoot = abs;
            } else {
              const { session } = await sessionForFile(abs);
              const { items, fresh } = await diagnosticsForFile(session, abs);
              if (!fresh && languageForPath(abs) === "typescript") {
                const byFile = await compilerDiagnosticsForRoot(
                  projectRootFor(abs, "typescript"),
                );
                // A completed compile means the file was checked: absent key = clean.
                const compilerDiags =
                  byFile === null ? null : (byFile.get(looseKey(abs)) ?? []);
                if (compilerDiags !== null) {
                  return textResult({
                    path: abs,
                    diagnostics: compilerDiags,
                    indexed: true,
                    source: "tsc --noEmit",
                    note: "Language server published no diagnostics for this file; results came from the TypeScript compiler instead.",
                    caveat:
                      "Results come from a fresh `tsc --noEmit` run over the project (the LSP publishes no diagnostics here), not from the language server index — they reflect current file contents. Diagnostics do not prove correctness — run tests.",
                  });
                }
              }
              return textResult({
                path: abs,
                diagnostics: items,
                indexed: fresh,
                ...(fresh
                  ? {}
                  : {
                      note: "Language server has not published diagnostics for this file yet — results may be incomplete.",
                    }),
                caveat,
              });
            }
          }
          const root = walkRoot ?? genericRoot(process.cwd());
          const files = walkSourceFiles(root);
          const results: {
            file: string;
            diagnostics: LspDiagnostic[];
            indexed?: boolean;
            source?: string;
          }[] = [];
          const skipped: { language: string; reason: string }[] = [];
          const byLang = new Map<string, string[]>();
          for (const f of files) {
            const lang = languageForPath(f) as string;
            if (!serverSpecFor(lang)) continue;
            const list = byLang.get(lang);
            if (list) list.push(f);
            else byLang.set(lang, [f]);
          }
          if (!byLang.size)
            return errorResult(
              `No LSP server configured for any source language under ${root}.`,
            );
          for (const [lang, langFiles] of byLang.entries()) {
            // One broken/missing server must not take down the whole walk: skip its group honestly.
            let session: LspSession;
            try {
              session = await lspManager.sessionFor(
                lang,
                projectRootFor(langFiles[0] as string, lang),
              );
            } catch (err) {
              skipped.push({
                language: lang,
                reason: err instanceof Error ? err.message : String(err),
              });
              continue;
            }
            // One compiler pass per TypeScript group instead of one per file.
            const compilerMap =
              lang === "typescript"
                ? await compilerDiagnosticsForRoot(
                    projectRootFor(langFiles[0] as string, "typescript"),
                  )
                : null;
            for (const f of langFiles) {
              // Check compiler results first for TypeScript files to avoid LSP polling
              // (fresh=false always → 5s poll per file otherwise).
              if (lang === "typescript" && compilerMap !== null) {
                const cdiags = compilerMap.get(looseKey(f));
                if (cdiags?.length) {
                  results.push({
                    file: f,
                    diagnostics: cdiags,
                    source: "tsc --noEmit",
                  });
                }
                continue;
              }
              const { items, fresh } = await diagnosticsForFile(session, f);
              if (fresh && items.length)
                results.push({ file: f, diagnostics: items });
              else if (compilerMap !== null) {
                const diags = compilerMap.get(looseKey(f)) ?? [];
                if (diags.length)
                  results.push({
                    file: f,
                    diagnostics: diags,
                    source: "tsc --noEmit",
                  });
              } else if (!fresh) {
                results.push({ file: f, diagnostics: [], indexed: false });
              }
            }
          }
          return textResult({
            root,
            files: results,
            ...(skipped.length ? { skipped } : {}),
            caveat,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: "replace_symbol_body",
      description: REPLACE_DESC,
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          name_path: { type: "string" },
          body: { type: "string" },
          file: { type: "string" },
        },
        required: ["name_path", "body"],
      },
      handler: async (args) => {
        try {
          const namePath = strArg(args, "name_path");
          const body = strArg(args, "body");
          const file = strArg(args, "file");
          if (!namePath)
            return errorResult(
              "name_path is required: pass the qualified symbol to replace.",
            );
          if (!body)
            return errorResult(
              "body is required: pass the complete new implementation, including its declaration.",
            );
          const leaf = namePath.split("/").pop() ?? namePath;
          if (!new RegExp(`\\b${escapeRegExp(leaf)}\\b`).test(body)) {
            return errorResult(
              `body must be a complete implementation of '${leaf}' including its declaration; it does not mention '${leaf}'. No file was changed.`,
            );
          }
          if (!balancedCode(body)) {
            return errorResult(
              "body has unbalanced brackets/parentheses (or an unterminated string/comment); refusing a syntactically invalid replacement. No file was changed.",
            );
          }
          const { sym, session } = await locateUnique(
            namePath,
            file,
            "replace_symbol_body",
          );
          const text = fs.readFileSync(sym.file, "utf8");
          const indent = indentOfLine(text, sym.range.start.line);
          const start = positionToOffset(text, sym.range.start);
          const end = positionToOffset(text, sym.range.end);
          const newBody = reindent(body.replace(/\s+$/, ""), indent, true);
          const forbids = sym.file;
          void forbids;
          const next = text.slice(0, start) + newBody + text.slice(end);
          writeFileAtomic(sym.file, next);
          lspManager.notifyChanged(session, sym.file, next);
          return textResult({
            replaced: sym.qualifiedName,
            file: sym.file,
            line: sym.selectionRange.start.line + 1,
            note: "Replacement landed by symbol range (no line-offset addressing). Re-run get_diagnostics and tests to verify behavior.",
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: "insert_before_symbol",
      description: insertDesc("before"),
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          name_path: { type: "string" },
          content: { type: "string" },
          file: { type: "string" },
        },
        required: ["name_path", "content"],
      },
      handler: async (args) => insertBoundary(args, true),
    },
    {
      name: "insert_after_symbol",
      description: insertDesc("after"),
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          name_path: { type: "string" },
          content: { type: "string" },
          file: { type: "string" },
        },
        required: ["name_path", "content"],
      },
      handler: async (args) => insertBoundary(args, false),
    },
    {
      name: "rename_symbol",
      description: RENAME_DESC,
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          name_path: { type: "string" },
          new_name: { type: "string" },
          file: { type: "string" },
        },
        required: ["name_path", "new_name"],
      },
      handler: async (args) => {
        try {
          const namePath = strArg(args, "name_path");
          const newName = strArg(args, "new_name");
          const file = strArg(args, "file");
          if (!namePath)
            return errorResult(
              "name_path is required: pass the qualified symbol to rename.",
            );
          if (!newName || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(newName)) {
            return errorResult(
              `new_name '${newName ?? ""}' is not a valid identifier; pass the bare new name (no path, no punctuation).`,
            );
          }
          const leaf = namePath.split("/").pop() ?? namePath;
          if (newName === leaf)
            return errorResult(
              `new_name is already '${leaf}'; nothing to rename.`,
            );
          const { sym, session } = await locateUnique(
            namePath,
            file,
            "rename_symbol",
          );
          const uri = pathToFileURL(sym.file).href;
          let edit: LspWorkspaceEdit | null = null;
          try {
            edit = await session.client.request<LspWorkspaceEdit | null>(
              "textDocument/rename",
              {
                textDocument: { uri },
                position: sym.selectionRange.start,
                newName,
              },
              30000,
            );
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return errorResult(
              `rename_symbol is unsupported by this backend for ${sym.qualifiedName} in ${sym.file}: the language server rejected textDocument/rename (${message}). It never falls back to text substitution; rename manually with your harness edit tool if you must.`,
            );
          }
          if (!edit) {
            return errorResult(
              `rename_symbol is unsupported by this backend for ${sym.qualifiedName} in ${sym.file}: the language server returned no edit. It never falls back to text substitution.`,
            );
          }
          const byFile = workspaceEditsByFile(edit);
          if (!byFile.size) {
            return errorResult(
              `Language server returned an empty rename edit for ${sym.qualifiedName}; refusing to guess. No file was changed.`,
            );
          }
          // Pre-read and pre-validate every file before writing any of them.
          const planned: {
            file: string;
            original: string;
            next: string;
            edits: number;
          }[] = [];
          let totalEdits = 0;
          for (const [editUri, edits] of byFile) {
            let target = editUri;
            try {
              target = fileURLToPath(editUri);
            } catch {
              // keep uri form; read will fail specifically below
            }
            if (!fs.existsSync(target))
              throw new Error(
                `Rename edit targets missing file ${target}; refusing a partial rename.`,
              );
            const original = fs.readFileSync(target, "utf8");
            const next = applyTextEdits(original, edits);
            planned.push({ file: target, original, next, edits: edits.length });
            totalEdits += edits.length;
          }
          const written: typeof planned = [];
          try {
            for (const p of planned) {
              if (p.next !== p.original) {
                writeFileAtomic(p.file, p.next);
                written.push(p);
              }
            }
          } catch (err) {
            // Roll back anything already written so the rename stays atomic.
            for (const p of written) {
              try {
                writeFileAtomic(p.file, p.original);
              } catch {
                // best effort rollback
              }
            }
            throw err instanceof Error ? err : new Error(String(err));
          }
          for (const p of written)
            lspManager.notifyChanged(session, p.file, p.next);
          return textResult({
            renamed: sym.qualifiedName,
            newName,
            filesChanged: written.map((p) => p.file),
            edits: totalEdits,
            note: "Applied the language-server WorkspaceEdit atomically; strings/comments untouched by construction.",
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
  ];
}

function outlineTreeFromFlat(flat: FlatSymbol[]): OutlineNode[] {
  return flat.filter((s) => s.depth === 0).map((s) => s.node);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function insertBoundary(args: { [k: string]: unknown }, before: boolean) {
  try {
    const namePath = strArg(args, "name_path");
    const content = strArg(args, "content");
    const file = strArg(args, "file");
    const tool = before ? "insert_before_symbol" : "insert_after_symbol";
    if (!namePath)
      return errorResult("name_path is required: pass the anchor symbol.");
    if (!content)
      return errorResult(
        "content is required: pass the code to insert as a sibling of the anchor symbol.",
      );
    const { sym, session } = await locateUnique(namePath, file, tool);
    const text = fs.readFileSync(sym.file, "utf8");
    const indent = indentOfLine(text, sym.range.start.line);
    const indented = reindent(content.replace(/\s+$/, ""), indent, false);
    let next: string;
    if (before) {
      const at = lineStartOffset(text, sym.range.start.line);
      const lead = at > 0 && text[at - 1] !== "\n" ? "\n" : "";
      next = text.slice(0, at) + lead + indented + "\n\n" + text.slice(at);
    } else {
      const at = lineEndOffset(text, sym.range.end.line);
      next = text.slice(0, at) + "\n\n" + indented + text.slice(at);
    }
    writeFileAtomic(sym.file, next);
    lspManager.notifyChanged(session, sym.file, next);
    return textResult({
      inserted: before ? "before" : "after",
      anchor: sym.qualifiedName,
      file: sym.file,
      line: sym.selectionRange.start.line + 1,
    });
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err));
  }
}

async function diagnosticsForFile(
  session: LspSession,
  absFile: string,
): Promise<{ items: LspDiagnostic[]; fresh: boolean }> {
  const uri = pathToFileURL(absFile).href;
  await lspManager.ensureOpen(session, absFile);
  const caps = session.client.serverCapabilities as { [k: string]: unknown };
  const hasClass = caps.diagnosticProvider;
  if (hasClass !== undefined && hasClass !== false) {
    try {
      const result = await session.client.request<
        { items?: LspDiagnostic[] } | LspDiagnostic[]
      >("textDocument/diagnostic", { textDocument: { uri } }, 20000);
      const items = Array.isArray(result) ? result : (result?.items ?? []);
      return { items, fresh: true };
    } catch {
      // fall through to published diagnostics
    }
  }
  // Published diagnostics: brief settle for servers that push after didOpen. A URI the server
  // has never answered must be reported as not-indexed, not as a clean file.
  for (let i = 0; i < 50; i++) {
    if (session.client.isDiagnosticsReceived(uri)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const pushed = session.client.diagnosticsByUri.get(uri) ?? [];
  return { items: pushed, fresh: session.client.isDiagnosticsReceived(uri) };
}

export type { LspClient };
