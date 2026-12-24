import { describe, expect, test } from "bun:test";
import {
  asObject,
  errorResult,
  isTextBlock,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requireString,
  textResult,
  withSuggestions,
} from "../src/core/results.js";
import type { JsonObject } from "../src/core/results.js";
import type { Suggestion } from "../src/core/suggest.js";

describe("results coverage", () => {
  test("textResult wraps value", () => {
    const result = textResult({ hello: "world" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text block");
    expect(text.text).toContain("hello");
  });

  test("errorResult wraps message", () => {
    const result = errorResult("something went wrong");
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text block");
    expect(text.text).toContain("something went wrong");
    expect(result.isError).toBe(true);
  });

  test("errorResult with extra", () => {
    const result = errorResult("boom", { code: 42 });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text block");
    expect(text.text).toContain("boom");
    expect(text.text).toContain("42");
  });

  test("withSuggestions attaches suggestions in meta", () => {
    const base = textResult("ok");
    const suggestions: Suggestion[] = [
      { tool: "arive_guard", reason: "check" },
    ];
    const result = withSuggestions(base, suggestions);
    const meta = (result._meta ?? {}) as { arive?: { suggest?: Suggestion[] } };
    expect(meta.arive?.suggest).toEqual([
      { tool: "arive_guard", reason: "check" },
    ]);
  });

  test("isTextBlock narrows", () => {
    expect(isTextBlock({ type: "text", text: "hi" })).toBe(true);
    expect(isTextBlock({ type: "image", data: "x", mimeType: "x" })).toBe(
      false,
    );
    expect(isTextBlock(null)).toBe(false);
  });

  test("asObject returns empty object for non-record", () => {
    expect(asObject(null)).toEqual({});
    expect(asObject("string")).toEqual({});
    expect(asObject({ a: 1 })).toEqual({ a: 1 });
    const arr = [1, 2] as unknown as JsonObject;
    expect(asObject(arr)).toEqual(arr);
  });

  test("requireString throws when missing or empty", () => {
    expect(() => requireString({}, "name", "tool")).toThrow();
    expect(() => requireString({ name: "" }, "name", "tool")).toThrow();
    expect(requireString({ name: "x" }, "name", "tool")).toBe("x");
  });

  test("optionalString returns undefined when missing", () => {
    expect(optionalString({}, "name")).toBeUndefined();
    expect(optionalString({ name: "x" }, "name")).toBe("x");
  });

  test("optionalNumber returns undefined when missing", () => {
    expect(optionalNumber({}, "n")).toBeUndefined();
    expect(optionalNumber({ n: 5 }, "n")).toBe(5);
    expect(optionalNumber({ n: "not a number" }, "n")).toBeUndefined();
  });

  test("optionalBoolean returns undefined when missing", () => {
    expect(optionalBoolean({}, "b")).toBeUndefined();
    expect(optionalBoolean({ b: true }, "b")).toBe(true);
    expect(optionalBoolean({ b: "yes" }, "b")).toBeUndefined();
  });
});
