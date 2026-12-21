import { describe, expect, test } from "bun:test";
import {
  buildStructuralMap,
  classifyDoc,
  extractFindRegex,
  extractLines,
  extractQueryMatches,
  extractSection,
  parseChunks,
  truncateFenceSafe,
} from "../src/local/sh/digest.js";

describe("sh digest coverage: truncateFenceSafe", () => {
  test("handles zero, short, and plain long text", () => {
    expect(truncateFenceSafe("hello", 0)).toBe("");
    expect(truncateFenceSafe("hello", 100)).toBe("hello");
    const long = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
    const out = truncateFenceSafe(long, 100);
    expect(out.length).toBeLessThanOrEqual(100);
  });

  test("closes an open fence when truncating", () => {
    const text = [
      "intro",
      "```ts",
      ...Array.from({ length: 40 }, (_, i) => `const x${i} = ${i};`),
      "```",
    ].join("\n");
    const out = truncateFenceSafe(text, 160);
    expect(out).toContain("```");
    expect(out.endsWith("```")).toBe(true);
  });

  test("breaks out when the closing fence cannot fit", () => {
    const text = [
      "`````ts",
      "body line that is long enough to force truncation",
      "`````",
    ].join("\n");
    const out = truncateFenceSafe(text, 12);
    expect(out.length).toBeLessThanOrEqual(12);
  });

  test("ignores fence-looking lines with trailing content", () => {
    const text = [
      "```",
      "code",
      "``` trailing text",
      "more code",
      "```",
      "tail",
    ].join("\n");
    const out = truncateFenceSafe(text, 40);
    expect(out.length).toBeLessThanOrEqual(40);
  });

  test("backtick fence with backtick in info string is not a fence", () => {
    const text = ["```inline`code", "a", "b"].join("\n");
    expect(truncateFenceSafe(text, 10).length).toBeLessThanOrEqual(10);
  });
});

describe("sh digest coverage: classifyDoc", () => {
  test("detects json, ndjson, and non-json", () => {
    expect(classifyDoc("")).toBe("flat");
    expect(classifyDoc('{"a": 1}')).toBe("json");
    expect(classifyDoc("[1,2,3]")).toBe("json");
    expect(classifyDoc('{"a":1}\n{"b":2}'.replace("\\n", "\n"))).toBe("json");
    expect(classifyDoc("{\nnot json\n}".replace("\\n", "\n"))).not.toBe("json");
    expect(classifyDoc("plain", "json")).toBe("flat");
  });

  test("detects build logs, diffs, and logs", () => {
    const build = Array.from({ length: 6 }, () => "Compiling crate").join("\n");
    expect(classifyDoc(build)).toBe("build_log");
    const mixed = ["error: one", "warning: two", "Compiling x", "Fresh y"].join(
      "\n",
    );
    expect(classifyDoc(mixed)).toBe("build_log");
    expect(classifyDoc("diff --git a/x b/x\n@@ -1 +1 @@\n-old\n+new")).toBe(
      "diff",
    );
    expect(classifyDoc("error: bad\nline two", "log")).toBe("build_log");
  });

  test("detects tables, markdown, code, and flat", () => {
    const table = [
      "| a | b | c |",
      "| 1 | 2 | 3 |",
      "| 4 | 5 | 6 |",
      "| 7 | 8 | 9 |",
    ].join("\n");
    expect(classifyDoc(table)).toBe("table");
    expect(classifyDoc("anything", "csv")).toBe("table");
    const md = ["# One", "text", "## Two", "more"].join("\n");
    expect(classifyDoc(md)).toBe("markdown");
    const code = ["function a() {", "const b = 1;", "class C {", "text"].join(
      "\n",
    );
    expect(classifyDoc(code)).toBe("code");
    expect(classifyDoc(code, "md")).toBe("flat");
    expect(classifyDoc("just some prose\nsecond line")).toBe("flat");
  });

  test("ignores headings inside fences and indented headings", () => {
    const text = [
      "```",
      "# Not a heading",
      "```",
      "    # indented code",
      "# Real one",
      "# Real two",
    ].join("\n");
    expect(classifyDoc(text)).toBe("markdown");
  });
});

describe("sh digest coverage: parseChunks and structural maps", () => {
  const md = [
    "intro paragraph",
    "# Top",
    "body text",
    "## Child",
    "child body",
    "### Deep",
    "deep body",
    "## References",
    "boilerplate",
    "```",
    "# inside fence",
    "```",
    "# Another",
    "tail",
  ].join("\n");

  test("markdown chunks include intro, nesting, and boilerplate", () => {
    const chunks = parseChunks(md, "markdown");
    expect(chunks.some((c) => c.heading === "(intro)")).toBe(true);
    expect(
      chunks.some((c) => c.breadcrumb.includes("Top > Child > Deep")),
    ).toBe(true);
    expect(chunks.some((c) => c.isBoilerplate)).toBe(true);
  });

  test("fallback chunking splits long flat text", () => {
    const flat = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    const chunks = parseChunks(flat, "flat");
    expect(chunks.length).toBeGreaterThan(1);
    const empty = parseChunks("", "flat");
    expect(empty.length).toBe(1);
    const blank = parseChunks("\n\n", "flat");
    expect(blank[0]?.heading).toContain("lines");
  });

  test("buildStructuralMap returns small text verbatim and maps large text", () => {
    expect(buildStructuralMap("small text", "src/a.ts")).toBe("small text");
    const big = [
      md,
      ...Array.from({ length: 130 }, (_, i) => `extra line ${i}`),
    ].join("\n");
    const map = buildStructuralMap(big, "doc.md", undefined, 2000);
    expect(map).toContain("[digest:");
    expect(map).toContain("Drill down");
    const noPreview = buildStructuralMap(
      "## H\n\n\n\n\n\n",
      "x.md",
      undefined,
      10,
    );
    expect(typeof noPreview).toBe("string");
  });
});

describe("sh digest coverage: extraction helpers", () => {
  const text = [
    "# Alpha",
    "line two alpha",
    "line three",
    "## Beta",
    "beta content",
    "alpha beta",
  ].join("\n");

  test("extractLines handles ranges and misses", () => {
    expect(extractLines(text, 1, 2)).toContain("L1: # Alpha");
    expect(extractLines(text, 99, 120)).toContain("no lines in range");
    expect(extractLines(text, 5, 2)).toContain("no lines in range");
  });

  test("extractSection matches headings and reports misses", () => {
    expect(extractSection(text, "beta")).toContain("Beta");
    expect(extractSection(text, "zzz")).toContain("No section matching");
  });

  test("extractQueryMatches handles terms, misses, and overlaps", () => {
    expect(extractQueryMatches(text, "a")).toContain("L1:");
    expect(extractQueryMatches(text, "zzz")).toContain("No matches for query");
    const hits = extractQueryMatches(text, "alpha beta", 2);
    expect(hits).toContain("alpha");
  });

  test("extractFindRegex validates patterns and caps hits", () => {
    expect(extractFindRegex(text, "alpha")).toContain("L1");
    expect(extractFindRegex(text, "zzz")).toContain("No lines matching");
    expect(extractFindRegex(text, "[")).toContain("Invalid regex");
    const capped = extractFindRegex(
      Array.from({ length: 30 }, () => "hit").join("\n"),
      "hit",
      3,
    );
    expect(capped.split("\n").length).toBe(3);
  });
});

describe("sh digest coverage extras 2", () => {
  test("truncateFenceSafe falls back when the fence cannot fit", () => {
    const text = "```\nconst longLine = 'xxxxxxxxxxxxxxxxxxxx';\n```";
    const out = truncateFenceSafe(text, 3);
    expect(out.length).toBeLessThanOrEqual(3);
  });

  test("previewLine truncates long lines", () => {
    const longLine = "word ".repeat(40);
    const md = `# Heading\n\n${longLine}\n`;
    const chunks = parseChunks(md, "markdown");
    expect(chunks.some((c) => c.preview.endsWith("…"))).toBe(true);
  });

  test("buildStructuralMap handles chunks with empty previews", () => {
    const doc = Array.from({ length: 130 }, (_, i) => `# H${i}\n`).join("");
    const map = buildStructuralMap(doc, "headings.md");
    expect(map).toContain("[digest:");
    expect(map).toContain("# H0");
  });
});
