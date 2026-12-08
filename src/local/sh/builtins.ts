import * as fs from "node:fs";
import * as path from "node:path";
import { workspaceCache } from "./cache.js";

export type PathAccess = "read" | "write" | "unlink";

export function normalizeWindowsPath(raw: string): string {
  const trimmed = raw.trim();
  if (/^\/[a-zA-Z](?:$|\/|\\)/.test(trimmed)) {
    const drive = trimmed[1]!.toUpperCase();
    const rest = trimmed
      .slice(2)
      .replace(/^[/\\]+/, "")
      .replace(/\//g, "\\");
    return `${drive}:\\${rest}`;
  }
  if (/^[a-zA-Z]:/.test(trimmed)) {
    const drive = trimmed[0]!.toUpperCase();
    const rest = trimmed.slice(2).replace(/\//g, "\\");
    return rest ? `${drive}:${rest}` : `${drive}:\\`;
  }
  return trimmed;
}

export function resolveRootDir(raw: string): string {
  if (!raw.trim()) throw new Error("root path cannot be empty");
  const abs = path.resolve(normalizeWindowsPath(raw));
  const clean = fs.realpathSync(abs);
  if (!fs.statSync(clean).isDirectory()) {
    throw new Error(`root path is not a directory: ${clean}`);
  }
  return clean;
}

export function checkPathWithinRoot(
  root: string,
  candidate: string,
  access: PathAccess,
): string {
  const cleanRoot = fs.realpathSync(path.resolve(root));
  const abs = path.resolve(normalizeWindowsPath(candidate));
  // Walk existing ancestors to resolve junctions/symlinks before comparing.
  let probe = abs;
  const tail: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    tail.unshift(path.basename(probe));
    probe = parent;
  }
  let resolvedBase = probe;
  if (fs.existsSync(probe)) {
    if (
      access === "unlink" &&
      tail.length === 0 &&
      fs.lstatSync(probe).isSymbolicLink()
    ) {
      const parentReal = fs.realpathSync(path.dirname(probe));
      resolvedBase = path.join(parentReal, path.basename(probe));
    } else {
      resolvedBase = fs.realpathSync(probe);
    }
  }
  const finalPath = path.join(resolvedBase, ...tail);
  const rel = path.relative(cleanRoot, finalPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`[blocked by --root: path escapes allowed root]`);
  }
  return finalPath;
}

export function resolvePathScoped(
  cwd: string,
  raw: string,
  root: string | undefined,
  access: PathAccess,
): string {
  const norm = normalizeWindowsPath(raw);
  const candidate = path.isAbsolute(norm) ? norm : path.resolve(cwd, norm);
  if (root) return checkPathWithinRoot(root, candidate, access);
  return candidate;
}

export interface BuiltinCtx {
  cwd: string;
  root?: string;
  env: Record<string, string>;
  stdin: string;
  onWriteFile?: (absPath: string) => void;
}

export interface BuiltinResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  cwdChange?: string;
  envUpdates?: Record<string, string | undefined>;
  webTag?: string;
}

export function readInputLines(
  files: string[],
  ctx: BuiltinCtx,
  cmdName: string,
): { ok: true; lines: string[] } | { ok: false; res: BuiltinResult } {
  if (files.length === 0 || (files.length === 1 && files[0] === "-")) {
    const lines =
      ctx.stdin === "" ? [] : ctx.stdin.replace(/\r?\n$/, "").split(/\r?\n/);
    return { ok: true, lines };
  }
  const all: string[] = [];
  for (const f of files) {
    if (f === "-") {
      if (ctx.stdin !== "")
        all.push(...ctx.stdin.replace(/\r?\n$/, "").split(/\r?\n/));
      continue;
    }
    let abs: string;
    try {
      abs = resolvePathScoped(ctx.cwd, f, ctx.root, "read");
    } catch (err) {
      return {
        ok: false,
        res: { stdout: "", stderr: (err as Error).message, exitCode: 1 },
      };
    }
    try {
      const text = workspaceCache.readTextVerified(abs);
      if (text !== "") all.push(...text.replace(/\r?\n$/, "").split(/\r?\n/));
    } catch (err) {
      return {
        ok: false,
        res: {
          stdout: "",
          stderr: `${cmdName}: ${f}: ${(err as Error).message}`,
          exitCode: 1,
        },
      };
    }
  }
  return { ok: true, lines: all };
}

export function runCut(args: string[], ctx: BuiltinCtx): BuiltinResult {
  let delim = "\t";
  let fieldsSpec: string | undefined;
  let charsSpec: string | undefined;
  let onlyDelimited = false;
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-s" || a === "--only-delimited") onlyDelimited = true;
    else if (a === "-d" || a === "--delimiter") delim = args[++i] ?? "\t";
    else if (a.startsWith("-d") && a.length > 2) delim = a.slice(2);
    else if (a === "-f" || a === "--fields") fieldsSpec = args[++i];
    else if (a.startsWith("-f") && a.length > 2) fieldsSpec = a.slice(2);
    else if (a === "-c" || a === "--characters" || a === "-b")
      charsSpec = args[++i];
    else if (a.startsWith("-c") && a.length > 2) charsSpec = a.slice(2);
    else if (a.startsWith("-") && a !== "-")
      return {
        stdout: "",
        stderr: `cut: unsupported flag '${a}'`,
        exitCode: 1,
      };
    else files.push(a);
  }
  const spec = fieldsSpec ?? charsSpec;
  if (!spec)
    return {
      stdout: "",
      stderr: "cut: specify -f <fields> or -c <chars>",
      exitCode: 1,
    };
  const ranges = spec.split(",").map((part) => {
    const [a, b] = part.split("-");
    if (b === undefined) {
      const idx = Math.max(1, Number(a));
      return [idx, idx] as [number, number];
    }
    return [
      a ? Math.max(1, Number(a)) : 1,
      b ? Math.max(1, Number(b)) : Number.MAX_SAFE_INTEGER,
    ] as [number, number];
  });
  const contains = (pos: number) =>
    ranges.some(([s, e]) => pos >= s && pos <= e);
  const input = readInputLines(files, ctx, "cut");
  if (!input.ok) return input.res;

  const out: string[] = [];
  for (const line of input.lines) {
    if (fieldsSpec !== undefined) {
      if (!line.includes(delim)) {
        if (!onlyDelimited) out.push(line);
        continue;
      }
      const cols = line.split(delim);
      out.push(cols.filter((_c, idx) => contains(idx + 1)).join(delim));
    } else {
      const chars = [...line];
      out.push(chars.filter((_c, idx) => contains(idx + 1)).join(""));
    }
  }
  return {
    stdout: out.length ? `${out.join("\n")}\n` : "",
    stderr: "",
    exitCode: 0,
  };
}

export function runTr(args: string[], ctx: BuiltinCtx): BuiltinResult {
  let del = false;
  let squeeze = false;
  const sets: string[] = [];
  for (const a of args) {
    if (a === "-d") del = true;
    else if (a === "-s") squeeze = true;
    else if (a === "-ds" || a === "-sd") {
      del = true;
      squeeze = true;
    } else sets.push(a);
  }
  const expand = (s: string): string[] => {
    const mapped = s
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\r/g, "\r")
      .replace(/\[:space:\]/g, " \t\n\r")
      .replace(/\[:digit:\]/g, "0-9")
      .replace(/\[:lower:\]/g, "a-z")
      .replace(/\[:upper:\]/g, "A-Z")
      .replace(/\[:alpha:\]/g, "a-zA-Z")
      .replace(/\[:alnum:\]/g, "a-zA-Z0-9");
    const out: string[] = [];
    for (let i = 0; i < mapped.length; i++) {
      if (i + 2 < mapped.length && mapped[i + 1] === "-") {
        const start = mapped.charCodeAt(i);
        const end = mapped.charCodeAt(i + 2);
        for (let c = start; c <= end; c++) out.push(String.fromCharCode(c));
        i += 2;
      } else {
        out.push(mapped[i]!);
      }
    }
    return out;
  };
  const set1 = expand(sets[0] ?? "");
  const set2 = expand(sets[1] ?? "");
  const map = new Map<string, string>();
  if (!del && set2.length > 0) {
    for (let i = 0; i < set1.length; i++) {
      map.set(set1[i]!, set2[Math.min(i, set2.length - 1)]!);
    }
  }
  const delSet = new Set(set1);
  const squeezeSet = new Set(del ? set2 : set2.length ? set2 : set1);
  let out = "";
  let prev = "";
  for (const ch of ctx.stdin) {
    if (del && delSet.has(ch)) continue;
    const next = map.get(ch) ?? ch;
    if (squeeze && squeezeSet.has(next) && next === prev) continue;
    out += next;
    prev = next;
  }
  return { stdout: out, stderr: "", exitCode: 0 };
}

export function runAwk(args: string[], ctx: BuiltinCtx): BuiltinResult {
  let fsSep: string | RegExp = /\s+/;
  let ofs = " ";
  const vars: Record<string, string | number> = {};
  let prog: string | undefined;
  const files: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-F") {
      const sep = args[++i] ?? " ";
      fsSep = sep === "\\t" ? "\t" : sep;
    } else if (a.startsWith("-F") && a.length > 2) {
      const sep = a.slice(2);
      fsSep = sep === "\\t" ? "\t" : sep;
    } else if (a === "-v") {
      const assign = args[++i] ?? "";
      const eq = assign.indexOf("=");
      if (eq > 0) vars[assign.slice(0, eq)] = assign.slice(eq + 1);
    } else if (prog === undefined && !a.startsWith("-")) {
      prog = a;
    } else if (a !== "--") {
      files.push(a);
    }
  }
  if (!prog) return { stdout: "", stderr: "awk: missing program", exitCode: 2 };
  const input = readInputLines(files, ctx, "awk");
  if (!input.ok) return input.res;

  // Parse common AWK patterns: BEGIN {...}, /re/ {...}, cond {...}, END {...}
  const beginMatch = /\bBEGIN\s*\{([^}]*)\}/.exec(prog);
  const endMatch = /\bEND\s*\{([^}]*)\}/.exec(prog);
  const mainPart = prog
    .replace(/\bBEGIN\s*\{[^}]*\}/g, "")
    .replace(/\bEND\s*\{[^}]*\}/g, "")
    .trim();

  let patRe: RegExp | undefined;
  let body = "";
  if (mainPart) {
    const slashMatch = /^\/((?:\\\/|[^/])*)\/\s*(?:\{([\s\S]*)\})?$/.exec(
      mainPart,
    );
    if (slashMatch) {
      patRe = new RegExp(slashMatch[1]!);
      body = slashMatch[2] ?? "print $0";
    } else {
      const blockMatch = /^\{([\s\S]*)\}$/.exec(mainPart);
      if (blockMatch) body = blockMatch[1]!;
      else body = mainPart;
    }
  }

  const out: string[] = [];
  const evalExpr = (
    expr: string,
    fields: string[],
    line: string,
    nr: number,
  ): string => {
    const t = expr.trim();
    if (t === "$0") return line;
    const fld = /^\$(\d+)$/.exec(t);
    if (fld) return fields[Number(fld[1])] ?? "";
    if (t === "NR") return String(nr);
    if (t === "NF") return String(Math.max(0, fields.length - 1));
    if (t === "FS") return String(fsSep);
    if (t === "OFS") return ofs;
    if (
      (t.startsWith('"') && t.endsWith('"')) ||
      (t.startsWith("'") && t.endsWith("'"))
    ) {
      return t.slice(1, -1).replace(/\\t/g, "\t").replace(/\\n/g, "\n");
    }
    if (t in vars) return String(vars[t]);
    const arith =
      /^([A-Za-z_]\w*|\$\d+)\s*([+\-*/])\s*([A-Za-z_]\w*|\$\d+|\d+(?:\.\d+)?)$/.exec(
        t,
      );
    if (arith) {
      const l = Number(evalExpr(arith[1]!, fields, line, nr)) || 0;
      const r = Number(evalExpr(arith[3]!, fields, line, nr)) || 0;
      switch (arith[2]) {
        case "+":
          return String(l + r);
        case "-":
          return String(l - r);
        case "*":
          return String(l * r);
        case "/":
          return r === 0 ? "0" : String(l / r);
      }
    }
    if (/^\d+(?:\.\d+)?$/.test(t)) return t;
    return String(vars[t] ?? "");
  };

  const execStmts = (
    code: string,
    fields: string[],
    line: string,
    nr: number,
  ): void => {
    for (const rawStmt of code.split(/;|\n/)) {
      const stmt = rawStmt.trim();
      if (!stmt) continue;
      const inc = /^([A-Za-z_]\w*)\+\+$/.exec(stmt);
      if (inc) {
        vars[inc[1]!] = (Number(vars[inc[1]!]) || 0) + 1;
        continue;
      }
      const plusEq = /^([A-Za-z_]\w*)\s*\+=\s*(.+)$/.exec(stmt);
      if (plusEq) {
        const val = Number(evalExpr(plusEq[2]!, fields, line, nr)) || 0;
        vars[plusEq[1]!] = (Number(vars[plusEq[1]!]) || 0) + val;
        continue;
      }
      const assign = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(stmt);
      if (assign) {
        const v = evalExpr(assign[2]!, fields, line, nr);
        if (assign[1] === "OFS") ofs = v;
        else if (assign[1] === "FS") fsSep = v;
        else vars[assign[1]!] = /^\d+(?:\.\d+)?$/.test(v) ? Number(v) : v;
        continue;
      }
      const printf = /^printf\s*\(?\s*"([^"]*)"\s*(?:,\s*(.+?))?\)?$/.exec(
        stmt,
      );
      if (printf) {
        const argsList = printf[2]
          ? printf[2].split(",").map((x) => evalExpr(x, fields, line, nr))
          : [];
        let idx = 0;
        const formatted = printf[1]!
          .replace(/\\n/g, "\n")
          .replace(/\\t/g, "\t")
          .replace(/%[sdif]/g, () => argsList[idx++] ?? "");
        out.push(formatted.replace(/\n$/, ""));
        continue;
      }
      const pr = /^print(?:\s+(.*))?$/.exec(stmt);
      if (pr) {
        const rest = (pr[1] ?? "$0").trim();
        if (!rest) {
          out.push(line);
        } else {
          // Split by top-level commas
          const parts = rest
            .split(",")
            .map((p) => evalExpr(p, fields, line, nr));
          out.push(parts.join(ofs));
        }
      }
    }
  };

  if (beginMatch) execStmts(beginMatch[1]!, [""], "", 0);
  if (body) {
    input.lines.forEach((line, idx) => {
      if (patRe && !patRe.test(line)) return;
      const parts =
        typeof fsSep === "string"
          ? line.split(fsSep)
          : line.trim().split(fsSep).filter(Boolean);
      const fields = [line, ...parts];
      execStmts(body, fields, line, idx + 1);
    });
  }
  if (endMatch) execStmts(endMatch[1]!, [""], "", input.lines.length);

  return {
    stdout: out.length ? `${out.join("\n")}\n` : "",
    stderr: "",
    exitCode: 0,
  };
}

export function runJq(args: string[], ctx: BuiltinCtx): BuiltinResult {
  let rawOut = false;
  let compact = false;
  let slurp = false;
  let expr: string | undefined;
  const files: string[] = [];
  for (const a of args) {
    if (a === "-r" || a === "--raw-output") rawOut = true;
    else if (a === "-c" || a === "--compact-output") compact = true;
    else if (a === "-s" || a === "--slurp") slurp = true;
    else if (a === "-rc" || a === "-cr") {
      rawOut = true;
      compact = true;
    } else if (expr === undefined && !a.startsWith("-")) expr = a;
    else if (!a.startsWith("-") || a === "-") files.push(a);
  }
  const filter = (expr ?? ".").trim();
  const texts: string[] = [];
  if (files.length === 0 || (files.length === 1 && files[0] === "-")) {
    texts.push(ctx.stdin);
  } else {
    for (const f of files) {
      try {
        const abs = resolvePathScoped(ctx.cwd, f, ctx.root, "read");
        texts.push(workspaceCache.readTextVerified(abs));
      } catch (err) {
        return {
          stdout: "",
          stderr: `jq: ${f}: ${(err as Error).message}`,
          exitCode: 2,
        };
      }
    }
  }

  let items: unknown[] = [];
  for (const t of texts) {
    const clean = t.replace(/^\uFEFF/, "").trim();
    if (!clean) continue;
    try {
      items.push(JSON.parse(clean));
    } catch {
      // Try NDJSON
      try {
        for (const line of clean.split(/\r?\n/)) {
          if (line.trim()) items.push(JSON.parse(line));
        }
      } catch (err) {
        return {
          stdout: "",
          stderr: `jq: parse error: ${(err as Error).message}`,
          exitCode: 4,
        };
      }
    }
  }
  if (slurp) items = [items];

  const evalPath = (val: unknown, p: string): unknown[] => {
    const trimmed = p.trim();
    if (trimmed === ".") return [val];
    if (trimmed === "keys") {
      if (Array.isArray(val)) return [val.map((_, i) => i)];
      if (val && typeof val === "object") return [Object.keys(val).sort()];
      return [null];
    }
    if (trimmed === "length") {
      if (typeof val === "string" || Array.isArray(val)) return [val.length];
      if (val && typeof val === "object") return [Object.keys(val).length];
      return [0];
    }
    if (trimmed === "type") {
      if (val === null) return ["null"];
      if (Array.isArray(val)) return ["array"];
      return [typeof val];
    }
    const tokens = trimmed.match(/\.[^.[\]]+|\[\d*\]|\["[^"]+"\]/g);
    if (!tokens) return [undefined];
    let cur: unknown[] = [val];
    for (const tok of tokens) {
      const next: unknown[] = [];
      for (const item of cur) {
        if (tok === "[]") {
          if (Array.isArray(item)) next.push(...item);
          else if (item && typeof item === "object")
            next.push(...Object.values(item));
        } else if (tok.startsWith("[")) {
          const inner = tok.slice(1, -1);
          if (inner.startsWith('"')) {
            const key = inner.slice(1, -1);
            next.push(
              item && typeof item === "object"
                ? ((item as Record<string, unknown>)[key] ?? null)
                : null,
            );
          } else {
            const idx = Number(inner);
            if (Array.isArray(item))
              next.push(item[idx < 0 ? item.length + idx : idx] ?? null);
          }
        } else {
          const key = tok.slice(1);
          next.push(
            item && typeof item === "object"
              ? ((item as Record<string, unknown>)[key] ?? null)
              : null,
          );
        }
      }
      cur = next;
    }
    return cur;
  };

  const stages = filter
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  let results = items;
  for (const stage of stages) {
    const next: unknown[] = [];
    for (const item of results) {
      next.push(...evalPath(item, stage));
    }
    results = next;
  }

  const lines = results.map((r) => {
    if (rawOut && typeof r === "string") return r;
    return compact ? JSON.stringify(r) : JSON.stringify(r, null, 2);
  });
  return {
    stdout: lines.length ? `${lines.join("\n")}\n` : "",
    stderr: "",
    exitCode: 0,
  };
}

export function runOutline(args: string[], ctx: BuiltinCtx): BuiltinResult {
  const files = args.filter((a) => !a.startsWith("-"));
  if (files.length === 0)
    return {
      stdout: "",
      stderr: "outline: pass at least one file path",
      exitCode: 2,
    };
  const out: string[] = [];
  for (const f of files) {
    let abs: string;
    try {
      abs = resolvePathScoped(ctx.cwd, f, ctx.root, "read");
    } catch (err) {
      return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
    }
    const text = workspaceCache.readTextVerified(abs);
    const lines = text.split(/\r?\n/);
    const hits: string[] = [];
    lines.forEach((line, idx) => {
      const t = line.trim();
      if (
        /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|enum|def|fn|pub\s+fn|struct|impl|trait|func|#{1,4}\s+)\b/.test(
          t,
        ) ||
        /^#{1,4}\s+\S/.test(t)
      ) {
        hits.push(`L${idx + 1}: ${line.trimEnd()}`);
      }
    });
    out.push(`=== ${f} (${lines.length} lines) ===`);
    out.push(
      ...(hits.length
        ? hits
        : ["(no structural headings/declarations detected)"]),
    );
  }
  return { stdout: `${out.join("\n")}\n`, stderr: "", exitCode: 0 };
}

export function runSlice(args: string[], ctx: BuiltinCtx): BuiltinResult {
  const target = args.find((a) => !a.startsWith("-"));
  if (!target)
    return {
      stdout: "",
      stderr: "slice: usage: slice <file>:<start>-<end>",
      exitCode: 2,
    };
  const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(target);
  const fileArg = m ? m[1]! : target;
  const start = m ? Math.max(1, Number(m[2])) : 1;
  const end = m && m[3] ? Math.max(start, Number(m[3])) : start + 79;
  let abs: string;
  try {
    abs = resolvePathScoped(ctx.cwd, fileArg, ctx.root, "read");
  } catch (err) {
    return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
  }
  const lines = workspaceCache.readTextVerified(abs).split(/\r?\n/);
  const clampedEnd = Math.min(lines.length, end);
  const sliced = lines
    .slice(start - 1, clampedEnd)
    .map((line, i) => `L${start + i}: ${line}`)
    .join("\n");
  return { stdout: sliced ? `${sliced}\n` : "", stderr: "", exitCode: 0 };
}

export function runDiff(args: string[], ctx: BuiltinCtx): BuiltinResult {
  const files = args.filter((a) => !a.startsWith("-"));
  if (files.length !== 2)
    return { stdout: "", stderr: "diff: expected two file paths", exitCode: 2 };
  let aPath: string;
  let bPath: string;
  try {
    aPath = resolvePathScoped(ctx.cwd, files[0]!, ctx.root, "read");
    bPath = resolvePathScoped(ctx.cwd, files[1]!, ctx.root, "read");
  } catch (err) {
    return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
  }
  const aLines = workspaceCache.readTextVerified(aPath).split(/\r?\n/);
  const bLines = workspaceCache.readTextVerified(bPath).split(/\r?\n/);
  if (aLines.join("\n") === bLines.join("\n"))
    return { stdout: "", stderr: "", exitCode: 0 };

  const out = [`--- ${files[0]}`, `+++ ${files[1]}`];
  const max = Math.max(aLines.length, bLines.length);
  for (let i = 0; i < max; i++) {
    const al = aLines[i];
    const bl = bLines[i];
    if (al === bl) continue;
    out.push(`@@ -${i + 1} +${i + 1} @@`);
    if (al !== undefined) out.push(`-${al}`);
    if (bl !== undefined) out.push(`+${bl}`);
  }
  return { stdout: `${out.join("\n")}\n`, stderr: "", exitCode: 1 };
}

export function runSed(args: string[], ctx: BuiltinCtx): BuiltinResult {
  let quiet = false;
  let expr: string | undefined;
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-n" || a === "--quiet") quiet = true;
    else if (a === "-e") expr = args[++i];
    else if (expr === undefined && !a.startsWith("-")) expr = a;
    else files.push(a);
  }
  if (!expr) return { stdout: "", stderr: "sed: missing script", exitCode: 2 };
  const input = readInputLines(files, ctx, "sed");
  if (!input.ok) return input.res;

  const rangePrint = /^(\d+),(\d+)p$/.exec(expr);
  if (rangePrint) {
    const s = Math.max(1, Number(rangePrint[1]));
    const e = Math.min(input.lines.length, Number(rangePrint[2]));
    const picked = input.lines.slice(s - 1, e);
    return {
      stdout: picked.length ? `${picked.join("\n")}\n` : "",
      stderr: "",
      exitCode: 0,
    };
  }

  const sub = /^s(.)((?:\\.|(?!\1).)*)\1((?:\\.|(?!\1).)*)\1([gi]*)$/.exec(
    expr,
  );
  if (!sub)
    return {
      stdout: "",
      stderr: `sed: unsupported expression '${expr}'`,
      exitCode: 2,
    };
  const flags = sub[4] ?? "";
  const re = new RegExp(sub[2]!, flags);
  const replacement = sub[3]!.replace(/\\n/g, "\n").replace(/\\t/g, "\t");
  const out: string[] = [];
  for (const line of input.lines) {
    const replaced = line.replace(re, replacement);
    if (!quiet || replaced !== line) out.push(replaced);
  }
  return {
    stdout: out.length ? `${out.join("\n")}\n` : "",
    stderr: "",
    exitCode: 0,
  };
}
