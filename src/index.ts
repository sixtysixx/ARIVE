#!/usr/bin/env bun
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ContextCompressor } from "./core/compressor.js";
import { buildInstructions, namespaceOfTool } from "./core/catalog.js";
import { loadConfig } from "./core/config.js";
import { blockedResult, HookEngine } from "./core/hooks.js";
import { errorMessage, log } from "./core/log.js";
import { DownstreamClient } from "./core/mcp-client.js";
import { ToolRegistry } from "./core/registry.js";
import {
  asObject,
  errorResult,
  textResult,
  type LocalTool,
} from "./core/results.js";
import { createLocalTools } from "./local/index.js";
import { createCapabilityTool } from "./local/capabilities.js";
import { buildResources } from "./local/resources.js";
import { PROMPTS } from "./local/prompts.js";
import { listSkillSummaries } from "./local/skills.js";
import { MemoryStore } from "./local/memory.js";
import { RagStore } from "./local/rag/store.js";
import { shutdownShTools } from "./local/sh/tools.js";
import { shutdownLspTools } from "./local/lsp/tools.js";
import { createPipelineTools } from "./pipelines/index.js";
import {
  evaluatePreToolUseHook,
  runDoctor,
  runInstall,
  runUninstall,
  runUpdate,
  type HookHost,
} from "./cli/install.js";
type CliAction =
  | { kind: "mcp"; configPath?: string; verbose: boolean; error?: string }
  | {
      kind: "install";
      dryRun: boolean;
      root?: string;
      withRules: boolean;
      noHooks: boolean;
    }
  | { kind: "uninstall"; dryRun: boolean }
  | { kind: "hook"; host: string }
  | { kind: "doctor" }
  | { kind: "update"; dryRun: boolean; branch?: string }
  | { kind: "help" };
function readArgs(argv: string[]): CliAction {
  const first = argv[0];
  if (
    first === "--help" ||
    first === "-h" ||
    first === "help" ||
    argv.includes("--help") ||
    argv.includes("-h")
  ) {
    return { kind: "help" };
  }
  if (first === "install") {
    let dryRun = false;
    let withRules = false;
    let noHooks = false;
    let root: string | undefined;
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--dry-run") dryRun = true;
      else if (a === "--with-rules") withRules = true;
      else if (a === "--no-hooks") noHooks = true;
      else if (a === "--root") root = argv[++i];
    }
    return { kind: "install", dryRun, root, withRules, noHooks };
  }
  if (first === "uninstall") {
    return { kind: "uninstall", dryRun: argv.includes("--dry-run") };
  }
  if (first === "hook") {
    return { kind: "hook", host: argv[1] ?? "" };
  }
  if (first === "doctor") {
    return { kind: "doctor" };
  }
  if (first === "update") {
    let dryRun = false;
    let branch: string | undefined;
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--dry-run") dryRun = true;
      else if (a === "--master") branch = "master";
      else if (a === "--beta") branch = "beta";
      else if (a === "--branch" || a === "-b") branch = argv[++i];
    }
    return { kind: "update", dryRun, branch };
  }
  if (first === "--help" || first === "-h" || first === "help") {
    return { kind: "help" };
  }

  let configPath: string | undefined;
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--config" || arg === "-c") {
      // A trailing `--config` would otherwise start the gateway on defaults,
      // silently ignoring the path the user meant to pass.
      if (argv[i + 1] === undefined) {
        return {
          kind: "mcp",
          configPath,
          verbose,
          error: "--config requires a path",
        };
      }
      configPath = argv[i + 1];
      i += 1;
    } else if (arg === "--verbose" || arg === "-v") {
      verbose = true;
    }
  }
  return { kind: "mcp", configPath, verbose };
}

const parsed = readArgs(process.argv.slice(2));
if (parsed.kind === "mcp" && parsed.verbose) process.env.ARIVE_LOG = "debug";

function matchTemplate(
  template: string,
  uri: string,
): Record<string, string> | null {
  const re = new RegExp(
    "^" +
      template
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\{([^}]+)\}/g, "([^/]+)") +
      "$",
  );
  const m = uri.match(re);
  if (!m) return null;
  const keys = [...template.matchAll(/\{([^}]+)\}/g)].map((x) => x[1]);
  const out: Record<string, string> = {};
  keys.forEach((k, i) => {
    out[k] = m[i + 1];
  });
  return out;
}

async function main(): Promise<void> {
  if (parsed.kind === "help") {
    process.stdout.write(
      [
        "arive — ARIVE MCP gateway & fast local runner",
        "",
        "Usage:",
        "  arive [--config <path>] [--verbose]       Start MCP stdio server",
        "  arive install [--dry-run] [--with-rules] [--no-hooks] [--root <dir>]",
        "  arive uninstall [--dry-run]",
        "  arive hook <antigravity|claude-code|gemini-cli|hermes|zcode>",
        "  arive doctor",
        "  arive update [--master | --beta | --branch <name>] [--dry-run]",
      ].join("\n") + "\n",
    );
    return;
  }
  if (parsed.kind === "install") {
    process.stdout.write(
      runInstall({
        dryRun: parsed.dryRun,
        root: parsed.root,
        withRules: parsed.withRules,
        noHooks: parsed.noHooks,
      }) + "\n",
    );
    return;
  }
  if (parsed.kind === "uninstall") {
    process.stdout.write(runUninstall({ dryRun: parsed.dryRun }) + "\n");
    return;
  }
  if (parsed.kind === "hook") {
    const hostRaw = parsed.host.trim().toLowerCase();
    const host: HookHost =
      hostRaw === "antigravity" || hostRaw === "agy"
        ? "antigravity"
        : hostRaw === "claude-code" || hostRaw === "claude"
          ? "claude-code"
          : hostRaw === "gemini-cli" || hostRaw === "gemini"
            ? "gemini-cli"
            : hostRaw === "hermes" || hostRaw === "hermes-agent"
              ? "hermes"
              : hostRaw === "zcode" || hostRaw === "zcode-cli"
                ? "zcode"
                : (() => {
                    throw new Error(
                      `Unsupported hook host '${parsed.host}' (expected antigravity, claude-code, gemini-cli, hermes, or zcode)`,
                    );
                  })();
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    process.stdout.write(
      evaluatePreToolUseHook(host, Buffer.concat(chunks).toString("utf8")) +
        "\n",
    );
    return;
  }
  if (parsed.kind === "doctor") {
    process.stdout.write((await runDoctor()) + "\n");
    return;
  }
  if (parsed.kind === "update") {
    process.stdout.write(
      (await runUpdate({ branch: parsed.branch, dryRun: parsed.dryRun })) +
        "\n",
    );
    return;
  }
  if (parsed.error) throw new Error(parsed.error);
  const config = loadConfig(parsed.configPath);
  const compressor = new ContextCompressor(config.compression);
  const hooks = new HookEngine(config.hooks);
  const memory = new MemoryStore(config.memory);
  const rag = new RagStore(config.rag);
  const clients = config.downstreams.map(
    (entry) => new DownstreamClient(entry),
  );

  const localTools = createLocalTools({
    config,
    compressor,
    memory,
    rag,
    hooks,
  });

  // The same routing text is advertised at handshake and served by
  // arive_capabilities, so a reconnecting client cannot see two versions.
  const instructions = buildInstructions(config.hooks, listSkillSummaries());

  // The server exists before the registry so discovery can announce late
  // arrivals through notifications/tools/list_changed.
  const server = new Server(
    { name: config.server.name, version: config.server.version },
    {
      capabilities: {
        tools: { listChanged: true },
        resources: {},
        prompts: {},
      },
      instructions,
    },
  );

  let registry: ToolRegistry;

  const pipelines = createPipelineTools({
    call: (name, args) => registry.callTool(name, args),
    find: (namespace, candidates) => registry.findTool(namespace, candidates),
    refresh: () => registry.refresh(),
  });

  const statusTool: LocalTool = {
    name: "arive_status",
    // Health stays readable: an envelope would hide the report being asked for.
    compressible: false,
    description:
      "[ARIVE] Gateway health: per-namespace tool counts, downstream connection state, and compression store usage.",
    inputSchema: { type: "object", properties: {} },
    handler: () =>
      textResult({
        server: { name: config.server.name, version: config.server.version },
        namespaces: registry.namespaceSummary(),
        discovery: registry.discoveryState,
        downstreams: clients.map((client) => client.status()),
        compression: compressor.stats(),
        hooks: hooks.stats(),
        local: {
          memoryDb: config.memory.dbPath,
          ragDb: config.rag.dbPath,
        },
        note: "Namespaces with a local adapter (context, search, mem, rag) stay usable even when no downstream server is configured; 'usable' means a tool can be called right now, 'configured' means the namespace is enabled in config.",
      }),
  };

  const capabilityTool = createCapabilityTool({
    instructions,
    summary: () => registry.namespaceSummary(),
  });

  registry = new ToolRegistry(
    clients,
    [...localTools, ...pipelines, statusTool, capabilityTool],
    () => {
      void server.sendToolListChanged().catch((error: unknown) =>
        log("warn", "tools/list_changed failed", {
          error: errorMessage(error),
        }),
      );
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    // Mid-drain discovery would spawn downstreams that are being torn down:
    // serve the cached route table instead.
    const tools = shuttingDown
      ? registry.staticListTools()
      : await registry.listTools();
    log("debug", `tools/list -> ${tools.length} tools`);
    return { tools };
  });

  const { resources, templates } = buildResources(instructions, () =>
    JSON.stringify({
      namespaces: registry.namespaceSummary(),
      discovery: registry.discoveryState,
    }),
  );
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: resources.map((r) => ({
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType,
    })),
  }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: templates.map((t) => ({
      uriTemplate: t.uriTemplate,
      name: t.name,
      description: t.description,
      mimeType: t.mimeType,
    })),
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const r = resources.find((x) => x.uri === request.params.uri);
    if (r)
      return {
        contents: [{ uri: r.uri, mimeType: r.mimeType, text: r.read() }],
      };
    // try templates
    for (const t of templates) {
      const m = matchTemplate(t.uriTemplate, request.params.uri);
      if (m)
        return {
          contents: [
            { uri: request.params.uri, mimeType: t.mimeType, text: t.read(m) },
          ],
        };
    }
    throw new Error(`Unknown resource ${request.params.uri}`);
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: PROMPTS.map((p) => ({
      name: p.name,
      description: p.description,
      arguments: p.arguments,
    })),
  }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const p = PROMPTS.find((x) => x.name === request.params.name);
    if (!p) throw new Error(`Unknown prompt ${request.params.name}`);
    const args = (request.params.arguments ?? {}) as Record<string, string>;
    return { messages: p.render(args) as any };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = asObject(request.params.arguments);

    if (shuttingDown) {
      return errorResult("gateway is shutting down", { tool: name });
    }
    inFlight += 1;
    try {
      // Order is fixed: guard, dispatch, compress, annotate. Guidance must
      // never be swallowed by a ctx: envelope, so it is appended last.
      const outcome = await hooks.checkCall(name, args);
      if (outcome.blocked) return blockedResult(outcome);
      const result = await registry.callTool(name, args);
      return hooks.annotate(name, applyCompression(name, result), outcome);
    } catch (error) {
      log("error", `tool ${name} failed`, { error: errorMessage(error) });
      // An abandoned call must not surface a raw SQLite/store error from stores
      // that were closed beneath it during shutdown.
      if (shuttingDown)
        return errorResult("gateway is shutting down", { tool: name });
      return errorResult(errorMessage(error), { tool: name });
    } finally {
      inFlight -= 1;
    }
  });

  function applyCompression(
    name: string,
    result: CallToolResult,
  ): CallToolResult {
    if (!config.compression.enabled) return result;
    if (!registry.isCompressible(name)) return result;
    // A gateway-level tool (arive_reasoned_debug) has no namespace to ask, so
    // it follows the global threshold like everything else.
    return compressor.apply(result, namespaceOfTool(name) ?? "arive");
  }

  let shuttingDown = false;
  let shutdownPromise: Promise<void> | undefined;
  let inFlight = 0;
  const DRAIN_TIMEOUT_MS = 5_000;

  /**
   * Repeated signals must not restart the drain: a second call returns the
   * first one's promise, so its caller waits for the same flush and close
   * instead of exiting under them.
   */
  const shutdown = (reason: string): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    log("info", `shutting down (${reason})`);
    shutdownPromise = (async () => {
      // Calls already accepted must finish: closing the clients under a running
      // tool call turns a slow answer into a transport error.
      const deadline = Date.now() + DRAIN_TIMEOUT_MS;
      while (inFlight > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (inFlight > 0) {
        log(
          "warn",
          `abandoning ${inFlight} in-flight call(s) after drain timeout`,
        );
      }
      // A ref already handed to a client must survive the restart it implies.
      try {
        await compressor.flush();
      } catch (error) {
        log("warn", `compression flush failed: ${errorMessage(error)}`);
      }
      await Promise.allSettled(clients.map((client) => client.close()));
      shutdownShTools();
      await shutdownLspTools().catch((error: unknown) =>
        log("warn", `lsp shutdown failed: ${errorMessage(error)}`),
      );
      try {
        memory.close();
      } catch (error) {
        log("warn", `memory close failed: ${errorMessage(error)}`);
      }
      try {
        rag.close();
      } catch (error) {
        log("warn", `rag close failed: ${errorMessage(error)}`);
      }
    })();
    return shutdownPromise;
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT").then(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM").then(() => process.exit(0));
  });
  process.on("unhandledRejection", (reason) => {
    log("error", "unhandled rejection", { reason: errorMessage(reason) });
  });

  return (async () => {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    log("info", `${config.server.name} ${config.server.version} ready`, {
      downstreams: clients
        .filter((client) => client.enabled)
        .map((client) => client.namespace),
      compression: config.compression.enabled
        ? `${config.compression.thresholdTokens} tokens`
        : "disabled",
    });
  })();
}

main().catch((error: unknown) => {
  process.stderr.write(`[arive] fatal: ${errorMessage(error)}\n`);
  process.exit(1);
});
