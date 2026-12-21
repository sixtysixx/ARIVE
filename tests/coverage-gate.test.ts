import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  checkCoverage,
  parseLcov,
  runGate,
} from "../scripts/check-coverage.js";

const root = "/repo";

function lcovFor(file: string, body: string[]): string {
  return ["SF:" + file, ...body, "end_of_record"].join("\n");
}

describe("coverage gate", () => {
  test("passes when every retained file has full coverage", () => {
    const lcov = lcovFor("src/a.ts", [
      "DA:1,3",
      "DA:2,1",
      "FNDA:1,fn",
      "BRDA:1,0,0,1",
      "BRDA:1,0,1,2",
    ]);
    expect(checkCoverage(lcov, ["src/a.ts"], root)).toEqual([]);
  });

  test("fails when a retained file is absent from lcov", () => {
    const failures = checkCoverage(
      lcovFor("src/a.ts", ["DA:1,1"]),
      ["src/a.ts", "src/b.ts"],
      root,
    );
    expect(failures).toEqual([
      { file: "src/b.ts", reasons: ["missing from lcov"] },
    ]);
  });

  test("fails on zero-hit lines, functions, and branches", () => {
    const lcov = lcovFor("src/a.ts", [
      "DA:1,1",
      "DA:2,0",
      "FNDA:0,unused",
      "BRDA:3,0,0,0",
      "BRDA:4,0,1,-",
    ]);
    const failures = checkCoverage(lcov, ["src/a.ts"], root);
    expect(failures).toHaveLength(1);
    expect(failures[0].reasons).toEqual([
      "uncovered lines: 2",
      "uncovered functions: unused",
      "uncovered branches: 3:0:0, 4:0:1",
    ]);
  });

  test("normalizes absolute SF paths and tolerates extra LCOV records", () => {
    const absolute = path.join(root, "src", "a.ts");
    const lcov = [
      "TN:",
      "SF:" + absolute,
      "FN:1,fn",
      "FNDA:2,fn",
      "DA:1,2",
      "BRDA:1,0,0,2",
      "LH:1",
      "LF:1",
      "end_of_record",
    ].join("\n");
    expect(parseLcov(lcov, root).has("src/a.ts")).toBe(true);
    expect(checkCoverage(lcov, ["src/a.ts"], root)).toEqual([]);
  });

  test("runGate fails with the documented message when lcov is missing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-cov-"));
    try {
      let stderr = "";
      const original = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderr +=
          typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
        return true;
      }) as typeof process.stderr.write;
      try {
        expect(runGate(dir)).toBe(1);
      } finally {
        process.stderr.write = original;
      }
      expect(stderr).toContain("Run bun run test:coverage first.");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runGate prints one line per failing file and exits 1", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-cov-"));
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "coverage"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
      fs.writeFileSync(path.join(dir, "src", "a.test.ts"), "test\n");
      fs.writeFileSync(
        path.join(dir, "coverage", "lcov.info"),
        lcovFor("src/a.ts", ["DA:1,0"]),
      );
      let stdout = "";
      const original = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdout +=
          typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
        return true;
      }) as typeof process.stdout.write;
      try {
        expect(runGate(dir)).toBe(1);
      } finally {
        process.stdout.write = original;
      }
      expect(stdout.trim().split("\n")).toEqual([
        "src/a.ts: uncovered lines: 1",
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
