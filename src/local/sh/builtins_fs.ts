import * as fs from "node:fs";
import * as path from "node:path";
import { workspaceCache } from "./cache.js";
import {
  readInputLines,
  resolvePathScoped,
  runAwk,
  runCut,
  runDiff,
  runJq,
  runOutline,
  runSed,
  runSlice,
  runTr,
  type BuiltinCtx,
  type BuiltinResult,
} from "./builtins.js";
import { foldCompact } from "./output.js";

export function formatLsSize(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(1)}T`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)}G`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)}M`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return String(bytes);
}

function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

export function decodeEscapes(s: string): string {
  return s.replace(/\\([ntr\\])/g, (_m, c: string) => {
    if (c === "n") return "\n";
    if (c === "t") return "\t";
    if (c === "r") return "\r";
    return "\\";
  });
}

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".next",
  "__pycache__",
]);

function walkFiles(
  rootDir: string,
  opts: {
    hidden?: boolean;
    noIgnore?: boolean;
    ext?: string;
    maxDepth?: number;
    typeFilter?: "f" | "d";
  },
): string[] {
  const results: string[] = [];
  const visit = (dir: string, depth: number): void => {
    if (opts.maxDepth !== undefined && depth > opts.maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!opts.hidden && e.name.startsWith(".")) continue;
      if (!opts.noIgnore && SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (opts.typeFilter === "d" && !opts.ext) results.push(full);
        visit(full, depth + 1);
      } else if (e.isFile()) {
        if (opts.typeFilter === "d") continue;
        if (opts.ext) {
          const want = opts.ext.startsWith(".")
            ? opts.ext.toLowerCase()
            : `.${opts.ext.toLowerCase()}`;
          if (!e.name.toLowerCase().endsWith(want)) continue;
        }
        results.push(full);
      }
    }
  };
  visit(rootDir, 0);
  results.sort();
  return results;
}

export function runSearchBuiltin(
  isRg: boolean,
  args: string[],
  ctx: BuiltinCtx,
  readFile: (abs: string) => Buffer = (abs) =>
    workspaceCache.readFileVerified(abs),
): BuiltinResult {
  let fixed = false;
  let ignoreCase = false;
  let smartCase = isRg;
  let showLineNums = isRg;
  let filesOnly = false;
  let countsOnly = false;
  let extFilter: string | undefined;
  const patterns: string[] = [];
  const paths: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-F" || a === "--fixed-strings") fixed = true;
    else if (a === "-i" || a === "--ignore-case") {
      ignoreCase = true;
      smartCase = false;
    } else if (a === "-S" || a === "--smart-case") smartCase = true;
    else if (a === "-n" || a === "--line-number") showLineNums = true;
    else if (a === "-N" || a === "--no-line-number") showLineNums = false;
    else if (a === "-l" || a === "--files-with-matches") filesOnly = true;
    else if (a === "-c" || a === "--count" || a === "--counts")
      countsOnly = true;
    else if (
      a === "-I" ||
      a === "--no-filename" ||
      a === "--no-heading" ||
      a === "-r" ||
      a === "-R"
    ) {
      // accepted compatibility flags
    } else if (a === "-e" || a === "--regexp") {
      const p = args[++i];
      if (p !== undefined) patterns.push(p);
    } else if (a === "-t" || a === "--type") {
      extFilter = args[++i];
    } else if (a.startsWith("-")) {
      // handle combined short flags like -rn, -Fn
      for (const ch of a.slice(1)) {
        if (ch === "F") fixed = true;
        else if (ch === "i") {
          ignoreCase = true;
          smartCase = false;
        } else if (ch === "n") showLineNums = true;
        else if (ch === "N") showLineNums = false;
        else if (ch === "l") filesOnly = true;
        else if (ch === "c") countsOnly = true;
      }
    } else if (patterns.length === 0) {
      patterns.push(a);
    } else {
      paths.push(a);
    }
  }

  if (patterns.length === 0) {
    return {
      stdout: "",
      stderr: `${isRg ? "rg" : "grep"}: missing pattern`,
      exitCode: 2,
    };
  }

  const caseInsensitive =
    ignoreCase || (smartCase && patterns.every((p) => p === p.toLowerCase()));
  const flags = caseInsensitive ? "i" : "";
  let matchers: RegExp[];
  try {
    matchers = patterns.map((p) => {
      const src = fixed ? p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : p;
      return new RegExp(src, flags);
    });
  } catch (err) {
    return {
      stdout: "",
      stderr: `${isRg ? "rg" : "grep"}: ${(err as Error).message}`,
      exitCode: 2,
    };
  }

  const out: string[] = [];
  if (paths.length === 0 && ctx.stdin !== "") {
    const lines = ctx.stdin.replace(/\r?\n$/, "").split(/\r?\n/);
    let hitCount = 0;
    lines.forEach((line, idx) => {
      if (matchers.some((re) => re.test(line))) {
        hitCount += 1;
        if (!countsOnly && !filesOnly) {
          out.push(showLineNums ? `${idx + 1}:${line}` : line);
        }
      }
    });
    if (countsOnly)
      return {
        stdout: `${hitCount}\n`,
        stderr: "",
        exitCode: hitCount > 0 ? 0 : 1,
      };
    return {
      stdout: out.length ? `${out.join("\n")}\n` : "",
      stderr: "",
      exitCode: hitCount > 0 ? 0 : 1,
    };
  }

  const targets = paths.length ? paths : ["."];
  const files: string[] = [];
  for (const t of targets) {
    let abs: string;
    try {
      abs = resolvePathScoped(ctx.cwd, t, ctx.root, "read");
    } catch (err) {
      return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
    }
    if (!fs.existsSync(abs)) {
      return {
        stdout: "",
        stderr: `${isRg ? "rg" : "grep"}: ${t}: No such file or directory`,
        exitCode: 2,
      };
    }
    if (fs.statSync(abs).isDirectory()) {
      files.push(...walkFiles(abs, { ext: extFilter, typeFilter: "f" }));
    } else {
      files.push(abs);
    }
  }

  let totalHits = 0;
  const perPatternCounts = patterns.map(() => 0);
  const singleFile =
    files.length === 1 && paths.length === 1 && fs.statSync(files[0]!).isFile();

  for (const f of files) {
    let text: string;
    try {
      const buf = readFile(f);
      if (buf.includes(0)) continue; // skip binaries
      text = buf.toString("utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    let fileHits = 0;
    const rel =
      path.relative(ctx.cwd, f).replace(/\\/g, "/") || path.basename(f);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx] ?? "";
      let matchedAny = false;
      matchers.forEach((re, pIdx) => {
        if (re.test(line)) {
          matchedAny = true;
          perPatternCounts[pIdx] = (perPatternCounts[pIdx] ?? 0) + 1;
        }
      });
      if (!matchedAny) continue;
      fileHits += 1;
      totalHits += 1;
      if (filesOnly) break;
      if (!countsOnly) {
        const prefix = singleFile ? "" : `${rel}:`;
        const lineStr = showLineNums ? `${idx + 1}:` : "";
        out.push(`${prefix}${lineStr}${line}`);
      }
    }
    if (filesOnly && fileHits > 0) out.push(rel);
    else if (countsOnly && fileHits > 0 && patterns.length === 1)
      out.push(`${rel}:${fileHits}`);
  }

  if (countsOnly && patterns.length > 1) {
    const summary = patterns
      .map((p, i) => `${p}: ${perPatternCounts[i]}`)
      .join("\n");
    return {
      stdout: `${summary}\n`,
      stderr: "",
      exitCode: totalHits > 0 ? 0 : 1,
    };
  }
  return {
    stdout: out.length ? `${out.join("\n")}\n` : "",
    stderr: "",
    exitCode: totalHits > 0 ? 0 : 1,
  };
}

export function runFd(args: string[], ctx: BuiltinCtx): BuiltinResult {
  let hidden = false;
  let noIgnore = false;
  let ext: string | undefined;
  let typeFilter: "f" | "d" | undefined;
  let pattern: string | undefined;
  let searchRoot = ".";

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-H" || a === "--hidden") hidden = true;
    else if (a === "--no-ignore") noIgnore = true;
    else if (a === "-e" || a === "--extension") ext = args[++i];
    else if (a === "-t" || a === "--type") {
      const t = args[++i];
      if (t === "f" || t === "d") typeFilter = t;
    } else if (!a.startsWith("-")) {
      if (
        fs.existsSync(resolveSafe(ctx.cwd, a)) &&
        pattern === undefined &&
        args.slice(i + 1).every((x) => x.startsWith("-"))
      ) {
        searchRoot = a;
      } else if (pattern === undefined) {
        pattern = a;
      } else {
        searchRoot = a;
      }
    }
  }

  function resolveSafe(cwd: string, p: string): string {
    try {
      return resolvePathScoped(cwd, p, ctx.root, "read");
    } catch {
      return "";
    }
  }

  let absRoot: string;
  try {
    absRoot = resolvePathScoped(ctx.cwd, searchRoot, ctx.root, "read");
  } catch (err) {
    return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
  }
  if (!fs.existsSync(absRoot)) {
    return { stdout: "", stderr: `fd: '${searchRoot}' not found`, exitCode: 1 };
  }

  const re = pattern ? new RegExp(pattern, "i") : undefined;
  const all = walkFiles(absRoot, { hidden, noIgnore, ext, typeFilter });
  const lines = all
    .map((f) => path.relative(ctx.cwd, f).replace(/\\/g, "/"))
    .filter((rel) => !re || re.test(rel));
  return {
    stdout: lines.length ? `${lines.join("\n")}\n` : "",
    stderr: "",
    exitCode: 0,
  };
}

export function runLs(args: string[], ctx: BuiltinCtx): BuiltinResult {
  let showHidden = false;
  let longFmt = false;
  let human = false;
  let reverse = false;
  let recursive = false;
  let sortTime = false;
  let sortSize = false;
  let dirsAsFiles = false;
  const targets: string[] = [];
  let flagsDone = false;
  for (const a of args) {
    if (!flagsDone && a === "--") {
      flagsDone = true;
      continue;
    }
    if (!flagsDone && a.startsWith("-") && a.length > 1) {
      if (a.startsWith("--")) {
        if (a === "--all" || a === "--almost-all") showHidden = true;
        else if (a === "--human-readable") human = true;
        else if (a === "--recursive") recursive = true;
        else if (a === "--reverse") reverse = true;
        continue;
      }
      for (const ch of a.slice(1)) {
        if (ch === "a" || ch === "A") showHidden = true;
        else if (ch === "l") longFmt = true;
        else if (ch === "h") human = true;
        else if (ch === "r") reverse = true;
        else if (ch === "R") recursive = true;
        else if (ch === "t") sortTime = true;
        else if (ch === "S") sortSize = true;
        else if (ch === "d") dirsAsFiles = true;
        else if (ch === "1" || ch === "F" || ch === "p") {
          // accepted formatting flags
        } else {
          return {
            stdout: "",
            stderr: `ls: invalid option -- '${ch}'`,
            exitCode: 2,
          };
        }
      }
      continue;
    }
    targets.push(a);
  }

  interface LsEntry {
    name: string;
    isDir: boolean;
    size: number;
    mtimeMs: number;
  }

  const renderDir = (
    abs: string,
    display: string,
    showHeader: boolean,
  ): string[] => {
    const entries: LsEntry[] = [];
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!showHidden && e.name.startsWith(".")) continue;
      const st = fs.lstatSync(path.join(abs, e.name));
      entries.push({
        name: e.name,
        isDir: st.isDirectory(),
        size: st.isDirectory() ? 0 : st.size,
        mtimeMs: st.mtimeMs,
      });
    }
    entries.sort((a, b) => {
      let diff = 0;
      if (sortTime) diff = b.mtimeMs - a.mtimeMs;
      else if (sortSize) diff = b.size - a.size;
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
    if (reverse) entries.reverse();
    const lines: string[] = [];
    if (showHeader) lines.push(`${display}:`);
    for (const e of entries) {
      const label = `${e.name}${e.isDir ? "/" : ""}`;
      if (longFmt) {
        const size = human ? formatLsSize(e.size) : String(e.size).padStart(8);
        lines.push(`${e.isDir ? "d" : "-"} ${size} ${label}`);
      } else {
        lines.push(label);
      }
    }
    if (recursive) {
      for (const e of entries) {
        if (!e.isDir) continue;
        const childAbs = path.join(abs, e.name);
        const childDisp = `${display.replace(/\/$/, "")}/${e.name}`;
        lines.push("", ...renderDir(childAbs, childDisp, true));
      }
    }
    return lines;
  };

  const dirs = targets.length ? targets : ["."];
  const outLines: string[] = [];
  for (const d of dirs) {
    let abs: string;
    try {
      abs = resolvePathScoped(ctx.cwd, d, ctx.root, "read");
    } catch (err) {
      return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
    }
    if (!fs.existsSync(abs))
      return {
        stdout: "",
        stderr: `ls: ${d}: No such file or directory`,
        exitCode: 2,
      };
    const st = fs.statSync(abs);
    if (!st.isDirectory() || dirsAsFiles) {
      if (!longFmt) {
        outLines.push(d);
      } else {
        const size = human
          ? formatLsSize(st.size)
          : String(st.size).padStart(8);
        outLines.push(`${st.isDirectory() ? "d" : "-"} ${size} ${d}`);
      }
      continue;
    }
    if (outLines.length > 0) outLines.push("");
    const display = d.replace(/\\/g, "/");
    outLines.push(...renderDir(abs, display, dirs.length > 1));
  }
  const joined = outLines.join("\n");
  return {
    stdout: joined ? `${joined}\n` : "",
    stderr: "",
    exitCode: 0,
  };
}

export function dispatchStandardBuiltin(
  cmd: string,
  args: string[],
  ctx: BuiltinCtx,
): BuiltinResult | null {
  const name = cmd.toLowerCase();
  switch (name) {
    case "echo": {
      let newline = true;
      let escapes = false;
      let idx = 0;
      while (idx < args.length && /^-[ne]+$/.test(args[idx]!)) {
        const flags = args[idx]!;
        if (flags.includes("n")) newline = false;
        if (flags.includes("e")) escapes = true;
        idx += 1;
      }
      let body = args.slice(idx).join(" ");
      if (escapes) body = decodeEscapes(body);
      return {
        stdout: newline ? `${body}\n` : body,
        stderr: "",
        exitCode: 0,
      };
    }
    case "printf": {
      if (args.length === 0)
        return { stdout: "", stderr: "printf: missing format", exitCode: 2 };
      const format = decodeEscapes(args[0]!);
      const values = args.slice(1);
      let out = "";
      let vIdx = 0;
      do {
        const start = vIdx;
        let i = 0;
        while (i < format.length) {
          const ch = format[i]!;
          if (ch !== "%") {
            out += ch;
            i += 1;
            continue;
          }
          const spec = format[i + 1];
          if (spec === "%") {
            out += "%";
            i += 2;
            continue;
          }
          if (spec === undefined) {
            out += "%";
            i += 1;
            continue;
          }
          const raw = values[vIdx++] ?? "";
          if (spec === "s") out += raw;
          else if (spec === "d" || spec === "i")
            out += String(Math.trunc(Number(raw)) || 0);
          else if (spec === "f") out += (Number(raw) || 0).toFixed(6);
          else out += `%${spec}`;
          i += 2;
        }
        if (vIdx === start) break;
      } while (vIdx < values.length);
      return { stdout: out, stderr: "", exitCode: 0 };
    }
    case "pwd":
      return { stdout: `${ctx.cwd}\n`, stderr: "", exitCode: 0 };
    case "true":
    case ":":
      return { stdout: "", stderr: "", exitCode: 0 };
    case "false":
      return { stdout: "", stderr: "", exitCode: 1 };
    case "cd": {
      const target = args[0] ?? ctx.root ?? ctx.cwd;
      try {
        const next = resolvePathScoped(ctx.cwd, target, ctx.root, "read");
        if (!fs.existsSync(next) || !fs.statSync(next).isDirectory()) {
          return {
            stdout: "",
            stderr: `cd: ${target}: No such directory`,
            exitCode: 1,
          };
        }
        return { stdout: "", stderr: "", exitCode: 0, cwdChange: next };
      } catch (err) {
        return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
      }
    }
    case "export": {
      const updates: Record<string, string | undefined> = {};
      for (const a of args) {
        const eq = a.indexOf("=");
        if (eq > 0) updates[a.slice(0, eq)] = a.slice(eq + 1);
      }
      return { stdout: "", stderr: "", exitCode: 0, envUpdates: updates };
    }
    case "unset": {
      const updates: Record<string, string | undefined> = {};
      for (const a of args) updates[a] = undefined;
      return { stdout: "", stderr: "", exitCode: 0, envUpdates: updates };
    }
    case "env": {
      const lines = Object.entries(ctx.env).map(([k, v]) => `${k}=${v}`);
      return { stdout: `${lines.join("\n")}\n`, stderr: "", exitCode: 0 };
    }
    case "basename": {
      const p = args[0] ?? "";
      const ext = args[1];
      return { stdout: `${path.basename(p, ext)}\n`, stderr: "", exitCode: 0 };
    }
    case "dirname":
      return {
        stdout: `${path.dirname(args[0] ?? ".")}\n`,
        stderr: "",
        exitCode: 0,
      };
    case "realpath": {
      try {
        const abs = resolvePathScoped(
          ctx.cwd,
          args[0] ?? ".",
          ctx.root,
          "read",
        );
        return { stdout: `${fs.realpathSync(abs)}\n`, stderr: "", exitCode: 0 };
      } catch (err) {
        return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
      }
    }
    case "cat": {
      let numberAll = false;
      let numberNonBlank = false;
      let squeeze = false;
      const files: string[] = [];
      for (const a of args) {
        if (a === "--") continue;
        if (a.startsWith("-") && a.length > 1 && a !== "-") {
          if (a.startsWith("--")) {
            if (a === "--number") numberAll = true;
            else if (a === "--number-nonblank") numberNonBlank = true;
            else if (a === "--squeeze-blank") squeeze = true;
            else
              return {
                stdout: "",
                stderr: `cat: invalid option -- '${a}'`,
                exitCode: 1,
              };
            continue;
          }
          for (const ch of a.slice(1)) {
            if (ch === "n") numberAll = true;
            else if (ch === "b") numberNonBlank = true;
            else if (ch === "s") squeeze = true;
            else
              return {
                stdout: "",
                stderr: `cat: invalid option -- '${ch}'`,
                exitCode: 1,
              };
          }
          continue;
        }
        files.push(a);
      }
      const pieces: string[] = [];
      if (files.length === 0) pieces.push(ctx.stdin);
      else {
        for (const f of files) {
          if (f === "-") {
            pieces.push(ctx.stdin);
            continue;
          }
          try {
            const abs = resolvePathScoped(ctx.cwd, f, ctx.root, "read");
            pieces.push(workspaceCache.readTextVerified(abs));
          } catch (err) {
            return {
              stdout: "",
              stderr: `cat: ${f}: ${(err as Error).message}`,
              exitCode: 1,
            };
          }
        }
      }
      const raw = pieces.join("");
      if (!numberAll && !numberNonBlank && !squeeze)
        return { stdout: raw, stderr: "", exitCode: 0 };
      let n = 0;
      let prevBlank = false;
      const transformed: string[] = [];
      for (const line of linesOf(raw)) {
        const blank = /^\r?\n$/.test(line);
        if (squeeze && blank && prevBlank) continue;
        prevBlank = blank;
        if (numberNonBlank) {
          if (blank) transformed.push(line);
          else {
            n += 1;
            transformed.push(`${String(n).padStart(6)}\t${line}`);
          }
        } else if (numberAll) {
          n += 1;
          transformed.push(`${String(n).padStart(6)}\t${line}`);
        } else transformed.push(line);
      }
      return { stdout: transformed.join(""), stderr: "", exitCode: 0 };
    }
    case "head":
    case "tail": {
      const isHead = name === "head";
      let count = 10;
      let sign: "" | "+" | "-" = "";
      let byteMode = false;
      let quiet = false;
      let verbose = false;
      const files: string[] = [];
      const setLineSpec = (raw: string | undefined): BuiltinResult | null => {
        const m = /^([+-]?)(\d+)$/.exec(raw ?? "");
        if (!m) {
          return {
            stdout: "",
            stderr: `${name}: invalid number of lines: '${raw ?? ""}'`,
            exitCode: 1,
          };
        }
        sign = (m[1] ?? "") as "" | "+" | "-";
        count = Number(m[2]);
        return null;
      };
      const setByteSpec = (raw: string | undefined): BuiltinResult | null => {
        const m = /^(\d+)$/.exec(raw ?? "");
        if (!m) {
          return {
            stdout: "",
            stderr: `${name}: invalid number of bytes: '${raw ?? ""}'`,
            exitCode: 1,
          };
        }
        count = Number(m[1]);
        return null;
      };
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === "--") {
          files.push(...args.slice(i + 1));
          break;
        }
        if (a === "-q" || a === "--quiet" || a === "--silent") quiet = true;
        else if (a === "-v" || a === "--verbose") verbose = true;
        else if (a === "-n" || a === "--lines") {
          const err = setLineSpec(args[++i]);
          if (err) return err;
        } else if (a.startsWith("-n") && a.length > 2) {
          const err = setLineSpec(a.slice(2));
          if (err) return err;
        } else if (a.startsWith("--lines=")) {
          const err = setLineSpec(a.slice(8));
          if (err) return err;
        } else if (/^-\d+$/.test(a)) {
          const err = setLineSpec(a.slice(1));
          if (err) return err;
        } else if (a === "-c" || a === "--bytes") {
          byteMode = true;
          const err = setByteSpec(args[++i]);
          if (err) return err;
        } else if (a.startsWith("-c") && a.length > 2) {
          byteMode = true;
          const err = setByteSpec(a.slice(2));
          if (err) return err;
        } else if (a.startsWith("--bytes=")) {
          byteMode = true;
          const err = setByteSpec(a.slice(8));
          if (err) return err;
        } else if (a.startsWith("-") && a !== "-") {
          return {
            stdout: "",
            stderr: `${name}: invalid option -- '${a.slice(1, 2)}'`,
            exitCode: 1,
          };
        } else files.push(a);
      }
      const items: Array<{ label: string; text: string }> = [];
      if (files.length === 0) items.push({ label: "-", text: ctx.stdin });
      else {
        for (const f of files) {
          if (f === "-") {
            items.push({ label: "-", text: ctx.stdin });
            continue;
          }
          try {
            const abs = resolvePathScoped(ctx.cwd, f, ctx.root, "read");
            items.push({
              label: f,
              text: workspaceCache.readTextVerified(abs),
            });
          } catch (err) {
            return {
              stdout: "",
              stderr: `${name}: ${f}: ${(err as Error).message}`,
              exitCode: 1,
            };
          }
        }
      }
      const showHeaders = !quiet && (verbose || items.length > 1);
      const out: string[] = [];
      items.forEach((item, idx) => {
        if (showHeaders) {
          if (idx > 0) out.push("\n");
          out.push(`==> ${item.label} <==\n`);
        }
        if (byteMode) {
          const buf = Buffer.from(item.text, "utf8");
          const part = isHead
            ? buf.subarray(0, count)
            : buf.subarray(Math.max(0, buf.length - count));
          out.push(part.toString("utf8"));
          return;
        }
        const lines = linesOf(item.text);
        let picked: string[];
        if (isHead) {
          picked =
            sign === "-"
              ? lines.slice(0, Math.max(0, lines.length - count))
              : lines.slice(0, count);
        } else {
          picked =
            sign === "+"
              ? lines.slice(Math.max(0, count - 1))
              : count === 0
                ? []
                : lines.slice(-count);
        }
        out.push(picked.join(""));
      });
      return { stdout: out.join(""), stderr: "", exitCode: 0 };
    }
    case "wc": {
      let onlyL = false;
      let onlyW = false;
      let onlyC = false;
      const files: string[] = [];
      for (const a of args) {
        if (a.startsWith("-") && a !== "-") {
          if (a.includes("l")) onlyL = true;
          if (a.includes("w")) onlyW = true;
          if (a.includes("c")) onlyC = true;
        } else files.push(a);
      }
      const anyFlag = onlyL || onlyW || onlyC;
      const targets = files.length ? files : ["-"];
      const rows: string[] = [];
      let totalL = 0;
      let totalW = 0;
      let totalC = 0;
      for (const f of targets) {
        let text: string;
        if (f === "-") text = ctx.stdin;
        else {
          try {
            const abs = resolvePathScoped(ctx.cwd, f, ctx.root, "read");
            text = workspaceCache.readTextVerified(abs);
          } catch (err) {
            return {
              stdout: "",
              stderr: `wc: ${f}: ${(err as Error).message}`,
              exitCode: 1,
            };
          }
        }
        const l = (text.match(/\n/g) ?? []).length;
        const w = text.split(/\s+/).filter((x) => x.length > 0).length;
        const c = Buffer.byteLength(text, "utf8");
        totalL += l;
        totalW += w;
        totalC += c;
        const nums = [
          ...(!anyFlag || onlyL ? [String(l)] : []),
          ...(!anyFlag || onlyW ? [String(w)] : []),
          ...(!anyFlag || onlyC ? [String(c)] : []),
        ];
        rows.push(f === "-" ? nums.join(" ") : `${nums.join(" ")} ${f}`);
      }
      if (targets.length > 1) {
        const nums = [
          ...(!anyFlag || onlyL ? [String(totalL)] : []),
          ...(!anyFlag || onlyW ? [String(totalW)] : []),
          ...(!anyFlag || onlyC ? [String(totalC)] : []),
        ];
        rows.push(`${nums.join(" ")} total`);
      }
      return { stdout: `${rows.join("\n")}\n`, stderr: "", exitCode: 0 };
    }
    case "sort": {
      let reverse = false;
      let numeric = false;
      let unique = false;
      const files: string[] = [];
      for (const a of args) {
        if (a.startsWith("-") && a !== "-") {
          if (a.includes("r")) reverse = true;
          if (a.includes("n")) numeric = true;
          if (a.includes("u")) unique = true;
        } else files.push(a);
      }
      const input = readInputLines(files, ctx, "sort");
      if (!input.ok) return input.res;
      let sorted = [...input.lines].sort((a, b) => {
        if (numeric) {
          const na = parseFloat(a) || 0;
          const nb = parseFloat(b) || 0;
          return na - nb;
        }
        return a < b ? -1 : a > b ? 1 : 0;
      });
      if (reverse) sorted.reverse();
      if (unique) sorted = [...new Set(sorted)];
      return {
        stdout: sorted.length ? `${sorted.join("\n")}\n` : "",
        stderr: "",
        exitCode: 0,
      };
    }
    case "uniq": {
      let count = false;
      const files: string[] = [];
      for (const a of args) {
        if (a === "-c") count = true;
        else if (!a.startsWith("-")) files.push(a);
      }
      const input = readInputLines(files, ctx, "uniq");
      if (!input.ok) return input.res;
      const out: string[] = [];
      let prev: string | undefined;
      let n = 0;
      const flush = () => {
        if (prev === undefined) return;
        out.push(count ? `${String(n).padStart(4)} ${prev}` : prev);
      };
      for (const line of input.lines) {
        if (line === prev) n += 1;
        else {
          flush();
          prev = line;
          n = 1;
        }
      }
      flush();
      return {
        stdout: out.length ? `${out.join("\n")}\n` : "",
        stderr: "",
        exitCode: 0,
      };
    }
    case "nl": {
      const files = args.filter((a) => !a.startsWith("-") || a === "-");
      const input = readInputLines(files, ctx, "nl");
      if (!input.ok) return input.res;
      return {
        stdout:
          input.lines
            .map((l, i) => `${String(i + 1).padStart(6)}\t${l}`)
            .join("\n") + (input.lines.length ? "\n" : ""),
        stderr: "",
        exitCode: 0,
      };
    }
    case "stat": {
      const files = args.filter((a) => !a.startsWith("-"));
      const out: string[] = [];
      for (const f of files) {
        try {
          const abs = resolvePathScoped(ctx.cwd, f, ctx.root, "read");
          const st = fs.statSync(abs);
          out.push(
            `${f}: size=${st.size} type=${st.isDirectory() ? "dir" : "file"} mtime=${st.mtime.toISOString()}`,
          );
        } catch (err) {
          return {
            stdout: "",
            stderr: `stat: ${f}: ${(err as Error).message}`,
            exitCode: 1,
          };
        }
      }
      return {
        stdout: out.length ? `${out.join("\n")}\n` : "",
        stderr: "",
        exitCode: 0,
      };
    }
    case "du": {
      const targets = args.filter((a) => !a.startsWith("-"));
      const list = targets.length ? targets : ["."];
      const out: string[] = [];
      for (const t of list) {
        try {
          const abs = resolvePathScoped(ctx.cwd, t, ctx.root, "read");
          const files = fs.statSync(abs).isDirectory()
            ? walkFiles(abs, { hidden: true, noIgnore: true })
            : [abs];
          const bytes = files.reduce(
            (acc, file) => acc + fs.statSync(file).size,
            0,
          );
          out.push(`${Math.ceil(bytes / 1024)}K\t${t}`);
        } catch (err) {
          return {
            stdout: "",
            stderr: `du: ${t}: ${(err as Error).message}`,
            exitCode: 1,
          };
        }
      }
      return { stdout: `${out.join("\n")}\n`, stderr: "", exitCode: 0 };
    }
    case "mkdir": {
      const dirs = args.filter((a) => !a.startsWith("-"));
      for (const d of dirs) {
        try {
          const abs = resolvePathScoped(ctx.cwd, d, ctx.root, "write");
          fs.mkdirSync(abs, { recursive: true });
          ctx.onWriteFile?.(abs);
        } catch (err) {
          return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
        }
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    case "touch": {
      const files = args.filter((a) => !a.startsWith("-"));
      for (const f of files) {
        try {
          const abs = resolvePathScoped(ctx.cwd, f, ctx.root, "write");
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          if (!fs.existsSync(abs)) fs.writeFileSync(abs, "");
          else fs.utimesSync(abs, new Date(), new Date());
          ctx.onWriteFile?.(abs);
        } catch (err) {
          return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
        }
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    case "rm": {
      const recursive = args.some(
        (a) => a.startsWith("-") && (a.includes("r") || a.includes("R")),
      );
      const force = args.some((a) => a.startsWith("-") && a.includes("f"));
      const targets = args.filter((a) => !a.startsWith("-"));
      for (const t of targets) {
        try {
          const abs = resolvePathScoped(ctx.cwd, t, ctx.root, "unlink");
          fs.rmSync(abs, { recursive, force });
          ctx.onWriteFile?.(abs);
        } catch (err) {
          if (!force)
            return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
        }
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    case "cp":
    case "mv": {
      const paths = args.filter((a) => !a.startsWith("-"));
      if (paths.length !== 2)
        return {
          stdout: "",
          stderr: `${name}: expected source and destination`,
          exitCode: 1,
        };
      try {
        const src = resolvePathScoped(
          ctx.cwd,
          paths[0]!,
          ctx.root,
          name === "mv" ? "unlink" : "read",
        );
        const dst = resolvePathScoped(ctx.cwd, paths[1]!, ctx.root, "write");
        if (name === "cp") fs.cpSync(src, dst, { recursive: true });
        else fs.renameSync(src, dst);
        ctx.onWriteFile?.(src);
        ctx.onWriteFile?.(dst);
        return { stdout: "", stderr: "", exitCode: 0 };
      } catch (err) {
        return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
      }
    }
    case "tee": {
      const append = args.includes("-a");
      const files = args.filter((a) => !a.startsWith("-"));
      for (const f of files) {
        try {
          const abs = resolvePathScoped(ctx.cwd, f, ctx.root, "write");
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          if (append) fs.appendFileSync(abs, ctx.stdin, "utf8");
          else fs.writeFileSync(abs, ctx.stdin, "utf8");
          ctx.onWriteFile?.(abs);
        } catch (err) {
          return { stdout: "", stderr: (err as Error).message, exitCode: 1 };
        }
      }
      return { stdout: ctx.stdin, stderr: "", exitCode: 0 };
    }
    case "compact": {
      const files = args.filter((a) => !a.startsWith("-"));
      const input = readInputLines(files, ctx, "compact");
      if (!input.ok) return input.res;
      const joined = input.lines.join("\n");
      const folded = foldCompact(joined);
      return { stdout: folded ? `${folded}\n` : "", stderr: "", exitCode: 0 };
    }
    case "rg":
      return runSearchBuiltin(true, args, ctx);
    case "grep":
      return runSearchBuiltin(false, args, ctx);
    case "fd":
    case "find":
      return runFd(args, ctx);
    case "ls":
      return runLs(args, ctx);
    case "cut":
      return runCut(args, ctx);
    case "tr":
      return runTr(args, ctx);
    case "awk":
      return runAwk(args, ctx);
    case "jq":
      return runJq(args, ctx);
    case "sed":
      return runSed(args, ctx);
    case "diff":
      return runDiff(args, ctx);
    case "outline":
      return runOutline(args, ctx);
    case "slice":
      return runSlice(args, ctx);
    default:
      return null;
  }
}
