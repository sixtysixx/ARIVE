import { describe, expect, test } from "bun:test";
import { LspClient } from "../src/local/lsp/client.js";

describe("lsp client coverage", () => {
  test("LspClient construct and exit", async () => {
    const client = new LspClient(
      process.execPath,
      ["-e", "process.exit(0)"],
      process.cwd(),
    );
    expect(client.isDiagnosticsReceived("file:///x")).toBe(false);
    expect(client.stderrText).toBe("");
    await new Promise<void>((resolve) => {
      client.onExit(() => resolve());
    });
    expect(client.isAlive()).toBe(false);
  });

  test("LspClient kill", () => {
    const client = new LspClient(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      process.cwd(),
    );
    client.kill();
    expect(client.isAlive()).toBe(false);
  });
});

import * as path from "node:path";

const fixture = path.resolve(import.meta.dir, "fixtures", "fake_lsp.ts");

function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return fn().finally(() => {
    for (const key of Object.keys(vars)) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

describe("lsp client coverage extras", () => {
  test("handles junk frames, applyEdit requests, and initialize", async () => {
    await withEnv(
      { FAKE_LSP_JUNK: "1", FAKE_LSP_APPLY_EDIT: "1" },
      async () => {
        const client = new LspClient(
          process.execPath,
          [fixture],
          process.cwd(),
        );
        const result = await client.initialize("file:///tmp");
        expect(result.capabilities).toBeDefined();
        await client.shutdownAndExit();
      },
    );
  });

  test("rejects on LSP error responses", async () => {
    await withEnv({ FAKE_LSP_SYMBOL_ERROR: "1" }, async () => {
      const client = new LspClient(process.execPath, [fixture], process.cwd());
      await client.initialize("file:///tmp");
      const message = await client
        .request("textDocument/documentSymbol", {
          textDocument: { uri: "file:///x" },
        })
        .then(
          () => "resolved",
          (error: Error) => error.message,
        );
      expect(message).toContain("LSP error -32000");
      await client.shutdownAndExit();
    });
  });

  test("request rejects after the server is dead", async () => {
    const client = new LspClient(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      process.cwd(),
    );
    client.kill();
    const message = await client.request("anything").then(
      () => "resolved",
      (error: Error) => error.message,
    );
    expect(message).toContain("language server is not running");
  });

  test("request times out when the server never answers", async () => {
    await withEnv({}, async () => {
      const client = new LspClient(process.execPath, [fixture], process.cwd());
      await client.initialize("file:///tmp");
      const message = await client.request("never/answer", undefined, 30).then(
        () => "resolved",
        (error: Error) => error.message,
      );
      expect(message).toContain("timed out after 30ms");
      await client.shutdownAndExit();
    });
  });

  test("write failures reject requests and are swallowed by notify", async () => {
    const client = new LspClient(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      process.cwd(),
    );
    const fakeProc = {
      stdin: {
        write() {
          throw new Error("EPIPE");
        },
      },
      exitCode: null,
      killed: false,
      kill() {
        throw new Error("already gone");
      },
    };
    (client as unknown as { proc: unknown }).proc = fakeProc;
    const message = await client.request("anything").then(
      () => "resolved",
      (error: Error) => error.message,
    );
    expect(message).toContain("EPIPE");
    expect(() => client.notify("anything")).not.toThrow();
    // shutdownAndExit tolerates a throwing kill.
    await expect(client.shutdownAndExit()).resolves.toBeUndefined();
    expect(() => client.kill()).not.toThrow();
  });
});
