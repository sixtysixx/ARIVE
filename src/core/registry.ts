import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { NAMESPACE_INFO, namespaceOfTool } from "./catalog.js";
import { NAMESPACES, type Namespace } from "./config.js";
import type { DownstreamClient } from "./mcp-client.js";
import { errorResult, type JsonObject, type LocalTool } from "./results.js";
import { annotationsFor } from "../local/annotations.js";
import { errorMessage, log } from "./log.js";
import {
  DOWNSTREAM_SUGGESTIONS,
  localSpecs,
  SuggestionIndex,
  type SuggestionRuntime,
} from "./suggestions.js";

interface Route {
  kind: "local" | "downstream";
  /** Absent for local tools whose name carries no namespace prefix. */
  namespace?: Namespace;
  local?: LocalTool;
  client?: DownstreamClient;
  remoteName?: string;
  /** Last tool descriptor reported by the downstream, reused for listings. */
  remoteTool?: Tool;
}

/** How long the first `tools/list` may wait for downstream discovery. */
const LIST_GRACE_MS = 1_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface NamespaceHealth {
  tools: number;
  /** Enabled in config or backed by routes; says nothing about reachability. */
  configured: boolean;
  /** A tool can be called right now. */
  usable: boolean;
  error?: string;
}

export function sanitizeToolName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_");
}

/** Maximum length of an exposed tool description (strictly under 80 chars). */
export const MAX_TOOL_DESCRIPTION_CHARS = 79;

/** Collapses whitespace and clips a tool description under 80 characters. */
export function shortToolDescription(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= MAX_TOOL_DESCRIPTION_CHARS) return oneLine;
  const clipped = oneLine.slice(0, MAX_TOOL_DESCRIPTION_CHARS - 1);
  const lastSpace = clipped.lastIndexOf(" ");
  const base = (lastSpace > 40 ? clipped.slice(0, lastSpace) : clipped).replace(
    /[\s,;:.—-]+$/,
    "",
  );
  return `${base}…`;
}

/** Merges the canonical description into a tool's `_meta.arive` record. */
export function withCanonicalDescriptionMeta(
  existing: Tool["_meta"] | undefined,
  canonical: string,
): Tool["_meta"] {
  const arive =
    existing && typeof existing.arive === "object" && existing.arive !== null
      ? (existing.arive as Record<string, unknown>)
      : {};
  return { ...(existing ?? {}), arive: { ...arive, description: canonical } };
}

export class ToolRegistry {
  private readonly routes = new Map<string, Route>();
  private readonly clients: DownstreamClient[];
  private readonly locals: LocalTool[];
  private readonly onToolsChanged?: () => void;
  private discovered = false;
  private discovering?: Promise<void>;
  private readonly discoveryErrors = new Map<Namespace, string>();
  private readonly suggestionIndex = new SuggestionIndex();

  constructor(
    clients: DownstreamClient[],
    locals: LocalTool[],
    onToolsChanged?: () => void,
  ) {
    this.clients = clients;
    this.locals = locals;
    this.onToolsChanged = onToolsChanged;
    // Local adapters are wireable synchronously, so they answer tools/list
    // before any downstream subprocess has finished spawning.
    this.installLocalRoutes();
    this.suggestionIndex.add(localSpecs(this.locals));
    this.suggestionIndex.add(DOWNSTREAM_SUGGESTIONS);
    // A downstream that dies between discoveries would otherwise keep serving
    // routes from a process that no longer exists.
    for (const client of clients) {
      client.setCloseHandler(() => {
        this.discovered = false;
        void this.refresh().catch((error: unknown) =>
          log(
            "warn",
            `rediscovery after disconnect failed: ${errorMessage(error)}`,
          ),
        );
      });
    }
  }

  get discoveryState(): { discovered: boolean; discovering: boolean } {
    return {
      discovered: this.discovered,
      discovering: this.discovering !== undefined,
    };
  }

  get suggestions(): SuggestionIndex {
    return this.suggestionIndex;
  }

  get suggestionRuntime(): SuggestionRuntime {
    return this;
  }

  /** Resolves a downstream role's live tool name by alias within a namespace. */
  resolveDynamic(
    namespace: Namespace,
    aliases: readonly string[],
  ): string | undefined {
    const lowered = aliases.map((a) => a.toLowerCase());
    const prefix = new RegExp(`^${namespace}_`);
    for (const [exposed, route] of this.routes) {
      if (route.namespace !== namespace) continue;
      const remote =
        route.kind === "local" ? route.local?.name : route.remoteName;
      if (!remote) continue;
      const short = remote.replace(prefix, "").toLowerCase();
      if (lowered.includes(short) || lowered.includes(remote.toLowerCase())) {
        return exposed;
      }
    }
    return undefined;
  }

  /** Whether a routed tool can be called right now. */
  isAvailable(tool: string): boolean {
    const route = this.routes.get(tool);
    if (!route) return false;
    if (route.kind === "local") return true;
    return route.client === undefined || route.client.status().connected;
  }

  /** Discovers every enabled downstream concurrently and rebuilds the route table. */
  async refresh(): Promise<void> {
    if (this.discovering) return this.discovering;
    const pending = this.discover().finally(() => {
      this.discovering = undefined;
    });
    this.discovering = pending;
    return pending;
  }

  /** Returns every tool with strict namespace prefixes applied. */
  /** Serves the current route table without touching any downstream. */
  staticListTools(): Tool[] {
    return this.buildToolList();
  }

  async listTools(): Promise<Tool[]> {
    if (!this.discovered && !this.discovering) {
      const pending = this.refresh().catch((error: unknown) => {
        log("warn", `tool discovery failed: ${errorMessage(error)}`);
      });
      // A slow or hung downstream must not delay the local tool surface.
      await Promise.race([pending, delay(LIST_GRACE_MS)]);
    }
    return this.buildToolList();
  }

  async callTool(name: string, args: JsonObject): Promise<CallToolResult> {
    let route = this.routes.get(name);

    if (!route) {
      if (this.discovering) await this.discovering;
      else if (!this.discovered) await this.refresh();
      route = this.routes.get(name);

      if (!route) {
        // An explicitly requested namespace may be inside its reconnect
        // cooldown; one discovery retry lets it recover immediately.
        const prefix = name.split("_")[0] as Namespace;
        if (this.discoveryErrors.has(prefix)) {
          await this.refresh();
          route = this.routes.get(name);
        }
      }
    }

    if (!route) {
      return errorResult(
        `Unknown tool "${name}". Did you mean one of: ${[...this.routes.keys()].slice(0, 5).join(", ")}? Use the exact namespaced name from tools/list (e.g. think_sequentialthinking).`,
        {
          namespaces: this.namespaceSummary(),
        },
      );
    }

    if (route.kind === "local") {
      if (!route.local)
        return errorResult(`Local tool "${name}" is not wired.`);
      return route.local.handler(args);
    }

    if (!route.client || !route.remoteName) {
      return errorResult(`Tool "${name}" has no downstream client.`);
    }

    try {
      const hint = route.remoteTool?.annotations?.idempotentHint;
      return await route.client.callTool(route.remoteName, args, {
        // Unknown tools retry: the transport error is usually a stale child, not
        // a duplicate-write risk. Only an explicit `false` suppresses it.
        idempotent: hint !== false,
      });
    } catch (error) {
      return errorResult(errorMessage(error), {
        tool: name,
        namespace: route.namespace,
      });
    }
  }

  /** Finds the routed name for a downstream tool by candidate remote names. */
  findTool(namespace: Namespace, candidates: string[]): string | undefined {
    // Candidates are a preference list, so the newest route table must not be
    // allowed to decide which synonym wins.
    const lowered = candidates.map((candidate) => candidate.toLowerCase());
    const prefix = new RegExp(`^${namespace}_`);
    for (const candidate of lowered) {
      for (const [exposed, route] of this.routes) {
        if (route.namespace !== namespace) continue;
        const remote =
          route.kind === "local" ? route.local?.name : route.remoteName;
        if (!remote) continue;
        const short = remote.replace(prefix, "").toLowerCase();
        if (short === candidate || remote.toLowerCase() === candidate) {
          return exposed;
        }
      }
    }
    // Fall back to suffix matching for names like "rust_analyzer_diagnostics".
    for (const [exposed, route] of this.routes) {
      if (route.namespace !== namespace) continue;
      const remote =
        route.kind === "local" ? route.local?.name : route.remoteName;
      if (!remote) continue;
      const short = remote.toLowerCase();
      if (lowered.some((candidate) => short.endsWith(candidate))) {
        return exposed;
      }
    }
    return undefined;
  }

  /**
   * Whether a route's oversized results may be replaced by a `ctx:` envelope.
   * Namespace policy decides first (retrieval and health payloads are the thing
   * being asked for, so they stay readable), then the route's own setting.
   */
  isCompressible(name: string): boolean {
    const route = this.routes.get(name);
    if (!route) return true;
    if (route.namespace && !NAMESPACE_INFO[route.namespace].compressible) {
      return false;
    }
    if (route.kind === "local") return route.local?.compressible !== false;
    return route.client?.compress !== false;
  }

  toolCount(namespace: Namespace): number {
    let count = 0;
    for (const route of this.routes.values()) {
      if (route.namespace !== namespace) continue;
      if (
        route.kind === "downstream" ||
        route.local?.name.startsWith(`${namespace}_`)
      ) {
        count += 1;
      }
    }
    return count;
  }

  namespaceSummary(): Record<string, NamespaceHealth> {
    const summary: Record<string, NamespaceHealth> = {};
    for (const namespace of NAMESPACES) {
      const error = this.discoveryErrors.get(namespace);
      const routes = [...this.routes.values()].filter(
        (route) => route.namespace === namespace,
      );
      const tools = this.toolCount(namespace);
      const client = this.clients.find(
        (entry) => entry.namespace === namespace,
      );
      // "Configured" is a config fact; "usable" is what the next call will do.
      // A namespace that routes tools is configured whatever its flag says:
      // `context` and `rag` are local-only and have no client at all.
      const configured = tools > 0 || (client?.enabled ?? false);
      const hasLocalRoute = routes.some((route) => route.kind === "local");
      const usable =
        tools > 0 &&
        (hasLocalRoute || client === undefined || client.status().connected);
      summary[namespace] = {
        tools,
        configured,
        usable,
        ...(error ? { error } : {}),
      };
    }
    return summary;
  }

  private async discover(): Promise<void> {
    const before = this.signature();
    const enabled = this.clients.filter((client) => client.enabled);
    const results = await Promise.allSettled(
      enabled.map((client) => client.listTools()),
    );

    this.routes.clear();
    this.installLocalRoutes();
    this.discoveryErrors.clear();

    results.forEach((result, index) => {
      const client = enabled[index];
      if (!client) return;
      const prefix = new RegExp(`^${client.namespace}_`);
      if (result.status === "rejected") {
        const message = errorMessage(result.reason);
        this.discoveryErrors.set(client.namespace, message);
        log("warn", `downstream discovery failed: ${message}`);
        return;
      }
      // Local adapters win collisions so that context refs and pipeline
      // primitives cannot be shadowed by a downstream server.
      for (const tool of result.value) {
        const exposed = `${client.namespace}_${sanitizeToolName(
          tool.name.replace(prefix, ""),
        )}`;
        if (this.routes.has(exposed)) {
          log(
            "debug",
            `skipping duplicate tool ${exposed} from ${client.namespace}`,
          );
          continue;
        }
        this.routes.set(exposed, {
          kind: "downstream",
          namespace: client.namespace,
          client,
          remoteName: tool.name,
          remoteTool: tool,
        });
      }
    });

    const enabledCount = enabled.length;
    const successes = results.filter((r) => r.status === "fulfilled").length;
    // Discovery is only "done" when the enabled set actually settled: a run
    // where every downstream failed must not mark the table authoritative, or
    // tools/list would serve locals forever while the clients stay dead.
    this.discovered = enabledCount === 0 || successes > 0;
    if (this.signature() !== before) this.emitChanged();
  }

  private installLocalRoutes(): void {
    for (const tool of this.locals) {
      this.routes.set(tool.name, {
        kind: "local",
        namespace: namespaceOfTool(tool.name),
        local: tool,
      });
    }
  }

  /** Registers one additional local tool after construction (e.g. arive_capabilities). */
  registerLocal(tool: LocalTool): void {
    this.locals.push(tool);
    this.routes.set(tool.name, {
      kind: "local",
      namespace: namespaceOfTool(tool.name),
      local: tool,
    });
    this.suggestionIndex.add(localSpecs([tool]));
    this.emitChanged();
  }

  /** Serves the current route table without touching any downstream. */
  private buildToolList(): Tool[] {
    const tools: Tool[] = [];
    for (const [name, route] of this.routes) {
      if (route.kind === "local" && route.local) {
        const canonical =
          route.local.canonicalDescription ?? route.local.description;
        const description = shortToolDescription(route.local.description);
        tools.push({
          name,
          description,
          ...(description !== canonical
            ? { _meta: { arive: { description: canonical } } }
            : {}),
          inputSchema: route.local
            .inputSchema as unknown as Tool["inputSchema"],
          annotations: route.local.annotations ??
            annotationsFor(name) ?? { readOnlyHint: false },
        });
        continue;
      }
      if (route.kind !== "downstream" || !route.remoteTool) continue;
      const canonical = `[${route.namespace?.toUpperCase()}] ${
        route.remoteTool.description ??
        route.remoteTool.title ??
        route.remoteTool.name
      }`
        .replace(/\s+/g, " ")
        .trim();
      const description = shortToolDescription(canonical);
      tools.push({
        ...route.remoteTool,
        name,
        description,
        ...(description !== canonical
          ? {
              _meta: withCanonicalDescriptionMeta(
                route.remoteTool._meta,
                canonical,
              ),
            }
          : {}),
        ...(route.remoteTool.annotations
          ? { annotations: route.remoteTool.annotations }
          : {}),
      });
    }
    return tools.sort((a, b) => a.name.localeCompare(b.name));
  }

  private signature(): string {
    return [...this.routes.keys()].sort().join("\n");
  }

  private emitChanged(): void {
    if (!this.onToolsChanged) return;
    try {
      this.onToolsChanged();
    } catch (error) {
      log("warn", `tools/list_changed failed: ${errorMessage(error)}`);
    }
  }
}
