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
import { VERSION, isNewerVersion } from "./core/version.js";
import { loadConfig, type AriveConfig } from "./core/config.js";
import { blockedResult, HookEngine } from "./core/hooks.js";
import { errorMessage, log } from "./core/log.js";
import { DownstreamClient } from "./core/mcp-client.js";
import { ToolRegistry } from "./core/registry.js";
import {
  asObject,
  errorResult,
  textResult,
  type LocalTool,
  withSuggestions,
} from "./core/results.js";
import { createCapabilityTool } from "./local/capabilities.js";
import { createLocalTools } from "./local/index.js";
import { buildResources } from "./local/resources.js";
import { PROMPTS } from "./local/prompts.js";
import { listSkillSummaries } from "./local/skills.js";
import { MemoryStore } from "./local/memory.js";
import { RagStore } from "./local/rag/store.js";
import { shutdownShTools } from "./local/sh/tools.js";
import { shutdownLspTools } from "./local/lsp/tools.js";
import { createPipelineTools } from "./pipelines/index.js";
import { evaluatePreToolUseHook, parseHookOutput } from "./cli/hook-eval.js";
import { runDoctor, runInstall, runUninstall } from "./cli/install.js";
import { defaultLspCliDeps, runLspDoctor, runLspInstall } from "./cli/lsp.js";
import { type HomePaths } from "./cli/paths.js";
import { runUpdate } from "./cli/update.js";
import {
  compareChangelog,
  formatChangelogDiff,
  readStoredUpdateVersion,
  writeStoredUpdateVersion,
} from "./cli/changelog.js";
import { CLIENT_HOOK_SUPPORT, resolveHookHost } from "./core/hook-host.js";
export type CliAction =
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
  | {
      kind: "lsp";
      action: "doctor" | "install";
      languages: string[];
      all: boolean;
    }
  | { kind: "update"; dryRun: boolean; branch?: string }
  | { kind: "help" };
export function readArgs(argv: string[]): CliAction {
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
  if (first === "lsp") {
    const action = argv[1] === "install" ? "install" : "doctor";
    const languages: string[] = [];
    let all = false;
    for (let i = 2; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--all") all = true;
      else if (!a.startsWith("--")) languages.push(a);
    }
    return { kind: "lsp", action, languages, all };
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

export function matchTemplate(
  template: string,
  uri: string,
): Record<string, string> | null {
  const keys: string[] = [];
  const pattern = template
    .split(/(\{[^}]+\})/g)
    .map((part) => {
      const placeholder = /^\{([^}]+)\}$/.exec(part);
      if (placeholder) {
        keys.push(placeholder[1]!);
        return "([^/]+)";
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  const re = new RegExp("^" + pattern + "$");
  const m = uri.match(re);
  if (!m) return null;
  const out: Record<string, string> = {};
  keys.forEach((k, i) => {
    out[k] = m[i + 1]!;
  });
  return out;
}

export interface CliIo {
  write: (text: string) => void;
  readStdin: () => Promise<string>;
  homes?: HomePaths;
}

export async function handleCli(
  parsed: CliAction,
  io: CliIo,
): Promise<boolean> {
  if (parsed.kind === "help") {
    io.write(
      [
        "arive — ARIVE MCP gateway & fast local runner",
        "",
        "Usage:",
        "  arive [--config <path>] [--verbose]       Start MCP stdio server",
        "  arive install [--dry-run] [--with-rules] [--no-hooks] [--root <dir>]",
        "  arive uninstall [--dry-run]",
        "  arive hook <host>                       Evaluate a client PreToolUse hook from stdin",
        `  Hook hosts: ${Object.keys(CLIENT_HOOK_SUPPORT).join(", ")}`,
        "  arive doctor",
        "  arive lsp doctor                        Check which LSP servers are installed",
        "  arive lsp install [--all] [languages]    Install missing LSP servers",
        "  arive update [--master | --beta | --branch <name>] [--dry-run]",
      ].join("\n") + "\n",
    );
    return true;
  }
  if (parsed.kind === "install") {
    io.write(
      runInstall({
        dryRun: parsed.dryRun,
        root: parsed.root,
        withRules: parsed.withRules,
        noHooks: parsed.noHooks,
        homes: io.homes,
      }) + "\n",
    );
    return true;
  }
  if (parsed.kind === "uninstall") {
    io.write(runUninstall({ dryRun: parsed.dryRun, homes: io.homes }) + "\n");
    return true;
  }
  if (parsed.kind === "hook") {
    const host = resolveHookHost(parsed.host);
    if (!host) {
      throw new Error(
        `Unsupported hook host '${parsed.host}' (expected ${Object.keys(CLIENT_HOOK_SUPPORT).join(", ")})`,
      );
    }
    const input = await io.readStdin();
    const result = evaluatePreToolUseHook(host, input);
    const isTty = process.stdout.isTTY === true;
    if (isTty) {
      // parseHookOutput tolerates a non-JSON hook result instead of throwing.
      const parsed = parseHookOutput(result);
      const hookOut = parsed?.hookSpecificOutput;
      if (parsed?.decision === "deny" || parsed?.action === "block" || hookOut?.permissionDecision === "deny") {
        const reason = parsed?.reason ?? parsed?.message ?? hookOut?.permissionDecisionReason ?? "denied";
        io.write(`Blocked by arive hook (${host}): ${reason}\n`);
      } else {
        io.write(`arive hook (${host}): allowed\n`);
      }
    } else {
      io.write(result + "\n");
    }
    return true;
  }
  if (parsed.kind === "doctor") {
    io.write((await runDoctor()) + "\n");
    return true;
  }
  if (parsed.kind === "lsp") {
    const out =
      parsed.action === "install"
        ? runLspInstall(defaultLspCliDeps, {
            languages: parsed.languages,
            all: parsed.all,
          })
        : runLspDoctor(defaultLspCliDeps);
    io.write(out + "\n");
    return true;
  }
  if (parsed.kind === "update") {
    io.write(
      (await runUpdate({ branch: parsed.branch, dryRun: parsed.dryRun })) +
        "\n",
    );
    const diff = compareChangelog();
    writeStoredUpdateVersion(diff.hasChanges ? diff.toVersion : undefined);
    return true;
  }
  return false;
}

export interface Gateway {
  server: Server;
  registry: ToolRegistry;
  shutdown: (reason: string) => Promise<void>;
  applyCompression: (name: string, result: CallToolResult) => CallToolResult;
}

export function createGateway(config: AriveConfig): Gateway {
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

  let registry: ToolRegistry;

  const pipelines = createPipelineTools({
    call: (name, args) => registry.callTool(name, args),
    resolve: (role) =>
      registry.suggestions.resolveRole(role, registry.suggestionRuntime),
    refresh: () => registry.refresh(),
  });

  const statusTool: LocalTool = {
    name: "arive_status",
    // Health stays readable: an envelope would hide the report being asked for.
    compressible: false,
    description:
      "[ARIVE] Gateway health, namespaces, downstreams, and compression.",
    canonicalDescription:
      "[ARIVE] Gateway health: per-namespace tool counts, downstream connection state, and compression store usage.",
    inputSchema: { type: "object", properties: {} },
    suggest: {
      useWhen:
        "gateway health: per-namespace tool counts, downstream connection state, and compression store usage",
    },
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

  registry = new ToolRegistry(
    clients,
    [...localTools, ...pipelines, statusTool],
    () => {
      void server.sendToolListChanged().catch((error: unknown) =>
        log("warn", "tools/list_changed failed", {
          error: errorMessage(error),
        }),
      );
    },
  );

  // The same routing text is advertised at handshake and served by
  // arive_capabilities, so a reconnecting client cannot see two versions.
  const instructions = buildInstructions(
    config.hooks,
    listSkillSummaries(),
    registry.suggestions,
    registry.suggestionRuntime,
  );

  const capabilityTool = createCapabilityTool({
    instructions,
    summary: () => registry.namespaceSummary(),
    index: registry.suggestions,
    runtime: registry.suggestionRuntime,
  });
  registry.registerLocal(capabilityTool);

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
  const changelogDiff = compareChangelog();
  if (changelogDiff.hasChanges) {
    resources.push({
      uri: "arive://changelog",
      name: "arive-changelog",
      description: `Changelog for version ${changelogDiff.toVersion}.`,
      mimeType: "text/markdown",
      read: () => changelogDiff.text,
    });
  }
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
    return { messages: p.render(args) };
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
      if (outcome.blocked) {
        const suggestions = registry.suggestions.afterTool(
          name,
          false,
          registry.suggestionRuntime,
        );
        return withSuggestions(blockedResult(outcome), suggestions);
      }
      const result = await registry.callTool(name, args);
      const suggestions = registry.suggestions.afterTool(
        name,
        !result.isError,
        registry.suggestionRuntime,
      );
      return hooks.annotate(
        name,
        applyCompression(name, withSuggestions(result, suggestions)),
        outcome,
      );
    } catch (error) {
      log("error", `tool ${name} failed`, { error: errorMessage(error) });
      if (shuttingDown)
        return errorResult("gateway is shutting down", { tool: name });
      const suggestions = registry.suggestions.afterTool(
        name,
        false,
        registry.suggestionRuntime,
      );
      return withSuggestions(
        errorResult(errorMessage(error), { tool: name }),
        suggestions,
      );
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

  return { server, registry, shutdown, applyCompression };
}

export function installSignalHandlers(gateway: Gateway): () => void {
  const onInt = () => {
    void gateway.shutdown("SIGINT").then(() => process.exit(0));
  };
  const onTerm = () => {
    void gateway.shutdown("SIGTERM").then(() => process.exit(0));
  };
  const onRejection = (reason: unknown) => {
    log("error", "unhandled rejection", { reason: errorMessage(reason) });
  };
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  process.on("unhandledRejection", onRejection);
  return () => {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
    process.off("unhandledRejection", onRejection);
  };
}

export async function startGateway(
  config: AriveConfig,
  transport: StdioServerTransport = new StdioServerTransport(),
): Promise<Gateway> {
  const gateway = createGateway(config);
  installSignalHandlers(gateway);
  await gateway.server.connect(transport);
  log("info", `${config.server.name} ${config.server.version} ready`, {
    downstreams: config.downstreams
      .filter((client) => client.enabled)
      .map((client) => client.namespace),
    compression: config.compression.enabled
      ? `${config.compression.thresholdTokens} tokens`
      : "disabled",
  });
  return gateway;
}

export const HOOK_STDIN_TIMEOUT_MS = 2000;

export async function readStdinText(
  stream: AsyncIterable<unknown> = process.stdin,
  timeoutMs = 0,
): Promise<string> {
  const chunks: Buffer[] = [];
  const iter = stream[Symbol.asyncIterator]();
  const reading = (async () => {
    let next = await iter.next();
    while (!next.done) {
      chunks.push(next.value as Buffer);
      next = await iter.next();
    }
  })();
  if (timeoutMs <= 0) {
    await reading;
    return Buffer.concat(chunks).toString("utf8");
  }
  const timeout = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref();
  });
  await Promise.race([reading, timeout]);
  if (typeof iter.return === "function") void iter.return();
  const closable = stream as { destroy?: () => void };
  if (typeof closable.destroy === "function") closable.destroy();
  return Buffer.concat(chunks).toString("utf8");
}

export async function main(): Promise<void> {
  const parsed = readArgs(process.argv.slice(2));
  if (parsed.kind === "mcp" && parsed.verbose) process.env.ARIVE_LOG = "debug";
  if (parsed.kind === "mcp") {
    const stored = readStoredUpdateVersion();
    process.stderr.write(`\narive ${VERSION}\n`);
    let prompt: string | undefined;
    if (stored && stored !== VERSION) {
      const diff = compareChangelog();
      writeStoredUpdateVersion(diff.hasChanges ? diff.toVersion : undefined);
      const latest = diff.hasChanges ? diff.toVersion : stored;
      if (latest && isNewerVersion(latest, VERSION)) {
        prompt = `Update available: ${latest} — run \`arive update\` to upgrade.`;
      }
    } else {
      const diff = compareChangelog();
      const latest = diff.hasChanges ? diff.toVersion : undefined;
      if (latest && isNewerVersion(latest, VERSION)) {
        prompt = `Update available: ${latest} — run \`arive update\` to upgrade.`;
      }
    }
    process.stderr.write(prompt ? `${prompt}\n\n` : "\n");
  }
  const handled = await handleCli(parsed, {
    write: (text) => process.stdout.write(text),
    readStdin: () => readStdinText(process.stdin, HOOK_STDIN_TIMEOUT_MS),
  });
  if (handled) return;
  if (parsed.kind !== "mcp") return;
  if (parsed.error) throw new Error(parsed.error);
  const config = loadConfig(parsed.configPath);
  await startGateway(config);
}

export function runMain(): void {
  void main().catch((error: unknown) => {
    process.stderr.write(`[arive] fatal: ${errorMessage(error)}\n`);
    process.exit(1);
  });
}

const entry = import.meta.main ? runMain : undefined;
entry?.();
