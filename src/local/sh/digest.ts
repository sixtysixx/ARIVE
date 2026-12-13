import {
  classifySignalLine,
  sliceUtf8Prefix,
  utf8ByteLength,
} from "./output.js";

export type DocKind =
  "json" | "table" | "build_log" | "markdown" | "code" | "diff" | "flat";

export interface Chunk {
  startLine: number;
  endLine: number;
  level: number;
  heading: string;
  breadcrumb: string;
  preview: string;
  isBoilerplate: boolean;
}

const BOILERPLATE_HEADINGS = new Set([
  "trait implementations",
  "auto trait implementations",
  "blanket implementations",
  "references",
  "bibliography",
  "footnotes",
  "see also",
  "external links",
]);

function fenceMarker(line: string): [string, number] | null {
  const trimmed = line.replace(/^ {0,3}/, "");
  const first = trimmed[0];
  if (first !== "`" && first !== "~") return null;
  let count = 0;
  while (trimmed[count] === first) count += 1;
  return count >= 3 ? [first, count] : null;
}

class FenceTracker {
  private active: [string, number] | null = null;

  feedLine(line: string): boolean {
    const clean = line.replace(/\r$/, "");
    if (this.active) {
      const marker = fenceMarker(clean);
      if (
        marker &&
        marker[0] === this.active[0] &&
        marker[1] >= this.active[1]
      ) {
        const rest = clean.trimStart().slice(marker[1]).trim();
        if (!rest) this.active = null;
      }
      return true;
    }
    const marker = fenceMarker(clean);
    if (marker) {
      const rest = clean.trimStart().slice(marker[1]);
      if (marker[0] === "`" && rest.includes("`")) return false;
      this.active = marker;
      return true;
    }
    return false;
  }

  closingFence(): string | null {
    return this.active ? this.active[0].repeat(this.active[1]) : null;
  }
}

export function truncateFenceSafe(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  let limit = maxBytes;
  for (let pass = 0; pass < 3; pass++) {
    let prefix = sliceUtf8Prefix(text, limit);
    const nl = prefix.lastIndexOf("\n");
    if (nl >= prefix.length / 3) prefix = prefix.slice(0, nl);
    prefix = prefix.replace(/\r$/, "");
    const ft = new FenceTracker();
    for (const line of prefix.split(/\r?\n/)) ft.feedLine(line);
    const close = ft.closingFence();
    if (!close) return prefix;
    const needed = utf8ByteLength(`\n${close}`);
    if (utf8ByteLength(prefix) + needed <= maxBytes)
      return `${prefix}\n${close}`;
    if (maxBytes <= needed) break;
    limit = maxBytes - needed;
  }
  return sliceUtf8Prefix(text, maxBytes);
}

function parseAtxHeading(
  line: string,
): { level: number; title: string } | null {
  const clean = line.replace(/\r$/, "");
  if (/^ {4,}/.test(clean)) return null;
  const trimmed = clean.trimStart();
  const m = /^(#{1,6})[ \t]+(.+?)\s*#*\s*$/.exec(trimmed);
  if (!m) return null;
  return { level: m[1]!.length, title: m[2]!.trim() };
}

function looksLikeCodeSymbol(line: string): boolean {
  const t = line.trim();
  return /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var|def|fn|pub\s+fn|struct|impl|trait|func|package)\b/.test(
    t,
  );
}

export function classifyDoc(text: string, kindHint?: string): DocKind {
  const trimmed = text.trimStart();
  if (!trimmed) return "flat";
  if (
    (kindHint === "json" || trimmed[0] === "{" || trimmed[0] === "[") &&
    trimmed.length < 2_000_000
  ) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      const lines = trimmed
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .slice(0, 2);
      if (lines.length === 2) {
        try {
          JSON.parse(lines[0]!);
          JSON.parse(lines[1]!);
          return "json";
        } catch {
          // not ndjson
        }
      }
    }
  }

  let nonEmpty = 0;
  let chatterOrPass = 0;
  let hardErr = 0;
  let warn = 0;
  let headings = 0;
  let codeSyms = 0;
  let pipeRows = 0;
  let hasDiff = false;
  const ft = new FenceTracker();
  const lines = text.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx] ?? "";
    const tr = line.trim();
    if (!tr) {
      ft.feedLine(line);
      continue;
    }
    nonEmpty += 1;
    if (idx < 400 && (tr.startsWith("diff --git ") || tr.startsWith("@@ ")))
      hasDiff = true;
    const sig = classifySignalLine(tr);
    if (sig === "error") hardErr += 1;
    else if (sig === "warning") warn += 1;
    else if (/^(Compiling|Downloading|Checking|Fresh|PASS|✓)\b/.test(tr))
      chatterOrPass += 1;

    if (!ft.feedLine(line)) {
      if (parseAtxHeading(line)) headings += 1;
      else if (idx < 300 && looksLikeCodeSymbol(line)) codeSyms += 1;
      if (
        idx < 200 &&
        tr.startsWith("|") &&
        tr.endsWith("|") &&
        tr.split("|").length >= 4
      ) {
        pipeRows += 1;
      }
    }
  }

  if (chatterOrPass >= 5 || (hardErr + warn >= 2 && chatterOrPass >= 2))
    return "build_log";
  if (hasDiff) return "diff";
  if (kindHint === "log" && (hardErr >= 1 || warn >= 2)) return "build_log";
  if (
    kindHint === "csv" ||
    (nonEmpty >= 4 && (pipeRows * 100) / Math.min(nonEmpty, 200) >= 60)
  ) {
    return "table";
  }
  if (headings >= 2) return "markdown";
  if (codeSyms >= 3 && kindHint !== "md") return "code";
  return "flat";
}

function previewLine(lines: string[], skipFirst: boolean): string {
  const ft = new FenceTracker();
  for (let i = skipFirst ? 1 : 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (ft.feedLine(line)) continue;
    if (!line || /^[-=*_\s]+$/.test(line) || line.startsWith("![")) continue;
    const stripped = line
      .replace(/^[>*+\-\s]+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (!stripped) continue;
    return stripped.length > 100
      ? `${stripped.slice(0, 99).trimEnd()}…`
      : stripped;
  }
  return "";
}

export function parseChunks(text: string, kind: DocKind): Chunk[] {
  const lines = text.split(/\r?\n/);
  if (lines.length === 0) return [];
  const chunks: Chunk[] = [];

  if (kind === "markdown") {
    const stack: Array<{ level: number; heading: string }> = [];
    let currentStart = -1;
    let currentLevel = 0;
    let currentHeading = "(intro)";
    let currentBreadcrumb = "(intro)";
    const ft = new FenceTracker();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (ft.feedLine(line)) continue;
      const hd = parseAtxHeading(line);
      if (!hd) continue;

      if (currentStart >= 0) {
        chunks.push({
          startLine: currentStart + 1,
          endLine: i,
          level: currentLevel,
          heading: currentHeading,
          breadcrumb: currentBreadcrumb,
          preview: previewLine(lines.slice(currentStart, i), true),
          isBoilerplate: BOILERPLATE_HEADINGS.has(currentHeading.toLowerCase()),
        });
      } else if (i > 0 && lines.slice(0, i).some((l) => l.trim())) {
        chunks.push({
          startLine: 1,
          endLine: i,
          level: 0,
          heading: "(intro)",
          breadcrumb: "(intro)",
          preview: previewLine(lines.slice(0, i), false),
          isBoilerplate: false,
        });
      }

      while (stack.length > 0 && stack[stack.length - 1]!.level >= hd.level)
        stack.pop();
      stack.push({ level: hd.level, heading: hd.title });
      currentStart = i;
      currentLevel = hd.level;
      currentHeading = hd.title;
      currentBreadcrumb = stack.map((s) => s.heading).join(" > ");
    }

    if (currentStart >= 0) {
      chunks.push({
        startLine: currentStart + 1,
        endLine: lines.length,
        level: currentLevel,
        heading: currentHeading,
        breadcrumb: currentBreadcrumb,
        preview: previewLine(lines.slice(currentStart), true),
        isBoilerplate: BOILERPLATE_HEADINGS.has(currentHeading.toLowerCase()),
      });
    }
    if (chunks.length > 0) return chunks;
  }

  // Fallback fixed-window chunks (~45 lines) so large flat/code/log docs always have a jump map.
  const step = 45;
  for (let i = 0; i < lines.length; i += step) {
    const end = Math.min(lines.length, i + step);
    const slice = lines.slice(i, end);
    const title =
      slice
        .find((l) => l.trim())
        ?.trim()
        .slice(0, 72) ?? `lines ${i + 1}-${end}`;
    chunks.push({
      startLine: i + 1,
      endLine: end,
      level: 1,
      heading: title,
      breadcrumb: title,
      preview: previewLine(slice, true),
      isBoilerplate: false,
    });
  }
  return chunks;
}

export function buildStructuralMap(
  text: string,
  sourceLabel: string,
  kindHint?: string,
  maxBytes = 8_000,
): string {
  const lines = text.split(/\r?\n/);
  const kind = classifyDoc(text, kindHint);
  if (
    utf8ByteLength(text) <= Math.min(maxBytes, 6_000) &&
    lines.length <= 120
  ) {
    return text;
  }

  const chunks = parseChunks(text, kind);
  const out: string[] = [
    `[digest: ${kind} · ${lines.length} lines · ${utf8ByteLength(text)} B · source: ${sourceLabel}]`,
    `Drill down: fetch ${sourceLabel} --section "<heading>" | --query "<terms>" | --find "<regex>" | --lines A-B`,
    "",
  ];

  for (const ch of chunks) {
    if (ch.isBoilerplate) continue;
    const range = `L${ch.startLine}-L${ch.endLine}`;
    const line = ch.preview
      ? `${range} ${"#".repeat(Math.max(1, ch.level))} ${ch.breadcrumb} — ${ch.preview}`
      : `${range} ${"#".repeat(Math.max(1, ch.level))} ${ch.breadcrumb}`;
    out.push(line);
  }

  return truncateFenceSafe(out.join("\n"), maxBytes);
}

export function extractLines(
  text: string,
  startLine: number,
  endLine: number,
): string {
  const lines = text.split(/\r?\n/);
  const s = Math.max(1, startLine);
  const e = Math.min(lines.length, endLine);
  if (s > lines.length || e < s) {
    return `[no lines in range ${startLine}-${endLine}; document has ${lines.length} lines]`;
  }
  return lines
    .slice(s - 1, e)
    .map((line, idx) => `L${s + idx}: ${line}`)
    .join("\n");
}

export function extractSection(text: string, query: string): string {
  const kind = classifyDoc(text);
  const chunks = parseChunks(text, kind);
  const needle = query.trim().toLowerCase();
  const matched = chunks.filter(
    (c) =>
      c.heading.toLowerCase().includes(needle) ||
      c.breadcrumb.toLowerCase().includes(needle),
  );
  if (matched.length === 0) {
    return `No section matching '${query}'. Available headings: ${chunks
      .slice(0, 12)
      .map((c) => `${c.heading} (L${c.startLine}-L${c.endLine})`)
      .join(", ")}`;
  }
  const lines = text.split(/\r?\n/);
  return matched
    .slice(0, 3)
    .map((c) => {
      const body = lines.slice(c.startLine - 1, c.endLine).join("\n");
      return `=== ${c.breadcrumb} (L${c.startLine}-L${c.endLine}) ===\n${body}`;
    })
    .join("\n\n");
}

export function extractQueryMatches(
  text: string,
  query: string,
  maxHits = 8,
): string {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (terms.length === 0) return extractLines(text, 1, 60);

  const lines = text.split(/\r?\n/);
  const scored: Array<{ lineNo: number; score: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const low = (lines[i] ?? "").toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (low.includes(term)) score += 1;
    }
    if (score > 0) scored.push({ lineNo: i + 1, score });
  }
  if (scored.length === 0) return `No matches for query '${query}'.`;

  scored.sort((a, b) => b.score - a.score || a.lineNo - b.lineNo);
  const chosen: Array<{ start: number; end: number }> = [];
  for (const hit of scored) {
    if (chosen.length >= maxHits) break;
    const s = Math.max(1, hit.lineNo - 2);
    const e = Math.min(lines.length, hit.lineNo + 4);
    if (chosen.some((c) => s <= c.end && e >= c.start)) continue;
    chosen.push({ start: s, end: e });
  }
  return chosen.map((c) => extractLines(text, c.start, c.end)).join("\n---\n");
}

export function extractFindRegex(
  text: string,
  pattern: string,
  maxHits = 25,
): string {
  let re: RegExp;
  try {
    re = new RegExp(pattern, "i");
  } catch (err) {
    return `Invalid regex '${pattern}': ${err instanceof Error ? err.message : String(err)}`;
  }
  const lines = text.split(/\r?\n/);
  const hits: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (re.test(line)) {
      hits.push(`L${i + 1}: ${line}`);
      if (hits.length >= maxHits) break;
    }
  }
  return hits.length ? hits.join("\n") : `No lines matching /${pattern}/.`;
}
