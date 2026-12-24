import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import {
  capTextWithSpill,
  classifySignalLine,
  configuredMaxOutputBytes,
  foldCompact,
  formatCappedRun,
  formatRunOutput,
  saveOverflowFile,
  sliceUtf8Prefix,
  sliceUtf8Suffix,
  stripAnsi,
  timingFooter,
  utf8ByteLength,
  type RunOutput,
} from "../src/local/sh/output.js";

function run(over: Partial<RunOutput> = {}): RunOutput {
  return {
    stdout: "",
    stderr: "",
    exitCode: 0,
    elapsedMs: 12.6,
    usedBuiltin: true,
    usedExternal: false,
    reapedHelpers: 0,
    timedOut: false,
    ...over,
  };
}

describe("sh output coverage: config and ansi", () => {
  test("configuredMaxOutputBytes reads env vars", () => {
    const savedA = process.env.ARIVE_SH_MAX_OUTPUT_BYTES;
    const savedF = process.env.FASTSH_MAX_OUTPUT_BYTES;
    delete process.env.ARIVE_SH_MAX_OUTPUT_BYTES;
    delete process.env.FASTSH_MAX_OUTPUT_BYTES;
    try {
      expect(configuredMaxOutputBytes(100)).toBe(100);
      process.env.ARIVE_SH_MAX_OUTPUT_BYTES = "250";
      expect(configuredMaxOutputBytes(100)).toBe(250);
      process.env.ARIVE_SH_MAX_OUTPUT_BYTES = "not-a-number";
      expect(configuredMaxOutputBytes(100)).toBe(100);
      delete process.env.ARIVE_SH_MAX_OUTPUT_BYTES;
      process.env.FASTSH_MAX_OUTPUT_BYTES = "0";
      expect(configuredMaxOutputBytes(100)).toBe(0);
    } finally {
      if (savedA === undefined) delete process.env.ARIVE_SH_MAX_OUTPUT_BYTES;
      else process.env.ARIVE_SH_MAX_OUTPUT_BYTES = savedA;
      if (savedF === undefined) delete process.env.FASTSH_MAX_OUTPUT_BYTES;
      else process.env.FASTSH_MAX_OUTPUT_BYTES = savedF;
    }
  });

  test("stripAnsi removes CSI, OSC, and 2-byte sequences", () => {
    expect(stripAnsi("\x1b[31mred\x1b[0m")).toBe("red");
    expect(stripAnsi("\x1b]0;title\x07text")).toBe("text");
    expect(stripAnsi("\x1b]0;title\x1b\\text")).toBe("text");
    expect(stripAnsi("\x1bMplain")).toBe("plain");
  });
});

describe("sh output coverage: signal classification", () => {
  test("classifies chatter and passing lines as none", () => {
    expect(classifySignalLine("")).toBe("none");
    expect(classifySignalLine("Compiling foo v1.0")).toBe("none");
    expect(classifySignalLine("Downloading crates")).toBe("none");
    expect(classifySignalLine("test something ... ok")).toBe("none");
    expect(classifySignalLine("PASS all tests")).toBe("none");
    expect(classifySignalLine("PASSED 5")).toBe("none");
    expect(classifySignalLine("5 tests PASSED")).toBe("none");
    expect(classifySignalLine("foo PASSED [50%]")).toBe("none");
    expect(classifySignalLine("--- PASS: TestOne")).toBe("none");
    expect(classifySignalLine("ok  \tpkg 0.1s")).toBe("none");
    expect(classifySignalLine("✓ works")).toBe("none");
    expect(classifySignalLine("(pass) something")).toBe("none");
    // failed keyword with 0 prefix stays passing
    expect(classifySignalLine("PASS 0 failed")).toBe("none");
    expect(classifySignalLine("Compiling 0 failed")).toBe("none");
  });

  test("classifies warnings", () => {
    for (const line of [
      "warning: unused variable",
      "warning[unused]: x",
      "warn: something",
      "warn about this",
      "[warn] detail",
      "file.ts: warning: oops",
      "file.ts: warning here",
      "some warning: later",
      "some warn: later",
    ]) {
      expect(classifySignalLine(line)).toBe("warning");
    }
  });

  test("classifies errors", () => {
    for (const line of [
      "error: bad",
      "fatal crash",
      "panic: oh no",
      "fail fast",
      "failed to compile",
      "fatal error occurred",
      "file.ts: error: bad",
      "error[E1234]: bad",
      "command exited with exit code 2",
      "process exit status 3",
      "file.ts has an error",
      "tests failed",
      "a failure happened",
      "Traceback (most recent call last)",
      "AssertionError: nope",
      "Exception thrown",
      "caused by: disk full",
      "cannot find module",
      "no such file or directory",
      "permission denied",
      "command not found",
      "fail ",
      "fail: reason",
      "err: something",
      "E   assert failed",
      "error: x",
    ]) {
      expect(classifySignalLine(line)).toBe("error");
    }
    expect(classifySignalLine("exit code 0")).toBe("none");
    expect(classifySignalLine("exit status: 0")).toBe("none");
    expect(classifySignalLine("all good here")).toBe("none");
  });
});

describe("sh output coverage: foldCompact", () => {
  test("folds build chatter and passing tests", () => {
    expect(foldCompact("")).toBe("");
    const chatter = Array.from({ length: 6 }, (_, i) => `Compiling x${i}`);
    expect(foldCompact(chatter.join("\n"))).toContain(
      "[folded 6 build/compile progress lines]",
    );
    expect(foldCompact(["Compiling a", "Compiling b"].join("\n"))).toBe(
      "Compiling a\nCompiling b",
    );
    const passing = Array.from({ length: 7 }, (_, i) => `PASS test ${i}`);
    expect(foldCompact(passing.join("\n"))).toContain(
      "[folded 7 passing test lines]",
    );
    expect(foldCompact(["PASS a", "PASS b"].join("\n"))).toBe("PASS a\nPASS b");
  });

  test("folds repeated lines", () => {
    expect(foldCompact("a\nb")).toBe("a\nb");
    expect(foldCompact("x\nx\ny")).toBe("x\nx\ny");
    expect(foldCompact("x\nx\nx\ny")).toBe("x\n... [repeated 2 more times]\ny");
  });
});

describe("sh output coverage: byte slicing", () => {
  test("utf8 helpers respect codepoint boundaries", () => {
    expect(utf8ByteLength("héllo")).toBe(6);
    expect(sliceUtf8Prefix("hello", 0)).toBe("");
    expect(sliceUtf8Prefix("hello", 10)).toBe("hello");
    expect(sliceUtf8Prefix("héllo", 2)).toBe("h");
    expect(sliceUtf8Suffix("hello", 0)).toBe("");
    expect(sliceUtf8Suffix("hello", 10)).toBe("hello");
    expect(sliceUtf8Suffix("héllo", 2)).toBe("lo");
  });

  test("saveOverflowFile writes a temp file", () => {
    const filePath = saveOverflowFile("payload");
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath, "utf8")).toBe("payload");
  });
});

describe("sh output coverage: formatting and capping", () => {
  test("timingFooter covers labels and flags", () => {
    expect(timingFooter(run())).toContain("built-in");
    expect(
      timingFooter(run({ usedExternal: true, usedBuiltin: false })),
    ).toContain("external");
    expect(
      timingFooter(run({ usedExternal: true, usedBuiltin: true })),
    ).toContain("mixed");
    expect(timingFooter(run({ webTag: "web · live" }))).toContain("web · live");
    expect(timingFooter(run({ reapedHelpers: 1 }))).toContain(
      "closed 1 background helper",
    );
    expect(timingFooter(run({ reapedHelpers: 3 }))).toContain(
      "closed 3 background helpers",
    );
    expect(timingFooter(run({ hint: "tip" }))).toContain("tip");
    expect(timingFooter(run({ timedOut: true }))).toContain("timed out");
    expect(timingFooter(run({ exitCode: 2 }))).toContain("exit 2");
  });

  test("formatRunOutput formats streams and stderr marker", () => {
    expect(
      formatRunOutput(run({ stdout: "out\n", stderr: "err\n" })),
    ).toContain("[stderr]");
    expect(formatRunOutput(run({ stdout: "only\n" }))).toContain("only");
    const errOnly = formatRunOutput(run({ stderr: "bad\n" }));
    expect(errOnly).toContain("bad");
    expect(errOnly).not.toContain("[stderr]");
  });

  test("capTextWithSpill returns small text and spills large text", () => {
    expect(capTextWithSpill("short", 100)).toEqual({ text: "short" });
    expect(capTextWithSpill("short", 0)).toEqual({ text: "short" });
    const big = Array.from(
      { length: 200 },
      (_, i) => `line number ${i} with content`,
    ).join("\n");
    const capped = capTextWithSpill(big, 400);
    expect(capped.spilledPath).toBeDefined();
    expect(capped.text).toContain("truncated");
    expect(capped.text).toContain("output capped at 400 B");
    expect(utf8ByteLength(capped.text)).toBeLessThanOrEqual(400);
  });

  test("formatCappedRun applies compaction", () => {
    const out = run({
      stdout: Array.from({ length: 8 }, () => "Compiling x").join("\n"),
    });
    expect(formatCappedRun(out, 100000, true)).toContain("[folded");
    expect(formatCappedRun(out, 100000, false)).toContain("Compiling x");
  });
});

describe("sh output coverage extras 2", () => {
  test("sliceUtf8Suffix advances past continuation bytes", () => {
    expect(sliceUtf8Suffix("héllo", 4)).toBe("llo");
  });

  test("capTextWithSpill returns the combined form when it fits", () => {
    const text = Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n");
    const capped = capTextWithSpill(text, 500);
    expect(capped.spilledPath).toBeDefined();
    expect(capped.text).toContain("output capped at 500 B");
    expect(capped.text).toContain("inspect with slice");
  });
});
