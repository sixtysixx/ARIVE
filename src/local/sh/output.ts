import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const DEFAULT_RUN_MAX_BYTES = 16_384;
export const DEFAULT_BATCH_MAX_BYTES = 8_800;

export type SignalLevel = "none" | "warning" | "error";

export interface RunOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
  elapsedMs: number;
  usedBuiltin: boolean;
  usedExternal: boolean;
  reapedHelpers: number;
  timedOut: boolean;
  /** Set when a timeout watcher adopted the process into a background session. */
  backgroundedAs?: string;
  webTag?: string;
  hint?: string;
}

export function configuredMaxOutputBytes(defaultBytes: number): number {
  const raw =
    process.env.ARIVE_SH_MAX_OUTPUT_BYTES ??
    process.env.FASTSH_MAX_OUTPUT_BYTES;
  if (!raw) return defaultBytes;
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : defaultBytes;
}

export function stripAnsi(input: string): string {
  // Strip CSI, OSC, and simple 2-byte ESC sequences without damaging UTF-8 text.
  return input.replace(
    // eslint-disable-next-line no-control-regex
    /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[@-~])/g,
    "",
  );
}

function containsKeywordOutsideZero(lower: string, kw: string): boolean {
  let idx = lower.indexOf(kw);
  while (idx >= 0) {
    const before = lower.slice(Math.max(0, idx - 8), idx).trimEnd();
    const after = lower.slice(idx + kw.length, idx + kw.length + 8).trimStart();
    const precededByZero = /(?:^|[^a-z0-9])0$/.test(before);
    const followedByZero = /^s?\s*[:=]\s*0(?=$|[^a-z0-9])/.test(after);
    if (!precededByZero && !followedByZero) return true;
    idx = lower.indexOf(kw, idx + 1);
  }
  return false;
}

function isBuildChatter(trimmed: string, lower: string): boolean {
  const prefixMatch =
    trimmed.startsWith("Compiling ") ||
    trimmed.startsWith("Downloading ") ||
    trimmed.startsWith("Downloaded ") ||
    trimmed.startsWith("Updating ") ||
    trimmed.startsWith("Blocking waiting for file lock") ||
    trimmed.startsWith("Locking ") ||
    trimmed.startsWith("Fresh ") ||
    trimmed.startsWith("Checking ");
  return (
    prefixMatch &&
    !lower.includes("error:") &&
    !lower.includes("error[") &&
    !containsKeywordOutsideZero(lower, "failed") &&
    !lower.includes("fatal") &&
    !lower.includes("panic") &&
    !lower.includes("warning:")
  );
}

function isPassingTestLine(trimmed: string, lower: string): boolean {
  const passShape =
    (trimmed.startsWith("test ") && trimmed.endsWith("... ok")) ||
    trimmed.startsWith("PASS ") ||
    trimmed.startsWith("PASSED ") ||
    trimmed.endsWith(" PASSED") ||
    (trimmed.includes(" PASSED [") && trimmed.endsWith("%]")) ||
    trimmed.startsWith("--- PASS") ||
    (trimmed.startsWith("ok  ") && trimmed.includes("\t")) ||
    trimmed.startsWith("✓ ") ||
    trimmed.startsWith("(pass)");
  return (
    passShape &&
    !containsKeywordOutsideZero(lower, "failed") &&
    !lower.includes("panic") &&
    !lower.includes("error:") &&
    !lower.includes("traceback") &&
    !lower.includes("assertion")
  );
}

export function classifySignalLine(trimmed: string): SignalLevel {
  if (!trimmed) return "none";
  const lower = trimmed.toLowerCase();
  if (isBuildChatter(trimmed, lower) || isPassingTestLine(trimmed, lower))
    return "none";

  const startsHard =
    lower.startsWith("error") ||
    lower.startsWith("fatal") ||
    lower.startsWith("panic") ||
    lower.startsWith("fail");
  if (
    !startsHard &&
    !lower.includes("fatal error") &&
    !lower.includes(": error:") &&
    !lower.includes("error[") &&
    (lower.startsWith("warning:") ||
      lower.startsWith("warning[") ||
      lower.startsWith("warn:") ||
      lower.startsWith("warn ") ||
      lower.startsWith("[warn") ||
      lower.includes(": warning:") ||
      lower.includes(": warning "))
  ) {
    return "warning";
  }

  const hasExitErr =
    (lower.includes(" exit ") ||
      lower.includes("exit code") ||
      lower.includes("exit status")) &&
    !lower.includes("exit code 0") &&
    !lower.includes("exit code: 0") &&
    !lower.includes("exit status 0") &&
    !lower.includes("exit status: 0");

  if (
    containsKeywordOutsideZero(lower, "error") ||
    containsKeywordOutsideZero(lower, "failed") ||
    containsKeywordOutsideZero(lower, "failure") ||
    lower.includes("panic") ||
    lower.includes("traceback") ||
    lower.includes("assertion") ||
    lower.includes("exception") ||
    lower.includes("fatal") ||
    lower.includes("caused by:") ||
    lower.includes("cannot find") ||
    lower.includes("no such file") ||
    lower.includes("permission denied") ||
    lower.includes("command not found") ||
    lower.startsWith("fail ") ||
    lower.startsWith("fail:") ||
    lower.startsWith("err:") ||
    trimmed.startsWith("E   ") ||
    hasExitErr
  ) {
    return "error";
  }

  if (
    lower.includes("warning:") ||
    lower.includes("[warn]") ||
    lower.includes("warn:")
  ) {
    return "warning";
  }
  return "none";
}

/** Deterministic CLI noise compressor: folds build/test chatter and repeated lines, preserving 100% of errors/warnings. */
export function foldCompact(input: string): string {
  if (!input) return "";
  const rawLines = input.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i] ?? "";
    const trimmed = line.trim();
    const lower = trimmed.toLowerCase();

    if (isBuildChatter(trimmed, lower)) {
      const start = i;
      while (i < rawLines.length) {
        const t = (rawLines[i] ?? "").trim();
        if (!isBuildChatter(t, t.toLowerCase())) break;
        i += 1;
      }
      const count = i - start;
      if (count > 4) out.push(`[folded ${count} build/compile progress lines]`);
      else out.push(...rawLines.slice(start, i));
      continue;
    }

    if (isPassingTestLine(trimmed, lower)) {
      const start = i;
      while (i < rawLines.length) {
        const t = (rawLines[i] ?? "").trim();
        if (!isPassingTestLine(t, t.toLowerCase())) break;
        i += 1;
      }
      const count = i - start;
      if (count > 5) out.push(`[folded ${count} passing test lines]`);
      else out.push(...rawLines.slice(start, i));
      continue;
    }

    let rep = 1;
    while (i + rep < rawLines.length && rawLines[i + rep] === line) rep += 1;
    out.push(line);
    if (rep > 2) out.push(`... [repeated ${rep - 1} more times]`);
    else if (rep === 2) out.push(line);
    i += rep;
  }

  return out.join("\n");
}

export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function sliceUtf8Prefix(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let cut = maxBytes;
  // Back up past UTF-8 continuation bytes (10xxxxxx) so we never split a codepoint.
  while (cut > 0 && (buf[cut]! & 0b1100_0000) === 0b1000_0000) cut -= 1;
  return buf.subarray(0, cut).toString("utf8");
}

export function sliceUtf8Suffix(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start]! & 0b1100_0000) === 0b1000_0000)
    start += 1;
  return buf.subarray(start).toString("utf8");
}

let overflowSeq = 0;
export function saveOverflowFile(text: string): string {
  overflowSeq += 1;
  const filePath = path.join(
    os.tmpdir(),
    `arive-sh-out-${Date.now()}-${overflowSeq}.txt`,
  );
  fs.writeFileSync(filePath, text, "utf8");
  return filePath;
}

export function timingFooter(out: RunOutput): string {
  const label = out.webTag
    ? out.webTag
    : out.usedBuiltin && out.usedExternal
      ? "mixed"
      : out.usedExternal
        ? "external"
        : "built-in";
  const parts = [`${Math.round(out.elapsedMs)}ms`, label];
  if (out.reapedHelpers === 1) parts.push("closed 1 background helper");
  else if (out.reapedHelpers > 1)
    parts.push(`closed ${out.reapedHelpers} background helpers`);
  if (out.hint) parts.push(out.hint);
  if (out.timedOut)
    parts.push(
      `timed out after ${Math.round(out.elapsedMs)}ms — raise timeout_ms, or set background_on_timeout to keep watching the process`,
    );
  else if (out.exitCode !== 0) parts.push(`exit ${out.exitCode}`);
  return `[${parts.join(" · ")}]`;
}

export function formatRunOutput(out: RunOutput): string {
  const sections: string[] = [];
  const cleanOut = stripAnsi(out.stdout);
  const cleanErr = stripAnsi(out.stderr);
  if (cleanOut) sections.push(cleanOut.replace(/\n$/, ""));
  if (cleanErr) {
    if (sections.length > 0) sections.push("[stderr]");
    sections.push(cleanErr.replace(/\n$/, ""));
  }
  sections.push(timingFooter(out));
  return sections.join("\n");
}

export function capTextWithSpill(
  text: string,
  maxBytes: number,
): { text: string; spilledPath?: string } {
  if (maxBytes <= 0 || utf8ByteLength(text) <= maxBytes) return { text };

  const spillPath = saveOverflowFile(text);
  const lines = text.split(/\r?\n/);
  const suffixNotice = `\n\n... [output capped at ${maxBytes} B (${utf8ByteLength(text)} B total, ${lines.length} lines) — full output saved to: ${spillPath} — inspect with slice ${spillPath}:1-80]`;
  const avail = Math.max(256, maxBytes - utf8ByteLength(suffixNotice));
  const headBudget = Math.floor(avail * 0.6);
  const tailBudget = Math.max(0, avail - headBudget - 16);

  let head = sliceUtf8Prefix(text, headBudget);
  const lastNl = head.lastIndexOf("\n");
  if (lastNl > head.length / 3) head = head.slice(0, lastNl);

  let tail = sliceUtf8Suffix(text, tailBudget);
  const firstNl = tail.indexOf("\n");
  if (firstNl >= 0 && firstNl < tail.length / 2) tail = tail.slice(firstNl + 1);

  const combined = `${head}\n... [truncated] ...\n${tail}${suffixNotice}`;
  return {
    text:
      utf8ByteLength(combined) <= maxBytes
        ? combined
        : sliceUtf8Prefix(combined, maxBytes),
    spilledPath: spillPath,
  };
}

export function formatCappedRun(
  out: RunOutput,
  maxBytes: number,
  compact: boolean,
): string {
  const raw = formatRunOutput(out);
  const processed = compact ? foldCompact(raw) : raw;
  return capTextWithSpill(processed, maxBytes).text;
}
