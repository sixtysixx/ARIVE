import { describe, expect, test } from "bun:test";
import { createSearchTools } from "../src/local/search.js";

describe("search coverage", () => {
  test("createSearchTools returns tools", () => {
    const tools = createSearchTools(10);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools[0].name).toBe("search_query");
  });

  test("search_query handler with no matches", async () => {
    const tools = createSearchTools(10);
    const tool = tools.find((t) => t.name === "search_query");
    if (!tool) throw new Error("search_query not found");
    const result = await tool.handler({
      pattern: "zzz_nonexistent_pattern_xyz",
      path: ".",
    });
    expect(result.content).toBeDefined();
  });
});

import type { ExecOptions, ExecResult } from "../src/core/exec.js";

function fakeRunner(
  lines: string[],
  result: Partial<ExecResult>,
): (cmd: string, args: string[], options?: ExecOptions) => Promise<ExecResult> {
  return async (_cmd, _args, options) => {
    for (const line of lines) {
      if (options?.onStdoutLine) {
        const keep = options.onStdoutLine(line);
        if (keep === false) break;
      }
    }
    return {
      code: 0,
      stdout: "",
      stderr: "",
      truncated: false,
      signal: null,
      outcome: "exited",
      ...result,
    } as ExecResult;
  };
}

function textOf(result: { content: unknown[] }): string {
  const block = result.content[0] as { type?: string; text?: string };
  return block.text ?? "";
}

describe("search coverage extras", () => {
  test("search_query handles fixed strings, glob, invalid JSON, and matches", async () => {
    const lines = [
      "",
      "not json",
      JSON.stringify({ type: "begin" }),
      JSON.stringify({
        type: "match",
        data: {
          path: { text: "src/a.ts" },
          line_number: 3,
          lines: { text: "const x = 1;" },
          submatches: [{ start: 6 }],
        },
      }),
    ];
    const runner = fakeRunner(lines, {});
    const tools = createSearchTools(10, runner);
    const tool = tools.find((t) => t.name === "search_query")!;
    const out = textOf(
      await tool.handler({
        pattern: "x",
        path: ".",
        glob: "*.ts",
        fixedStrings: true,
        maxResults: 5,
      }),
    );
    const parsed = JSON.parse(out);
    expect(parsed.count).toBe(1);
    expect(parsed.matches[0].line).toBe(3);
    expect(parsed.matches[0].column).toBe(7);
  });

  test("search_query marks truncation when cap is exceeded", async () => {
    const match = JSON.stringify({
      type: "match",
      data: { path: { text: "a.ts" }, line_number: 1, lines: { text: "x" } },
    });
    const runner = fakeRunner([match, match, match], {});
    const tools = createSearchTools(10, runner);
    const tool = tools.find((t) => t.name === "search_query")!;
    const parsed = JSON.parse(
      textOf(await tool.handler({ pattern: "x", maxResults: 1 })),
    );
    expect(parsed.truncated).toBe(true);
    expect(parsed.count).toBe(1);
  });

  test("search_query reports timeout, spawn error, signal, empty, and failure", async () => {
    const tool = (result: Partial<ExecResult>) =>
      createSearchTools(10, fakeRunner([], result)).find(
        (t) => t.name === "search_query",
      )!;

    expect(
      textOf(
        await tool({ outcome: "timeout", code: null }).handler({
          pattern: "x",
        }),
      ),
    ).toContain("timed out");
    expect(
      textOf(
        await tool({ outcome: "spawnError", code: null }).handler({
          pattern: "x",
        }),
      ),
    ).toContain("required for search_query");
    expect(
      textOf(
        await tool({ code: null, signal: "SIGKILL" }).handler({ pattern: "x" }),
      ),
    ).toContain("killed by SIGKILL");
    const empty = JSON.parse(
      textOf(await tool({ code: 1 }).handler({ pattern: "x" })),
    );
    expect(empty.count).toBe(0);
    expect(
      textOf(await tool({ code: 2, stderr: "boom" }).handler({ pattern: "x" })),
    ).toContain("ripgrep failed");
  });

  test("search_files lists files and handles error outcomes", async () => {
    const listing = createSearchTools(
      10,
      fakeRunner(["", "a.ts", "b.ts"], {}),
    ).find((t) => t.name === "search_files")!;
    const listed = JSON.parse(
      textOf(await listing.handler({ path: ".", glob: "*.ts", maxResults: 5 })),
    );
    expect(listed.count).toBe(2);

    const capped = createSearchTools(
      10,
      fakeRunner(["a.ts", "b.ts"], { outcome: "stopped" }),
    ).find((t) => t.name === "search_files")!;
    const cappedOut = JSON.parse(
      textOf(await capped.handler({ maxResults: 1 })),
    );
    expect(cappedOut.truncated).toBe(true);

    const tool = (result: Partial<ExecResult>) =>
      createSearchTools(10, fakeRunner([], result)).find(
        (t) => t.name === "search_files",
      )!;

    expect(
      textOf(await tool({ outcome: "timeout", code: null }).handler({})),
    ).toContain("timed out");
    expect(
      textOf(await tool({ outcome: "spawnError", code: null }).handler({})),
    ).toContain("required for search_files");
    expect(
      textOf(await tool({ code: null, signal: "SIGKILL" }).handler({})),
    ).toContain("killed by SIGKILL");
    expect(JSON.parse(textOf(await tool({ code: 1 }).handler({}))).count).toBe(
      0,
    );
    expect(
      textOf(await tool({ code: 2, stderr: "boom" }).handler({})),
    ).toContain("ripgrep failed");
  });
});
