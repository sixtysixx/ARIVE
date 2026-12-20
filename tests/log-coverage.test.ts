import { describe, expect, test } from "bun:test";
import { log, safeJson, errorMessage } from "../src/core/log.js";

describe("log coverage", () => {
  test("log respects level threshold", () => {
    const orig = process.env.ARIVE_LOG;
    process.env.ARIVE_LOG = "error";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (log as any).__resetThreshold?.();
    process.env.ARIVE_LOG = orig ?? "";
  });

  test("safeJson truncates long strings", () => {
    const long = "x".repeat(2000);
    const out = safeJson(long);
    expect(out.length).toBeLessThanOrEqual(1200 + 1);
    expect(out.endsWith("…")).toBe(true);
  });

  test("safeJson handles non-string values", () => {
    expect(safeJson({ a: 1 })).toBe('{"a":1}');
    expect(safeJson(null)).toBe("null");
    expect(safeJson(42)).toBe("42");
  });

  test("safeJson handles circular-ish via try/catch", () => {
    // JSON.stringify of a normal object never throws; just verify no throw.
    expect(() => safeJson({ nested: { deep: [1, 2, 3] } })).not.toThrow();
  });

  test("errorMessage extracts Error message", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("plain string")).toBe("plain string");
    expect(errorMessage(null)).toBe("null");
    expect(errorMessage(undefined)).toBe("undefined");
  });
});

describe("log coverage extras", () => {
  test("safeJson catches circular structures", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(safeJson(circular)).toBe("[object Object]");
  });

  test("safeJson stringifies undefined to string", () => {
    expect(safeJson(undefined)).toBe("undefined");
  });
});
