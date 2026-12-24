#!/usr/bin/env bun
import * as fs from "node:fs";
import * as path from "node:path";

export interface FileCoverage {
  lines: Array<{ line: number; hits: number }>;
  functions: Array<{ name: string; hits: number }>;
  branches: Array<{
    line: number;
    block: string;
    branch: string;
    taken: string;
  }>;
}

export interface CoverageFailure {
  file: string;
  reasons: string[];
}

function normalizeLcovPath(raw: string, root: string): string {
  let value = raw.trim().replace(/\\/g, "/");
  if (path.isAbsolute(raw)) {
    value = path.relative(root, raw).replace(/\\/g, "/");
  }
  while (value.startsWith("./")) value = value.slice(2);
  return value;
}

/** Parses the LCOV records the gate cares about: SF, DA, FNDA, BRDA. */
export function parseLcov(
  lcov: string,
  root: string = process.cwd(),
): Map<string, FileCoverage> {
  const files = new Map<string, FileCoverage>();
  let current: FileCoverage | undefined;
  for (const rawLine of lcov.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (line.startsWith("SF:")) {
      const file = normalizeLcovPath(line.slice(3), root);
      current = { lines: [], functions: [], branches: [] };
      files.set(file, current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("DA:")) {
      const [lineNo, hits] = line.slice(3).split(",");
      current.lines.push({ line: Number(lineNo), hits: Number(hits) });
    } else if (line.startsWith("FNDA:")) {
      const comma = line.indexOf(",");
      const hits = Number(line.slice(5, comma));
      const name = line.slice(comma + 1);
      current.functions.push({ name, hits });
    } else if (line.startsWith("BRDA:")) {
      const [lineNo, block, branch, taken] = line.slice(5).split(",");
      current.branches.push({
        line: Number(lineNo),
        block,
        branch,
        taken,
      });
    }
  }
  return files;
}

/** Walks retained TypeScript sources; test files are the only exclusion. */
export function walkSourceFiles(root: string = process.cwd()): string[] {
  const srcDir = path.join(root, "src");
  const out: string[] = [];
  const visit = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".test.ts")
      ) {
        out.push(path.relative(root, full).replace(/\\/g, "/"));
      }
    }
  };
  visit(srcDir);
  return out.sort();
}

/** Compares LCOV coverage against the retained source list. */
export function checkCoverage(
  lcov: string,
  sourceFiles: string[],
  root: string = process.cwd(),
): CoverageFailure[] {
  const parsed = parseLcov(lcov, root);
  const failures: CoverageFailure[] = [];
  for (const file of [...sourceFiles].sort()) {
    const coverage = parsed.get(file);
    if (!coverage) {
      failures.push({ file, reasons: ["missing from lcov"] });
      continue;
    }
    const reasons: string[] = [];
    const uncoveredLines = coverage.lines
      .filter((entry) => entry.hits === 0)
      .map((entry) => entry.line);
    if (uncoveredLines.length > 0) {
      reasons.push(`uncovered lines: ${uncoveredLines.join(", ")}`);
    }
    const uncoveredFunctions = coverage.functions
      .filter((entry) => entry.hits === 0)
      .map((entry) => entry.name);
    if (uncoveredFunctions.length > 0) {
      reasons.push(`uncovered functions: ${uncoveredFunctions.join(", ")}`);
    }
    const uncoveredBranches = coverage.branches
      .filter((entry) => entry.taken === "0" || entry.taken === "-")
      .map((entry) => `${entry.line}:${entry.block}:${entry.branch}`);
    if (uncoveredBranches.length > 0) {
      reasons.push(`uncovered branches: ${uncoveredBranches.join(", ")}`);
    }
    if (reasons.length > 0) failures.push({ file, reasons });
  }
  return failures;
}

export function runGate(
  root: string = process.cwd(),
  lcovPath: string = path.join(root, "coverage", "lcov.info"),
): number {
  if (!fs.existsSync(lcovPath)) {
    process.stderr.write("Run bun run test:coverage first.\n");
    return 1;
  }
  const lcov = fs.readFileSync(lcovPath, "utf8");
  const failures = checkCoverage(lcov, walkSourceFiles(root), root);
  for (const failure of failures) {
    process.stdout.write(`${failure.file}: ${failure.reasons.join("; ")}\n`);
  }
  return failures.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(runGate());
}
