import type { Namespace } from "./config.js";
import type { JsonObject, LocalTool } from "./results.js";

export interface SuggestionSpec {
  /** Unique, e.g. "dap.breakpoint" or a local tool name. */
  role: string;
  /** Exposed name, or "<namespace>:*" for a downstream role. */
  tool: string;
  useWhen: string;
  /** Required when tool is "<namespace>:*". */
  aliases?: string[];
  /** Role ids suggested after a successful call. */
  next?: string[];
  /** Role ids suggested after an error; default ["arive_capabilities"]. */
  onError?: string[];
  /** Static arguments included with the suggestion. */
  args?: JsonObject;
}

export interface Suggestion {
  tool: string;
  reason: string;
  args?: JsonObject;
}

export interface SuggestionRuntime {
  resolveDynamic(
    namespace: Namespace,
    aliases: readonly string[],
  ): string | undefined;
  isAvailable(tool: string): boolean;
}

export interface CapabilityEntry {
  tool: string;
  useWhen: string;
  available: boolean;
}

const DYNAMIC_RE = /^([a-z]+):\*$/;

function isDynamic(tool: string): string | undefined {
  const match = DYNAMIC_RE.exec(tool);
  return match?.[1];
}

/**
 * Derives the suggestion spec of a local tool. The role is exactly the tool
 * name: a second routing key beside `name` would be a second routing table.
 */
export function localSpec(tool: LocalTool): SuggestionSpec {
  if (!tool.suggest) {
    throw new Error(`Tool "${tool.name}" is missing a suggest spec`);
  }
  return {
    role: tool.name,
    tool: tool.name,
    useWhen: tool.suggest.useWhen,
    next: tool.suggest.next,
    onError: tool.suggest.onError,
    args: tool.suggest.args,
  };
}

/** Spec list for a set of local tools; throws on the first missing spec. */
export function localSpecs(tools: readonly LocalTool[]): SuggestionSpec[] {
  return tools.map(localSpec);
}

export class SuggestionIndex {
  private readonly specs = new Map<string, SuggestionSpec>();

  add(specs: readonly SuggestionSpec[]): void {
    for (const spec of specs) {
      if (this.specs.has(spec.role)) {
        throw new Error(`Duplicate suggestion role "${spec.role}"`);
      }
      this.specs.set(spec.role, spec);
    }
  }

  /** Resolves a spec's live tool name; undefined when a downstream is absent. */
  private resolveTool(
    spec: SuggestionSpec,
    runtime: SuggestionRuntime,
  ): string | undefined {
    const namespace = isDynamic(spec.tool);
    if (!namespace) return spec.tool;
    return runtime.resolveDynamic(namespace as Namespace, spec.aliases ?? []);
  }

  /**
   * The job-to-tool directory: every spec that matches the substring, sorted
   * by role and deduplicated by resolved tool, with live availability.
   */
  forJob(
    job: string | undefined,
    runtime: SuggestionRuntime,
  ): CapabilityEntry[] {
    const needle = job?.toLowerCase();
    const byTool = new Map<string, CapabilityEntry>();
    const roles = [...this.specs.keys()].sort();
    for (const role of roles) {
      const spec = this.specs.get(role)!;
      const tool = this.resolveTool(spec, runtime);
      if (!tool) continue;
      if (!runtime.isAvailable(tool)) continue;
      if (byTool.has(tool)) continue;
      const haystack =
        `${role} ${tool} ${spec.useWhen} ${(spec.aliases ?? []).join(" ")}`.toLowerCase();
      if (needle !== undefined && !haystack.includes(needle)) continue;
      byTool.set(tool, {
        tool,
        useWhen: spec.useWhen,
        available: runtime.isAvailable(tool),
      });
    }
    return [...byTool.values()];
  }

  /** Resolves a role to a live tool name; unavailable tools resolve to nothing. */
  resolveRole(role: string, runtime: SuggestionRuntime): string | undefined {
    const spec = this.specs.get(role);
    if (!spec) return undefined;
    const tool = this.resolveTool(spec, runtime);
    if (!tool) return undefined;
    return runtime.isAvailable(tool) ? tool : undefined;
  }

  /** Suggestions for what to do after a call, filtered to available tools. */
  afterTool(
    tool: string,
    ok: boolean,
    runtime: SuggestionRuntime,
  ): Suggestion[] {
    const spec = this.specs.get(tool);
    const roles = ok ? (spec?.next ?? []) : (spec?.onError ?? []);
    if (roles.length === 0 && !ok) {
      return [this.capabilitiesSuggestion(tool, runtime)];
    }
    return this.suggestionsFor(roles, runtime);
  }

  /** The routing sentence the gateway instructions advertise. */
  instructions(runtime: SuggestionRuntime): string {
    const items: string[] = [];
    const byTool = new Set<string>();
    for (const role of [...this.specs.keys()].sort()) {
      const spec = this.specs.get(role)!;
      const tool = this.resolveTool(spec, runtime);
      if (!tool || byTool.has(tool)) continue;
      if (!runtime.isAvailable(tool)) continue;
      byTool.add(tool);
      items.push(`${tool} → ${spec.useWhen}`);
    }
    return `Route by job: ${items.join("; ")}.`;
  }

  capabilitiesSuggestion(tool: string, runtime: SuggestionRuntime): Suggestion {
    const spec = this.specs.get("arive_capabilities");
    const available = spec
      ? runtime.isAvailable(this.resolveTool(spec, runtime) ?? "")
      : false;
    return {
      tool: "arive_capabilities",
      reason:
        available && spec
          ? spec.useWhen
          : "Call arive_capabilities for the live job-to-tool map.",
      args: { job: tool },
    };
  }

  private suggestionsFor(
    roles: readonly string[],
    runtime: SuggestionRuntime,
  ): Suggestion[] {
    const out: Suggestion[] = [];
    const seen = new Set<string>();
    for (const role of roles) {
      const spec = this.specs.get(role);
      if (!spec) continue;
      const tool = this.resolveTool(spec, runtime);
      if (!tool || seen.has(tool)) continue;
      if (!runtime.isAvailable(tool)) continue;
      seen.add(tool);
      out.push({
        tool,
        reason: spec.useWhen,
        ...(spec.args ? { args: spec.args } : {}),
      });
    }
    return out;
  }
}
