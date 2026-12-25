import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { workspaceCache } from "./cache.js";
import {
  normalizeWindowsPath,
  resolvePathScoped,
  resolveRootDir,
  type BuiltinCtx,
} from "./builtins.js";
import { dispatchStandardBuiltin } from "./builtins_fs.js";
import {
  capTextWithSpill,
  DEFAULT_BATCH_MAX_BYTES,
  foldCompact,
  formatRunOutput,
  type RunOutput,
} from "./output.js";
import { runExternalProcess } from "./runner.js";
import { shSessions } from "./session.js";
import { fetchUrl, type FetchOptions } from "./web.js";

interface Redirect {
  fd: 1 | 2 | "both";
  append: boolean;
  target: string;
}

interface Arg {
  value: string;
  glob: boolean;
}

interface SimpleCmd {
  argv: Arg[];
  redirects: Redirect[];
  envAssigns: Record<string, string>;
  stdinFile?: string;
}

interface Token {
  kind: "word" | "op";
  value: string;
  glob: boolean;
}

type Pipeline = SimpleCmd[];

interface SeqItem {
  op?: "&&" | "||" | ";";
  pipeline: Pipeline;
}

function expandTokenVars(raw: string, env: Record<string, string>): string {
  return raw.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (_m, a: string, b: string) => {
      const k = a || b;
      return env[k] ?? process.env[k] ?? "";
    },
  );
}

function tokenizeCommand(input: string, env: Record<string, string>): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  const pushWord = (w: string, glob: boolean) => {
    tokens.push({ kind: "word", value: w, glob });
  };

  while (i < len) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "#") {
      while (i < len && input[i] !== "\n") i += 1;
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === "&&" || two === "||" || two === ">>" || two === "&>") {
      tokens.push({ kind: "op", value: two, glob: false });
      i += 2;
      continue;
    }
    if (input.slice(i, i + 4) === "2>&1") {
      tokens.push({ kind: "op", value: "2>&1", glob: false });
      i += 4;
      continue;
    }
    if (input.slice(i, i + 2) === "2>" || input.slice(i, i + 3) === "2>>") {
      const op = input.slice(i, i + 3) === "2>>" ? "2>>" : "2>";
      tokens.push({ kind: "op", value: op, glob: false });
      i += op.length;
      continue;
    }
    if (ch === "|" || ch === ";" || ch === ">" || ch === "<") {
      tokens.push({ kind: "op", value: ch, glob: false });
      i += 1;
      continue;
    }

    let word = "";
    let hasGlob = false;
    let hadQuote = false;
    while (i < len) {
      const c = input[i]!;
      if (
        /\s/.test(c) ||
        c === "|" ||
        c === ";" ||
        c === ">" ||
        c === "<" ||
        input.slice(i, i + 2) === "&&"
      ) {
        break;
      }
      if (c === "'") {
        hadQuote = true;
        i += 1;
        while (i < len && input[i] !== "'") {
          word += input[i++];
        }
        i += 1; // closing '
      } else if (c === '"') {
        hadQuote = true;
        i += 1;
        let inner = "";
        while (i < len && input[i] !== '"') {
          if (
            input[i] === "\\" &&
            i + 1 < len &&
            (input[i + 1] === '"' ||
              input[i + 1] === "\\" ||
              input[i + 1] === "$")
          ) {
            inner += input[i + 1];
            i += 2;
          } else {
            inner += input[i++];
          }
        }
        i += 1; // closing "
        word += expandTokenVars(inner, env);
      } else if (
        c === "\\" &&
        i + 1 < len &&
        !/^[A-Za-z]:\\/.test(input.slice(Math.max(0, i - 2), i + 2))
      ) {
        hadQuote = true;
        // Preserve Windows path backslashes when token starts with drive letter; otherwise unescape.
        if (word.includes(":\\") || word.includes(":/")) {
          word += c;
          i += 1;
        } else {
          word += input[i + 1];
          i += 2;
        }
      } else {
        let rawChunk = "";
        while (
          i < len &&
          !/[\s|;><'"]/.test(input[i]!) &&
          input.slice(i, i + 2) !== "&&"
        ) {
          rawChunk += input[i++];
        }
        if (/[*?[]/.test(rawChunk)) hasGlob = true;
        word += expandTokenVars(rawChunk, env);
      }
    }
    if (
      !hadQuote &&
      (word === "~" || word.startsWith("~/") || word.startsWith("~\\"))
    ) {
      const home = os.homedir();
      word = `${home}${word.slice(1)}`;
    }
    pushWord(
      word === "/dev/null" ? "NUL" : normalizeWindowsPath(word),
      hasGlob,
    );
  }
  return tokens;
}

function parseSequence(input: string, env: Record<string, string>): SeqItem[] {
  const toks = tokenizeCommand(input, env);
  const seq: SeqItem[] = [];
  let idx = 0;
  let pendingOp: "&&" | "||" | ";" | undefined;

  while (idx < toks.length) {
    const pipeline: Pipeline = [];
    while (idx < toks.length) {
      const cmd: SimpleCmd = { argv: [], redirects: [], envAssigns: {} };
      while (idx < toks.length) {
        const tok = toks[idx]!;
        if (tok.kind === "op") {
          if (
            tok.value === "|" ||
            tok.value === "&&" ||
            tok.value === "||" ||
            tok.value === ";"
          ) {
            break;
          }
          if (tok.value === "2>&1") {
            cmd.redirects.push({ fd: 2, append: false, target: "&1" });
            idx += 1;
            continue;
          }
          if (tok.value === "<") {
            const target = toks[idx + 1]?.value;
            if (!target)
              throw new Error(
                "syntax error: missing redirect target after '<'",
              );
            cmd.stdinFile = target;
            idx += 2;
            continue;
          }
          if (
            tok.value === ">" ||
            tok.value === ">>" ||
            tok.value === "2>" ||
            tok.value === "2>>" ||
            tok.value === "&>"
          ) {
            const target = toks[idx + 1]?.value;
            if (!target)
              throw new Error(
                `syntax error: missing redirect target after '${tok.value}'`,
              );
            cmd.redirects.push({
              fd: tok.value.startsWith("2")
                ? 2
                : tok.value === "&>"
                  ? "both"
                  : 1,
              append: tok.value.endsWith(">>"),
              target,
            });
            idx += 2;
            continue;
          }
        }

        if (
          cmd.argv.length === 0 &&
          /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok.value)
        ) {
          const eq = tok.value.indexOf("=");
          cmd.envAssigns[tok.value.slice(0, eq)] = tok.value.slice(eq + 1);
        } else {
          cmd.argv.push({ value: tok.value, glob: tok.glob });
        }
        idx += 1;
      }

      if (cmd.argv.length > 0 || Object.keys(cmd.envAssigns).length > 0) {
        pipeline.push(cmd);
      }
      const sep = toks[idx];
      if (!sep || sep.value !== "|") break;
      idx += 1;
    }

    if (pipeline.length > 0) {
      seq.push({ op: pendingOp, pipeline });
    }
    const nextOp = toks[idx];
    if (!nextOp) break;
    if (
      nextOp.value === "&&" ||
      nextOp.value === "||" ||
      nextOp.value === ";"
    ) {
      pendingOp = nextOp.value;
    }
    idx += 1;
  }

  return seq;
}

function globSegmentToRegExp(segment: string): RegExp {
  let re = "^";
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i]!;
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "[") {
      const end = segment.indexOf("]", i + 1);
      if (end === -1) {
        re += "\\[";
      } else {
        let body = segment.slice(i + 1, end);
        if (body.startsWith("!")) body = `^${body.slice(1)}`;
        re += `[${body}]`;
        i = end;
      }
    } else if (".^$+(){}|\\".includes(c)) {
      re += `\\${c}`;
    } else re += c;
  }
  return new RegExp(`${re}$`);
}

export function expandGlob(
  pattern: string,
  cwd: string,
  root?: string,
): string[] {
  const normalized = pattern.replace(/\\/g, "/");
  const hasDrive = /^[A-Za-z]:\//.test(normalized);
  const isUnixAbs = normalized.startsWith("/");
  const prefix = hasDrive ? `${normalized.slice(0, 2)}/` : isUnixAbs ? "/" : "";
  const rest = hasDrive
    ? normalized.slice(2)
    : isUnixAbs
      ? normalized.slice(1)
      : normalized;
  const segments = rest.split("/").filter((s) => s.length > 0);
  const startAbs = hasDrive ? prefix : isUnixAbs ? "/" : cwd;
  const found: string[] = [];
  const walk = (absDir: string, disp: string, idx: number): void => {
    if (idx >= segments.length) {
      found.push(disp);
      return;
    }
    const seg = segments[idx]!;
    if (seg === "**") {
      walk(absDir, disp, idx + 1);
      for (const e of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.startsWith(".")) continue;
        walk(
          path.join(absDir, e.name),
          disp === "" ? e.name : `${disp}/${e.name}`,
          idx,
        );
      }
      return;
    }
    if (!/[*?[]/.test(seg)) {
      const nextAbs = path.join(absDir, seg);
      if (!fs.existsSync(nextAbs)) return;
      const nextDisp = disp === "" ? seg : `${disp}/${seg}`;
      if (idx === segments.length - 1) found.push(nextDisp);
      else if (fs.statSync(nextAbs).isDirectory())
        walk(nextAbs, nextDisp, idx + 1);
      return;
    }
    const re = globSegmentToRegExp(seg);
    for (const e of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (e.name.startsWith(".") && !seg.startsWith(".")) continue;
      if (!re.test(e.name)) continue;
      const nextDisp = disp === "" ? e.name : `${disp}/${e.name}`;
      if (idx === segments.length - 1) found.push(nextDisp);
      else if (e.isDirectory())
        walk(path.join(absDir, e.name), nextDisp, idx + 1);
    }
  };
  walk(startAbs, "", 0);
  let results = found.map((part) => `${prefix}${part}`);
  if (root) {
    results = results.filter((r) => {
      try {
        resolvePathScoped(cwd, r, root, "read");
        return true;
      } catch {
        return false;
      }
    });
  }
  return results.sort();
}

function expandStageArgs(
  cmd: SimpleCmd,
  cwd: string,
  root?: string,
): SimpleCmd {
  if (!cmd.argv.some((a) => a.glob)) return cmd;
  const argv: Arg[] = [];
  for (const a of cmd.argv) {
    if (!a.glob) {
      argv.push(a);
      continue;
    }
    let matches: string[] = [];
    try {
      matches = expandGlob(a.value, cwd, root);
    } catch {
      matches = [];
    }
    if (matches.length === 0) argv.push(a);
    else for (const m of matches) argv.push({ value: m, glob: false });
  }
  return { ...cmd, argv };
}

function parseFetchArgs(args: string[], ctx: BuiltinCtx): FetchOptions {
  let url = "";
  let raw = false;
  let fresh = false;
  let maxChars = 0;
  let lines: [number, number] | undefined;
  let find: string | undefined;
  let section: string | undefined;
  let query: string | undefined;
  let timeoutMs: number | undefined;
  let outFile: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--raw") raw = true;
    else if (a === "--fresh") fresh = true;
    else if (a === "--max-chars") maxChars = Number(args[++i] ?? 0);
    else if (a === "--lines" || a === "-n") {
      const val = args[++i] ?? "";
      const [s, e] = val.split("-").map(Number);
      lines =
        e !== undefined
          ? [Math.max(1, s || 1), Math.max(1, e)]
          : [1, Math.max(1, s || 1)];
    } else if (a === "--find") find = args[++i];
    else if (a === "--section") section = args[++i];
    else if (a === "--query" || a === "--q") query = args[++i];
    else if (a === "--timeout") timeoutMs = Number(args[++i] ?? 0) || undefined;
    else if (a === "-o" || a === "--output") {
      outFile = resolvePathScoped(ctx.cwd, args[++i] ?? "", ctx.root, "write");
    } else if (a.startsWith("--lines=")) {
      const [s, e] = a.slice(8).split("-").map(Number);
      lines =
        e !== undefined
          ? [Math.max(1, s || 1), Math.max(1, e)]
          : [1, Math.max(1, s || 1)];
    } else if (a.startsWith("--section=")) section = a.slice(10);
    else if (a.startsWith("--query=")) query = a.slice(8);
    else if (a.startsWith("--find=")) find = a.slice(7);
    else if (!a.startsWith("-")) url = a;
  }
  if (!url) throw new Error("fetch: missing URL");
  return {
    url,
    raw,
    fresh,
    maxChars,
    lines,
    find,
    section,
    query,
    timeoutMs,
    outFile,
  };
}

async function runSimple(
  cmd: SimpleCmd,
  ctx: BuiltinCtx,
  timeoutMs: number,
  fetch: typeof fetchUrl = fetchUrl,
  backgroundOnTimeout = false,
): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number;
  usedBuiltin: boolean;
  usedExternal: boolean;
  reapedHelpers: number;
  timedOut: boolean;
  backgroundedAs?: string;
  webTag?: string;
  cwdChange?: string;
  envUpdates?: Record<string, string | undefined>;
}> {
  const mergedEnv = { ...ctx.env, ...cmd.envAssigns };
  if (cmd.argv.length === 0) {
    return {
      stdout: "",
      stderr: "",
      exitCode: 0,
      usedBuiltin: true,
      usedExternal: false,
      reapedHelpers: 0,
      timedOut: false,
      envUpdates: cmd.envAssigns,
    };
  }

  const bin = cmd.argv[0]!.value;
  const rest = cmd.argv.slice(1).map((a) => a.value);
  const lower = bin.toLowerCase();

  if (lower === "fetch") {
    try {
      const opts = parseFetchArgs(rest, ctx);
      const res = await fetch(opts);
      if (opts.outFile && res.exitCode === 0)
        workspaceCache.invalidatePath(opts.outFile);
      return {
        stdout: res.stdout,
        stderr: res.stderr,
        exitCode: res.exitCode,
        usedBuiltin: true,
        usedExternal: false,
        reapedHelpers: 0,
        timedOut: false,
        webTag: res.webTag,
      };
    } catch (err) {
      return {
        stdout: "",
        stderr: (err as Error).message,
        exitCode: 2,
        usedBuiltin: true,
        usedExternal: false,
        reapedHelpers: 0,
        timedOut: false,
        webTag: "web · error",
      };
    }
  }

  if (lower === "xargs") {
    const items = ctx.stdin.trim().split(/\s+/).filter(Boolean);
    const subBin = rest[0] ?? "echo";
    const subArgs = [...rest.slice(1), ...items];
    return runSimple(
      {
        argv: [subBin, ...subArgs].map((value) => ({ value, glob: false })),
        redirects: [],
        envAssigns: {},
      },
      ctx,
      timeoutMs,
      fetch,
    );
  }

  const builtinRes = dispatchStandardBuiltin(lower, rest, {
    ...ctx,
    env: mergedEnv,
  });
  if (builtinRes) {
    return {
      stdout: builtinRes.stdout,
      stderr: builtinRes.stderr,
      exitCode: builtinRes.exitCode,
      usedBuiltin: true,
      usedExternal: false,
      reapedHelpers: 0,
      timedOut: false,
      cwdChange: builtinRes.cwdChange,
      envUpdates: builtinRes.envUpdates,
      webTag: builtinRes.webTag,
    };
  }

  const ext = await runExternalProcess(bin, rest, {
    cwd: ctx.cwd,
    timeoutMs,
    stdin: ctx.stdin,
    env: mergedEnv,
    onTimeout: backgroundOnTimeout ? (child) => shSessions.adopt(child) : undefined,
  });
  return {
    stdout: ext.stdout,
    stderr: ext.stderr,
    exitCode: ext.exitCode,
    usedBuiltin: false,
    usedExternal: true,
    reapedHelpers: ext.reapedHelpers,
    timedOut: ext.timedOut,
    backgroundedAs: ext.backgroundedAs,
  };
}

function applyRedirects(
  redirects: Redirect[],
  stdout: string,
  stderr: string,
  cwd: string,
  root: string | undefined,
): { stdout: string; stderr: string } {
  let out = stdout;
  let err = stderr;
  for (const r of redirects) {
    if (r.target === "&1" && r.fd === 2) {
      out += err;
      err = "";
      continue;
    }
    if (r.target === "NUL" || r.target === "/dev/null") {
      if (r.fd === 1) out = "";
      else if (r.fd === 2) err = "";
      else {
        out = "";
        err = "";
      }
      continue;
    }
    const abs = resolvePathScoped(cwd, r.target, root, "write");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const data = r.fd === 2 ? err : r.fd === "both" ? out + err : out;
    if (r.append) fs.appendFileSync(abs, data, "utf8");
    else fs.writeFileSync(abs, data, "utf8");
    workspaceCache.invalidatePath(abs);
    if (r.fd === 1) out = "";
    else if (r.fd === 2) err = "";
    else {
      out = "";
      err = "";
    }
  }
  return { stdout: out, stderr: err };
}

export async function runShellCommand(
  cmd: string,
  cwdRaw?: string,
  timeoutMs = 30_000,
  rootRaw?: string,
  extraEnv?: Record<string, string>,
  fetchImpl: typeof fetchUrl = fetchUrl,
  backgroundOnTimeout = false,
): Promise<RunOutput> {
  const started = Date.now();
  const root = rootRaw ? resolveRootDir(rootRaw) : undefined;
  let cwd = cwdRaw
    ? resolvePathScoped(process.cwd(), cwdRaw, root, "read")
    : (root ?? process.cwd());
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    throw new Error(`cwd is not an existing directory: ${cwd}`);
  }

  const env: Record<string, string> = { ...extraEnv };
  const seq = parseSequence(cmd, env);

  let usedBuiltin = false;
  let usedExternal = false;
  let reapedHelpers = 0;
  let timedOut = false;
  let backgroundedAs: string | undefined;
  let webTag: string | undefined;
  let lastCode = 0;
  let allStdout = "";
  let allStderr = "";

  for (const item of seq) {
    if (item.op === "&&" && lastCode !== 0) continue;
    if (item.op === "||" && lastCode === 0) continue;

    let pipeInput = "";
    let pipeStdout = "";
    let pipeStderr = "";
    let pipeCode = 0;

    for (let pIdx = 0; pIdx < item.pipeline.length; pIdx++) {
      const stage = expandStageArgs(item.pipeline[pIdx]!, cwd, root);
      let stageInput = pipeInput;
      if (stage.stdinFile !== undefined) {
        if (stage.stdinFile === "NUL") {
          stageInput = "";
        } else
          try {
            const abs = resolvePathScoped(cwd, stage.stdinFile, root, "read");
            stageInput = workspaceCache.readTextVerified(abs);
          } catch (err) {
            pipeStderr += `${stage.stdinFile}: ${(err as Error).message}\n`;
            pipeInput = "";
            pipeStdout = "";
            pipeCode = 1;
            continue;
          }
      }
      // The watcher can only adopt one process, so it applies to single-stage
      // commands; compound commands fall back to the plain kill-on-timeout.
      const singleStage =
        backgroundOnTimeout &&
        seq.length === 1 &&
        item.pipeline.length === 1;
      const res = await runSimple(
        stage,
        {
          cwd,
          root,
          env,
          stdin: stageInput,
          onWriteFile: (abs) => workspaceCache.invalidatePath(abs),
        },
        timeoutMs,
        fetchImpl,
        singleStage,
      );
      if (res.usedBuiltin) usedBuiltin = true;
      if (res.usedExternal) usedExternal = true;
      reapedHelpers += res.reapedHelpers;
      if (res.timedOut) timedOut = true;
      if (res.backgroundedAs) backgroundedAs = res.backgroundedAs;
      if (res.webTag) webTag = res.webTag;
      if (res.cwdChange) cwd = res.cwdChange;
      if (res.envUpdates) {
        for (const [k, v] of Object.entries(res.envUpdates)) {
          if (v === undefined) delete env[k];
          else env[k] = v;
        }
      }

      const redirected = applyRedirects(
        stage.redirects,
        res.stdout,
        res.stderr,
        cwd,
        root,
      );
      pipeStdout = redirected.stdout;
      pipeStderr += redirected.stderr;
      pipeInput = redirected.stdout;
      pipeCode = res.exitCode;
      if (res.timedOut) break;
    }

    allStdout += pipeStdout;
    allStderr += pipeStderr;
    lastCode = pipeCode;
    if (timedOut) break;
  }

  return {
    stdout: allStdout,
    stderr: allStderr,
    exitCode: lastCode,
    elapsedMs: Date.now() - started,
    usedBuiltin,
    usedExternal,
    reapedHelpers,
    timedOut,
    ...(backgroundedAs ? { backgroundedAs } : {}),
    webTag,
  };
}

export interface BatchJob {
  id?: string;
  cmd: string;
  cwd?: string;
  timeoutMs?: number;
  after?: string[];
  afterAny?: string[];
}

export async function runBatch(
  jobs: BatchJob[],
  opts: {
    defaultCwd?: string;
    defaultTimeoutMs?: number;
    maxConcurrency?: number;
    maxOutputBytes?: number;
    compact?: boolean;
    failFast?: boolean;
    root?: string;
  } = {},
): Promise<{ text: string; allFailed: boolean; totalMs: number }> {
  const t0 = Date.now();
  const maxConc = Math.max(
    1,
    Math.min(32, opts.maxConcurrency ?? os.cpus().length),
  );
  const results: Array<{ ok: boolean; out?: RunOutput; err?: string }> =
    new Array(jobs.length);
  const completed = new Map<number, { ok: boolean; out?: RunOutput }>();
  const idToIndex = new Map<string, number>();
  jobs.forEach((j, idx) => {
    if (j.id) idToIndex.set(j.id, idx);
  });

  const spillFiles: string[] = [];
  const pending = new Set<number>(jobs.map((_, i) => i));
  let abortNew = false;

  const isReady = (idx: number): "ready" | "wait" | "blocked" => {
    const job = jobs[idx]!;
    for (const dep of job.after ?? []) {
      const depIdx = idToIndex.get(dep);
      if (depIdx === undefined) return "blocked";
      const state = completed.get(depIdx);
      if (!state) return "wait";
      if (!state.ok) return "blocked";
    }
    for (const dep of job.afterAny ?? []) {
      const depIdx = idToIndex.get(dep);
      if (depIdx === undefined) return "blocked";
      if (!completed.has(depIdx)) return "wait";
    }
    return "ready";
  };

  while (pending.size > 0) {
    const batch: number[] = [];
    for (const idx of [...pending]) {
      const status = isReady(idx);
      if (status === "blocked" || (abortNew && status === "ready")) {
        pending.delete(idx);
        results[idx] = {
          ok: false,
          err: abortNew ? "cancelled by fail_fast" : "dependency failed",
        };
        completed.set(idx, { ok: false });
        continue;
      }
      if (status === "ready" && batch.length < maxConc) {
        pending.delete(idx);
        batch.push(idx);
      }
    }

    if (batch.length === 0) {
      if (pending.size > 0) {
        for (const idx of pending) {
          results[idx] = {
            ok: false,
            err: "cyclic or unresolved DAG dependency",
          };
        }
        break;
      }
      break;
    }

    await Promise.all(
      batch.map(async (idx) => {
        const job = jobs[idx]!;
        const extraEnv: Record<string, string> = {};
        for (const [depId, depIdx] of idToIndex) {
          const depRes = completed.get(depIdx);
          if (depRes?.out) {
            extraEnv[`OUT_${depId}`] = depRes.out.stdout.trim();
            const f = path.join(
              os.tmpdir(),
              `arive-dag-${process.pid}-${depId}.txt`,
            );
            fs.writeFileSync(f, depRes.out.stdout, "utf8");
            spillFiles.push(f);
            extraEnv[`FILE_${depId}`] = f;
          }
        }
        try {
          const out = await runShellCommand(
            job.cmd,
            job.cwd ?? opts.defaultCwd,
            job.timeoutMs ?? opts.defaultTimeoutMs ?? 30_000,
            opts.root,
            extraEnv,
          );
          const ok = out.exitCode === 0 && !out.timedOut;
          results[idx] = { ok, out };
          completed.set(idx, { ok, out });
          if (!ok && opts.failFast) abortNew = true;
        } catch (err) {
          results[idx] = { ok: false, err: (err as Error).message };
          completed.set(idx, { ok: false });
          if (opts.failFast) abortNew = true;
        }
      }),
    );
  }

  const sections = jobs.map((job, idx) => {
    const r = results[idx];
    const header = `=== [${idx + 1}] ${job.cmd} ===`;
    if (!r || !r.out) {
      return `${header}\nerror: ${r?.err ?? "not run"}\n[0ms · error]`;
    }
    const body = opts.compact
      ? foldCompact(formatRunOutput(r.out))
      : formatRunOutput(r.out);
    return `${header}\n${body}`;
  });

  const builtinCount = results.filter(
    (r) => r?.out && !r.out.usedExternal,
  ).length;
  const externalCount = results.filter(
    (r) => r?.out && r.out.usedExternal,
  ).length;
  const failedCount = results.filter((r) => !r?.ok).length;
  const totalMs = Date.now() - t0;
  const footer = `[${totalMs}ms · ${jobs.length} jobs · ${builtinCount} built-in${externalCount ? `, ${externalCount} external` : ""}${failedCount ? ` · ${failedCount} failed` : ""}]`;
  const rawText = `${sections.join("\n\n")}\n\n${footer}`;
  const budget = opts.maxOutputBytes ?? DEFAULT_BATCH_MAX_BYTES;
  const capped = capTextWithSpill(rawText, budget);
  return {
    text: capped.text,
    allFailed: results.length > 0 && failedCount === results.length,
    totalMs,
  };
}
