import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

// Assembled at runtime: this file enforces the ban, so it must not contain
// the retired name itself.
const RETIRED = ["fa", "ble"].join("");
const RETIRED_RE = new RegExp(RETIRED, "i");
const ALLOWED = "src/local/patterns/extract_references/system.md";
// The one allowed occurrence: an unrelated Aesop line in a vendored pattern.

const ROOT = path.resolve(import.meta.dir, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function textFiles(): string[] {
  const files = [
    ...walk(path.join(ROOT, "src")),
    ...walk(path.join(ROOT, "tests")),
    ...[
      "README.md",
      "CHANGELOG.md",
      "AGENTS.md",
      "arive.config.example.json",
      "package.json",
    ].map((name) => path.join(ROOT, name)),
  ];
  return files.filter((file) => {
    const ext = path.extname(file).toLowerCase();
    return (
      [".ts", ".md", ".json", ".js", ".mjs", ".toml", ".yaml", ".yml"].includes(
        ext,
      ) && fs.statSync(file).isFile()
    );
  });
}

describe("repository guard", () => {
  test("the retired ruleset is absent everywhere but the Aesop line", () => {
    const offenders: string[] = [];
    for (const file of textFiles()) {
      const rel = path.relative(ROOT, file).split(path.sep).join("/");
      if (rel === ALLOWED) continue;
      const text = fs.readFileSync(file, "utf8");
      if (RETIRED_RE.test(text)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });
});
