import { describe, expect, test } from "bun:test";
import * as types from "../src/local/lsp/types.js";

describe("lsp types module load", () => {
  test("types module is importable at runtime", () => {
    expect(types).toBeDefined();
  });
});
