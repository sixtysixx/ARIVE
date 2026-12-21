import { describe, expect, test } from "bun:test";
import {
  DownstreamClient,
  downstreamEnvForPlatform,
} from "../src/core/mcp-client.js";
import type { DownstreamConfig } from "../src/core/config.js";

function makeConfig(
  overrides: Partial<DownstreamConfig> = {},
): DownstreamConfig {
  return {
    namespace: "think",
    enabled: true,
    command: "nonexistent-command-xyz",
    args: [],
    env: {},
    connectTimeoutMs: 10,
    callTimeoutMs: 10,
    compress: true,
    ...overrides,
  };
}

describe("mcp-client coverage", () => {
  test("DownstreamClient construct and status", () => {
    const c = new DownstreamClient(makeConfig());
    expect(c.namespace).toBe("think");
    expect(c.enabled).toBe(true);
    expect(c.compress).toBe(true);
    const status = c.status();
    expect(status.namespace).toBe("think");
    expect(status.command).toContain("nonexistent-command-xyz");
  });

  test("listTools on disabled namespace throws", async () => {
    const c = new DownstreamClient(makeConfig({ enabled: false }));
    await expect(c.listTools()).rejects.toThrow();
  });

  test("callTool on disabled namespace throws", async () => {
    const c = new DownstreamClient(makeConfig({ enabled: false }));
    await expect(c.callTool("tool", {})).rejects.toThrow();
  });

  test("close on unconnected client resolves", async () => {
    const c = new DownstreamClient(makeConfig());
    await c.close();
    expect(c.status().closed).toBe(true);
  });

  test("setCloseHandler", () => {
    const c = new DownstreamClient(makeConfig());
    c.setCloseHandler(() => {});
    expect(c.status().connected).toBe(false);
  });
});

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

type PrivateClient = {
  client?: unknown;
  tools?: unknown;
  invoke: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
};

describe("mcp-client coverage extras", () => {
  test("listTools timeout reports a timeout message", async () => {
    const c = new DownstreamClient(makeConfig());
    (c as unknown as PrivateClient).client = {
      listTools: async () => {
        throw new McpError(ErrorCode.RequestTimeout, "timed out");
      },
      close: async () => {},
    };
    await expect(c.listTools(true)).rejects.toThrow(/tools\/list timed out/);
  });

  test("listTools during close reports closed-during-list", async () => {
    const c = new DownstreamClient(makeConfig());
    let self: DownstreamClient = c;
    (c as unknown as PrivateClient).client = {
      listTools: async () => {
        await self.close();
        return { tools: [] };
      },
      close: async () => {},
    };
    await expect(c.listTools(true)).rejects.toThrow(
      /closed during tools\/list/,
    );
    self = c;
  });

  test("teardown tolerates a throwing client.close", async () => {
    const c = new DownstreamClient(makeConfig());
    (c as unknown as PrivateClient).client = {
      close: async () => {
        throw new Error("already dead");
      },
    };
    await c.close();
    expect(c.status().closed).toBe(true);
  });

  test("invoke without a client reports not connected", async () => {
    const c = new DownstreamClient(makeConfig());
    await expect(
      (c as unknown as PrivateClient).invoke("tool", {}),
    ).rejects.toThrow(/is not connected/);
  });

  test("connect handshake failure tolerates a throwing close", async () => {
    const origConnect = Client.prototype.connect;
    const origClose = Client.prototype.close;
    Client.prototype.connect = async () => {
      throw new Error("boom");
    };
    Client.prototype.close = async () => {
      throw new Error("close failed");
    };
    try {
      const c = new DownstreamClient(makeConfig());
      await expect(c.listTools()).rejects.toThrow(/Failed to start downstream/);
    } finally {
      Client.prototype.connect = origConnect;
      Client.prototype.close = origClose;
    }
  });

  test("close during startup rejects and tolerates throwing close", async () => {
    const origConnect = Client.prototype.connect;
    const origClose = Client.prototype.close;
    let release: (() => void) | undefined;
    Client.prototype.connect = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }) as unknown as ReturnType<typeof Client.prototype.connect>;
    Client.prototype.close = async () => {
      throw new Error("close failed");
    };
    try {
      const c = new DownstreamClient(makeConfig());
      const pending = c.listTools();
      await c.close();
      release?.();
      await expect(pending).rejects.toThrow(/closed during startup/);
    } finally {
      Client.prototype.connect = origConnect;
      Client.prototype.close = origClose;
    }
  });
});

describe("downstream stderr logging", () => {
  test("logs stderr lines from a downstream process", async () => {
    const c = new DownstreamClient(
      makeConfig({
        command: process.execPath,
        args: [
          "-e",
          "process.stderr.write('downstream-stderr-line\\n'); setTimeout(() => {}, 1000)",
        ],
        connectTimeoutMs: 200,
        callTimeoutMs: 200,
      }),
    );
    await expect(c.listTools()).rejects.toThrow();
    await c.close();
  });
});

describe("downstreamEnvForPlatform", () => {
  test("sets PATHEXT on win32 with env override or default", () => {
    expect(downstreamEnvForPlatform("win32", { PATHEXT: ".EXE" }).PATHEXT).toBe(
      ".EXE",
    );
    const fallback = downstreamEnvForPlatform("win32", {}).PATHEXT;
    expect(fallback).toContain(".CMD");
    expect(fallback).toContain(".EXE");
  });

  test("leaves non-win32 environments alone", () => {
    expect(downstreamEnvForPlatform("linux", {}).PATHEXT).toBeUndefined();
  });
});
