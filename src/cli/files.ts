import * as fs from "node:fs";
import * as path from "node:path";

export const RULE_START = "<!-- arive:start -->";

export const RULE_END = "<!-- arive:end -->";

export const DSH_MCP_START = "# arive:start";

export const DSH_MCP_END = "# arive:end";

export const DSH_HOOK_START = "# arive-hook:start";

export const DSH_HOOK_END = "# arive-hook:end";

export const MANAGED_MARKER = "// Managed by arive";

export function stripBom(s: string): string {
  return s.startsWith("\uFEFF") ? s.slice(1) : s;
}

function stripJsonc(raw: string): string {
  const clean = stripBom(raw)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  return clean.replace(/,\s*([}\]])/g, "$1");
}

export function parseJsonOrEmpty(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  const raw = stripJsonc(fs.readFileSync(filePath, "utf8")).trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected top-level JSON object in ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

export function ensureBackup(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const bak = `${filePath}.arive.bak`;
  if (fs.existsSync(bak)) return false;
  fs.copyFileSync(filePath, bak);
  return true;
}

export interface AtomicTextOps {
  mkdirSync: typeof fs.mkdirSync;
  writeFileSync: typeof fs.writeFileSync;
  renameSync: typeof fs.renameSync;
  rmSync: typeof fs.rmSync;
}

export function atomicWriteText(
  filePath: string,
  content: string,
  ops: AtomicTextOps = fs,
): void {
  ops.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.arive-tmp-${process.pid}-${Date.now()}`;
  try {
    ops.writeFileSync(tmp, content, "utf8");
    try {
      ops.renameSync(tmp, filePath);
    } catch (renameErr) {
      // Windows refuses to rename over an existing file; remove and retry.
      try {
        ops.rmSync(filePath, { force: true });
        ops.renameSync(tmp, filePath);
      } catch {
        throw renameErr;
      }
    }
  } catch (err) {
    try {
      ops.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

export function ensureObjPath(
  root: Record<string, unknown>,
  segments: string[],
): Record<string, unknown> {
  let cur = root;
  for (const seg of segments) {
    const next = cur[seg];
    if (next === undefined) {
      const fresh: Record<string, unknown> = {};
      cur[seg] = fresh;
      cur = fresh;
    } else if (next && typeof next === "object" && !Array.isArray(next)) {
      cur = next as Record<string, unknown>;
    } else {
      throw new Error(`Expected JSON object at ${segments.join(".")}`);
    }
  }
  return cur;
}

export function getObjPath(
  root: Record<string, unknown>,
  segments: string[],
): Record<string, unknown> | undefined {
  let cur: unknown = root;
  for (const seg of segments) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur && typeof cur === "object" && !Array.isArray(cur)
    ? (cur as Record<string, unknown>)
    : undefined;
}

export function parseJsonOrEmptySafe(
  filePath: string,
): Record<string, unknown> {
  try {
    return parseJsonOrEmpty(filePath);
  } catch {
    return {};
  }
}

function stripMarkedBlock(
  content: string,
  start: string,
  end: string,
): { text: string; removed: boolean } {
  const lines = stripBom(content).split(/\r?\n/);
  const out: string[] = [];
  let inside = false;
  let removed = false;
  for (const line of lines) {
    if (!inside && line.trim() === start) {
      inside = true;
      removed = true;
      continue;
    }
    if (inside) {
      if (line.trim() === end) inside = false;
      continue;
    }
    out.push(line);
  }
  while (out.length > 0 && !out[out.length - 1]!.trim()) out.pop();
  return { text: out.length ? `${out.join("\n")}\n` : "", removed };
}

export function upsertMarkedBlock(
  filePath: string,
  start: string,
  end: string,
  body: string,
): boolean {
  const existing = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, "utf8")
    : "";
  const backedUp = ensureBackup(filePath);
  const { text: base } = stripMarkedBlock(existing, start, end);
  const next = `${base ? `${base}\n` : ""}${start}\n${body.trimEnd()}\n${end}\n`;
  atomicWriteText(filePath, next);
  return backedUp;
}

export function removeMarkedBlock(
  filePath: string,
  start: string,
  end: string,
): boolean {
  if (!fs.existsSync(filePath)) return false;
  const existing = fs.readFileSync(filePath, "utf8");
  const { text, removed } = stripMarkedBlock(existing, start, end);
  if (!removed) return false;
  if (!text.trim()) {
    fs.rmSync(filePath, { force: true });
    return true;
  }
  ensureBackup(filePath);
  atomicWriteText(filePath, text);
  return true;
}
