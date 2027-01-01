import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  createGateway,
  handleCli,
  installSignalHandlers,
  main,
  matchTemplate,
  readArgs,
  startGateway,
  type CliAction,
} from "../src/index.js";
import { defaultConfig } from "../src/core/config.js";
import { VERSION } from "../src/core/version.js";
import {
  compareChangelog,
  formatChangelogDiff,
  readStoredUpdateVersion,
  writeStoredUpdateVersion,
} from "../src/cli/changelog.js";
import type { AriveConfig } from "../src/core/config.js";
import { ContextCompressor } from "../src/core/compressor.js";
import { MemoryStore } from "../src/local/memory.js";
import { RagStore } from "../src/local/rag/store.js";
import { lspManager } from "../src/local/lsp/manager.js";

function tempDir(prefix = "arive-index-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function testConfig(dir: string): AriveConfig {
  const config = defaultConfig();
  config.memory.dbPath = path.join(dir, "memory.db");
  config.rag.dbPath = path.join(dir, "rag.db");
  config.downstreams = config.downstreams.map((d) => ({
    ...d,
    enabled: false,
  }));
  config.hooks.docs = [];
  return config;
}

type Handler = (request: unknown, extra?: unknown) => Promise<unknown>;

function handlersOf(server: unknown): Map<string, Handler> {
  return (
    server as {
      _requestHandlers: Map<string, Handler>;
    }
  )._requestHandlers;
}

function textOf(result: unknown): string {
  const r = result as CallToolResult;
  const block = r.content[0] as { type?: string; text?: string };
  return block.text ?? "";
}

describe("index coverage: readArgs", () => {
  test("parses help, install, uninstall, hook, doctor, and update", () => {
    expect(readArgs(["--help"]).kind).toBe("help");
    expect(readArgs(["-h"]).kind).toBe("help");
    expect(readArgs(["help"]).kind).toBe("help");
    expect(
      readArgs([
        "install",
        "--dry-run",
        "--with-rules",
        "--no-hooks",
        "--root",
        "x",
      ]).kind,
    ).toBe("install");
    const install = readArgs([
      "install",
      "--dry-run",
      "--with-rules",
      "--no-hooks",
      "--root",
      "x",
    ]);
    if (install.kind !== "install") throw new Error("expected install");
    expect(install.root).toBe("x");
    expect(install.withRules).toBe(true);
    expect(install.noHooks).toBe(true);
    expect(readArgs(["uninstall", "--dry-run"]).kind).toBe("uninstall");
    expect(readArgs(["hook", "claude-code"]).kind).toBe("hook");
    expect(readArgs(["doctor"]).kind).toBe("doctor");
    const upd = readArgs(["update", "--dry-run", "--master"]);
    if (upd.kind !== "update") throw new Error("expected update");
    expect(upd.branch).toBe("master");
    expect(readArgs(["update", "--beta"]).kind).toBe("update");
    expect(readArgs(["update", "--branch", "dev"]).kind).toBe("update");
    expect(readArgs(["update", "-b", "dev"]).kind).toBe("update");
  });

  test("parses lsp doctor and install with flags", () => {
    const doc = readArgs(["lsp", "doctor"]);
    if (doc.kind !== "lsp") throw new Error("expected lsp");
    expect(doc.action).toBe("doctor");
    expect(doc.languages).toEqual([]);
    expect(doc.all).toBe(false);

    const inst = readArgs(["lsp", "install", "--all", "go", "rust"]);
    if (inst.kind !== "lsp") throw new Error("expected lsp");
    expect(inst.action).toBe("install");
    expect(inst.all).toBe(true);
    expect(inst.languages).toEqual(["go", "rust"]);

    // Bare `arive lsp` defaults to the read-only doctor action.
    const bare = readArgs(["lsp"]);
    if (bare.kind !== "lsp") throw new Error("expected lsp");
    expect(bare.action).toBe("doctor");
  });

  test("parses mcp flags and missing config path", () => {
    expect(readArgs([]).kind).toBe("mcp");
    const config = readArgs(["--config", "path.json", "--verbose"]);
    if (config.kind !== "mcp") throw new Error("expected mcp");
    expect(config.configPath).toBe("path.json");
    expect(config.verbose).toBe(true);
    const short = readArgs(["-c", "p.json", "-v"]);
    if (short.kind !== "mcp") throw new Error("expected mcp");
    expect(short.configPath).toBe("p.json");
    expect(short.verbose).toBe(true);
    const missing = readArgs(["--config"]);
    if (missing.kind !== "mcp") throw new Error("expected mcp");
    expect(missing.error).toContain("--config requires a path");
  });
});

describe("index coverage: matchTemplate", () => {
  test("matches single and multiple params and rejects misses", () => {
    expect(
      matchTemplate("arive://status/{namespace}", "arive://status/think"),
    ).toEqual({
      namespace: "think",
    });
    expect(matchTemplate("arive://{a}/{b}", "arive://x/y")).toEqual({
      a: "x",
      b: "y",
    });
    expect(
      matchTemplate("arive://status/{namespace}", "arive://other/think"),
    ).toBeNull();
  });
});

describe("index coverage: handleCli", () => {
  test("handles help, install, uninstall, doctor, and update", async () => {
    const writes: string[] = [];
    const io = {
      write: (text: string) => writes.push(text),
      readStdin: async () => "",
    };
    expect(await handleCli({ kind: "help" }, io)).toBe(true);
    expect(writes.join("")).toContain("Usage:");
    expect(writes.join("")).toContain("Hook hosts:");
    expect(writes.join("")).toContain("freebuff");

    const dir = tempDir();
    const homes = {
      userProfile: dir,
      appData: path.join(dir, "Roaming"),
      localAppData: path.join(dir, "Local"),
      xdgConfig: path.join(dir, ".config"),
      piAgentHome: path.join(dir, ".pi", "agent"),
    };
    expect(
      await handleCli(
        { kind: "install", dryRun: true, withRules: false, noHooks: false },
        {
          ...io,
          homes,
        },
      ),
    ).toBe(true);
    expect(
      await handleCli({ kind: "uninstall", dryRun: true }, { ...io, homes }),
    ).toBe(true);
    expect(await handleCli({ kind: "doctor" }, io)).toBe(true);
    expect(writes.join("")).toContain("arive doctor");
    expect(await handleCli({ kind: "update", dryRun: true }, io)).toBe(true);
  });

  test("handles lsp doctor and install", async () => {
    const writes: string[] = [];
    const io = {
      write: (text: string) => writes.push(text),
      readStdin: async () => "",
    };
    expect(
      await handleCli(
        { kind: "lsp", action: "doctor", languages: [], all: false },
        io,
      ),
    ).toBe(true);
    expect(writes.join("")).toContain("arive lsp doctor");

    writes.length = 0;
    // An unknown language has no server, so nothing is actually installed.
    expect(
      await handleCli(
        {
          kind: "lsp",
          action: "install",
          languages: ["definitely-not-a-language"],
          all: false,
        },
        io,
      ),
    ).toBe(true);
    expect(writes.join("")).toContain("arive lsp install");
  });

  test("handles hook invocations and rejects unknown hosts", async () => {
    const writes: string[] = [];
    const io = {
      write: (text: string) => writes.push(text),
      readStdin: async () =>
        JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } }),
    };
    expect(await handleCli({ kind: "hook", host: "claude-code" }, io)).toBe(
      true,
    );
    expect(writes.join("")).toContain("Blocked by arive hook");

    const writes2: string[] = [];
    const io2 = {
      write: (text: string) => writes2.push(text),
      readStdin: async () =>
        JSON.stringify({
          toolCall: { name: "run_command", args: { CommandLine: "ls" } },
        }),
    };
    await handleCli({ kind: "hook", host: "agy" }, io2);
    expect(writes2.join("")).toContain("deny");

    await expect(
      handleCli({ kind: "hook", host: "unknown-host" }, io),
    ).rejects.toThrow(/Unsupported hook host/);

    const origIsTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    try {
      const ttyWrites: string[] = [];
      await handleCli(
        { kind: "hook", host: "agy" },
        {
          write: (text: string) => ttyWrites.push(text),
          readStdin: async () =>
            JSON.stringify({
              toolCall: { name: "run_command", args: { CommandLine: "ls" } },
            }),
        },
      );
      expect(ttyWrites.join("")).toContain(
        "Blocked by arive hook (antigravity)",
      );

      ttyWrites.length = 0;
      await handleCli(
        { kind: "hook", host: "freebuff" },
        {
          write: (text: string) => ttyWrites.push(text),
          readStdin: async () =>
            JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } }),
        },
      );
      expect(ttyWrites.join("")).toContain("Blocked by arive hook (freebuff)");

      ttyWrites.length = 0;
      await handleCli(
        { kind: "hook", host: "hermes" },
        {
          write: (text: string) => ttyWrites.push(text),
          readStdin: async () =>
            JSON.stringify({ tool_name: "bash", tool_input: { command: "ls" } }),
        },
      );
      expect(ttyWrites.join("")).toContain("Blocked by arive hook (hermes)");

      ttyWrites.length = 0;
      await handleCli(
        { kind: "hook", host: "claude-code" },
        { write: (text: string) => ttyWrites.push(text), readStdin: async () => "" },
      );
      expect(ttyWrites.join("")).toBe("arive hook (claude-code): allowed\n");
    } finally {
      if (origIsTty) {
        Object.defineProperty(process.stdout, "isTTY", origIsTty);
      } else {
        delete (process.stdout as { isTTY?: boolean }).isTTY;
      }
    }

    // Non-CLI action returns false.
    expect(await handleCli({ kind: "mcp", verbose: false }, io)).toBe(false);
  });
});

describe("index coverage: gateway wiring", () => {
  test("serves tools, resources, and prompts through request handlers", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    const gateway = createGateway(config);
    const handlers = handlersOf(gateway.server);

    const toolsList = (await handlers.get("tools/list")!({
      method: "tools/list",
      params: {},
    })) as { tools: Array<{ name: string }> };
    expect(toolsList.tools.some((t) => t.name === "arive_status")).toBe(true);
    expect(toolsList.tools.some((t) => t.name === "arive_capabilities")).toBe(
      true,
    );

    const status = (await handlers.get("tools/call")!({
      method: "tools/call",
      params: { name: "arive_status", arguments: {} },
    })) as CallToolResult;
    expect(textOf(status)).toContain("namespaces");

    const unknown = (await handlers.get("tools/call")!({
      method: "tools/call",
      params: { name: "does_not_exist", arguments: {} },
    })) as CallToolResult;
    expect(unknown.isError).toBe(true);

    const resources = (await handlers.get("resources/list")!({
      method: "resources/list",
      params: {},
    })) as { resources: Array<{ uri: string }> };
    expect(resources.resources.length).toBeGreaterThan(0);

    const templates = (await handlers.get("resources/templates/list")!({
      method: "resources/templates/list",
      params: {},
    })) as { resourceTemplates: Array<{ uriTemplate: string }> };
    expect(templates.resourceTemplates.length).toBeGreaterThan(0);

    const read = (await handlers.get("resources/read")!({
      method: "resources/read",
      params: { uri: "arive://capabilities" },
    })) as { contents: Array<{ text: string }> };
    expect(read.contents[0].text.length).toBeGreaterThan(0);

    const readTemplate = (await handlers.get("resources/read")!({
      method: "resources/read",
      params: { uri: "arive://status/think" },
    })) as { contents: Array<{ text: string }> };
    expect(readTemplate.contents[0].text).toContain("think");

    await expect(
      handlers.get("resources/read")!({
        method: "resources/read",
        params: { uri: "arive://unknown" },
      }),
    ).rejects.toThrow(/Unknown resource/);

    const prompts = (await handlers.get("prompts/list")!({
      method: "prompts/list",
      params: {},
    })) as { prompts: Array<{ name: string }> };
    expect(prompts.prompts.length).toBeGreaterThan(0);

    const prompt = (await handlers.get("prompts/get")!({
      method: "prompts/get",
      params: { name: "arive-status", arguments: {} },
    })) as { messages: unknown[] };
    expect(prompt.messages.length).toBeGreaterThan(0);

    await expect(
      handlers.get("prompts/get")!({
        method: "prompts/get",
        params: { name: "nope", arguments: {} },
      }),
    ).rejects.toThrow(/Unknown prompt/);

    await gateway.shutdown("test");
  });

  test("blocks calls with configured guards and suggests capabilities", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    config.hooks.guards = [
      {
        id: "block-secret",
        scope: "args",
        action: "block",
        condition: "forbidden-token",
        guidance: "do not pass forbidden-token",
      },
    ];
    const gateway = createGateway(config);
    const handlers = handlersOf(gateway.server);
    const blocked = (await handlers.get("tools/call")!({
      method: "tools/call",
      params: {
        name: "arive_status",
        arguments: { leak: "forbidden-token" },
      },
    })) as CallToolResult;
    expect(blocked.isError).toBe(true);
    const meta = (blocked as { _meta?: { arive?: { suggest?: unknown[] } } })
      ._meta;
    expect(meta?.arive?.suggest?.length).toBeGreaterThan(0);
    await gateway.shutdown("test");
  });

  test("errors from tool dispatch become error results with suggestions", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    const gateway = createGateway(config);
    const handlers = handlersOf(gateway.server);
    const original = gateway.registry.callTool.bind(gateway.registry);
    gateway.registry.callTool = async () => {
      throw new Error("dispatch exploded");
    };
    const result = (await handlers.get("tools/call")!({
      method: "tools/call",
      params: { name: "arive_status", arguments: {} },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("dispatch exploded");
    gateway.registry.callTool = original;
    await gateway.shutdown("test");
  });

  test("dispatches pipeline tools through gateway role resolution", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    const gateway = createGateway(config);
    const handlers = handlersOf(gateway.server);
    const result = (await handlers.get("tools/call")!({
      method: "tools/call",
      params: {
        name: "arive_reasoned_debug",
        arguments: { symptom: "pipeline wiring" },
      },
    })) as CallToolResult;
    expect(result.isError).toBeUndefined();
    const payload = JSON.parse(textOf(result)) as {
      ok: boolean;
      steps: Array<{ step: string; status: string }>;
    };
    expect(payload.ok).toBe(false);
    expect(payload.steps.some((step) => step.step === "dap_launch")).toBe(true);
    await gateway.shutdown("test");
  });

  test("compression applies only to compressible tools when enabled", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    config.compression.enabled = false;
    const gateway = createGateway(config);
    const result: CallToolResult = {
      content: [{ type: "text", text: "x".repeat(1000) }],
    };
    expect(gateway.applyCompression("search_query", result)).toBe(result);
    await gateway.shutdown("test");

    const config2 = testConfig(dir);
    config2.compression.enabled = true;
    config2.compression.thresholdTokens = 5;
    const gateway2 = createGateway(config2);
    const compressed = gateway2.applyCompression("search_query", result);
    expect(textOf(compressed)).toContain("ctx:");
    // Non-compressible namespaces stay readable.
    expect(gateway2.applyCompression("sh_run", result)).toBe(result);
    await gateway2.shutdown("test");
  });

  test("shutdown is idempotent, blocks late calls, and tolerates cleanup errors", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    const gateway = createGateway(config);
    const handlers = handlersOf(gateway.server);
    const first = gateway.shutdown("first");
    const second = gateway.shutdown("second");
    expect(second).toBe(first);
    await first;
    const late = (await handlers.get("tools/call")!({
      method: "tools/call",
      params: { name: "arive_status", arguments: {} },
    })) as CallToolResult;
    expect(late.isError).toBe(true);
    expect(textOf(late)).toContain("shutting down");
    const listDuringShutdown = (await handlers.get("tools/list")!({
      method: "tools/list",
      params: {},
    })) as { tools: unknown[] };
    expect(listDuringShutdown.tools.length).toBeGreaterThan(0);

    // Cleanup failures are logged, not thrown.
    const config2 = testConfig(dir);
    const gateway2 = createGateway(config2);
    const origFlush = ContextCompressor.prototype.flush;
    const origMemoryClose = MemoryStore.prototype.close;
    const origRagClose = RagStore.prototype.close;
    const origShutdownAll = lspManager.shutdownAll;
    ContextCompressor.prototype.flush = async () => {
      throw new Error("flush boom");
    };
    MemoryStore.prototype.close = () => {
      throw new Error("memory boom");
    };
    RagStore.prototype.close = () => {
      throw new Error("rag boom");
    };
    lspManager.shutdownAll = async () => {
      throw new Error("lsp boom");
    };
    try {
      await expect(gateway2.shutdown("test")).resolves.toBeUndefined();
    } finally {
      ContextCompressor.prototype.flush = origFlush;
      MemoryStore.prototype.close = origMemoryClose;
      RagStore.prototype.close = origRagClose;
      lspManager.shutdownAll = origShutdownAll;
    }
  });

  test("in-flight calls are drained or abandoned during shutdown", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    const gateway = createGateway(config);
    const handlers = handlersOf(gateway.server);
    let rejectCall: ((err: Error) => void) | undefined;
    gateway.registry.callTool = () =>
      new Promise<CallToolResult>((_resolve, reject) => {
        rejectCall = reject;
      });
    const callPromise = handlers.get("tools/call")!({
      method: "tools/call",
      params: { name: "arive_status", arguments: {} },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const origNow = Date.now;
    let offset = 0;
    Date.now = () => origNow() + (offset += 10_000);
    try {
      await gateway.shutdown("drain");
    } finally {
      Date.now = origNow;
    }
    rejectCall?.(new Error("late failure"));
    const result = (await callPromise) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("shutting down");
  });
});

describe("index coverage: signals, startGateway, and main", () => {
  test("installSignalHandlers registers and removes handlers", async () => {
    const dir = tempDir();
    const gateway = createGateway(testConfig(dir));
    const cleanup = installSignalHandlers(gateway);
    const exitCalls: number[] = [];
    const origExit = process.exit;
    process.exit = ((code?: number) => {
      exitCalls.push(code ?? 0);
      return undefined as never;
    }) as typeof process.exit;
    try {
      process.emit("SIGINT", "SIGINT");
      process.emit("SIGTERM", "SIGTERM");
      process.emit(
        "unhandledRejection",
        new Error("rejected"),
        Promise.resolve(),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(exitCalls.length).toBeGreaterThanOrEqual(2);
    } finally {
      process.exit = origExit;
      cleanup();
    }
    await gateway.shutdown("test");
  });

  test("startGateway connects a transport and logs readiness", async () => {
    const dir = tempDir();
    const config = testConfig(dir);
    const sent: unknown[] = [];
    const fakeTransport = {
      start: async () => {},
      close: async () => {},
      send: async (msg: unknown) => {
        sent.push(msg);
      },
      onclose: undefined,
      onerror: undefined,
      onmessage: undefined,
    };
    const gateway = await startGateway(
      config,
      fakeTransport as unknown as StdioServerTransport,
    );
    expect(gateway.server).toBeDefined();
    await gateway.shutdown("test");
  });

  test("main handles help and config errors", async () => {
    const origArgv = process.argv;
    const origCwd = process.cwd;
    try {
      process.argv = ["bun", "index.ts", "--help"];
      await main();

      process.argv = ["bun", "index.ts", "--config"];
      await expect(main()).rejects.toThrow(/--config requires a path/);

      const dir = tempDir();
      const config = testConfig(dir);
      const configFile = path.join(dir, "arive.config.json");
      fs.writeFileSync(
        configFile,
        JSON.stringify({
          memory: { dbPath: path.join(dir, "m.db") },
          rag: { dbPath: path.join(dir, "r.db") },
          downstreams: defaultConfig().downstreams.map((d) => ({
            namespace: d.namespace,
            enabled: false,
          })),
          hooks: { docs: [] },
        }),
      );
      const origStart = StdioServerTransport.prototype.start;
      StdioServerTransport.prototype.start = async () => {};
      const origStderrWrite = process.stderr.write.bind(process.stderr);
      let stderr = "";
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderr += chunk;
        return true;
      }) as typeof process.stderr.write;
      try {
        process.argv = ["bun", "index.ts", "--config", configFile];
        await main();

        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({ name: "arive-mcp", version: "4.5.6" }),
        );
        fs.writeFileSync(
          path.join(dir, "CHANGELOG.md"),
          "# Changelog\n\n## 4.5.6 - x\n\n### Added\n\n- New thing\n",
        );
        // Seed a previous stored version so main() detects a change and records the new one.
        writeStoredUpdateVersion("3.5.1", dir);
        process.cwd = () => dir;
        process.argv = ["bun", "index.ts", "--config", configFile];
        await main();
        expect(readStoredUpdateVersion(dir)).toBe("4.5.6");
        expect(stderr).toContain("Update available: 4.5.6");

        // When stored matches VERSION, main() checks the changelog directly.
        writeStoredUpdateVersion(VERSION, dir);
        stderr = "";
        await main();
        expect(stderr).toContain("Update available: 4.5.6");
      } finally {
        process.stderr.write = origStderrWrite;
        StdioServerTransport.prototype.start = origStart;
        process.cwd = origCwd;
      }
    } finally {
      process.argv = origArgv;
    }
  });
});

import { readStdinText, runMain } from "../src/index.js";
import type { LocalTool } from "../src/core/results.js";

describe("index coverage extras", () => {
  test("compareChangelog resolves package root from installed location", async () => {
    const dir = tempDir();
    const origCwd = process.cwd;
    process.cwd = () => dir;
    try {
      const diff = compareChangelog();
      expect(diff).toBeDefined();
      writeStoredUpdateVersion("1.2.3");
      expect(fs.existsSync(path.join(dir, ".arive", "update-version"))).toBe(
        false,
      );
    } finally {
      process.cwd = origCwd;
    }
  });
});

test("reads the status resource and logs list_changed failures", async () => {
  const dir = tempDir();
  const gateway = createGateway(testConfig(dir));
  const handlers = handlersOf(gateway.server);
  const status = (await handlers.get("resources/read")!({
    method: "resources/read",
    params: { uri: "arive://status" },
  })) as { contents: Array<{ text: string }> };
  expect(status.contents[0].text).toContain("namespaces");

  (
    gateway.server as unknown as {
      sendToolListChanged: () => Promise<void>;
    }
  ).sendToolListChanged = async () => {
    throw new Error("notify boom");
  };
  const extra: LocalTool = {
    name: "arive_extra",
    description: "extra",
    inputSchema: { type: "object", properties: {} },
    suggest: { useWhen: "extra" },
    handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
  };
  expect(() => gateway.registry.registerLocal(extra)).not.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 10));
  await gateway.shutdown("test");
});

test("shutdown drain sleeps while calls are in flight", async () => {
  const dir = tempDir();
  const gateway = createGateway(testConfig(dir));
  const handlers = handlersOf(gateway.server);
  let rejectCall: ((err: Error) => void) | undefined;
  gateway.registry.callTool = () =>
    new Promise<CallToolResult>((_resolve, reject) => {
      rejectCall = reject;
    });
  const callPromise = handlers.get("tools/call")!({
    method: "tools/call",
    params: { name: "arive_status", arguments: {} },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const origNow = Date.now;
  let offset = 0;
  Date.now = () => origNow() + (offset += 1000);
  try {
    await gateway.shutdown("drain");
  } finally {
    Date.now = origNow;
  }
  rejectCall?.(new Error("late"));
  const result = (await callPromise) as CallToolResult;
  expect(result.isError).toBe(true);
});

test("startGateway logs disabled compression", async () => {
  const dir = tempDir();
  const config = testConfig(dir);
  config.compression.enabled = false;
  const fakeTransport = {
    start: async () => {},
    close: async () => {},
    send: async () => {},
    onclose: undefined,
    onerror: undefined,
    onmessage: undefined,
  };
  const gateway = await startGateway(
    config,
    fakeTransport as unknown as StdioServerTransport,
  );
  await gateway.shutdown("test");
});

test("readStdinText concatenates stream chunks", async () => {
  async function* chunks(): AsyncIterable<Buffer> {
    yield Buffer.from("hello ");
    yield Buffer.from("world");
  }
  expect(await readStdinText(chunks())).toBe("hello world");
});

test("readStdinText stops waiting when stdin stays open", async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* stuck(): AsyncIterable<Buffer> {
    yield Buffer.from("partial");
    await gate;
  }
  expect(await readStdinText(stuck(), 5)).toBe("partial");
  release?.();
});

test("readStdinText tolerates streams without a return method", async () => {
  const stream = {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<unknown>>(() => {}),
      };
    },
  } as unknown as AsyncIterable<unknown>;
  expect(await readStdinText(stream, 1)).toBe("");
});

test("readStdinText destroys a closable stream after the timeout", async () => {
  let destroyed = false;
  const stream = {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<unknown>>(() => {}),
      };
    },
    destroy: () => {
      destroyed = true;
    },
  } as unknown as AsyncIterable<unknown>;
  expect(await readStdinText(stream, 1)).toBe("");
  expect(destroyed).toBe(true);
});

test("runMain reports fatal errors and exits", async () => {
  const origArgv = process.argv;
  const origExit = process.exit;
  const exits: number[] = [];
  process.exit = ((code?: number) => {
    exits.push(code ?? 0);
    return undefined as never;
  }) as typeof process.exit;
  try {
    process.argv = ["bun", "index.ts", "--config"];
    runMain();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(exits).toContain(1);
  } finally {
    process.exit = origExit;
    process.argv = origArgv;
  }
});
