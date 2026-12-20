import { NAMESPACES, type HooksConfig, type Namespace } from "./config.js";
import type { SuggestionIndex, SuggestionRuntime } from "./suggestions.js";
/**
 * The one place a namespace's name, summary, and compression policy live.
 * The server instructions, the README table, and the compression exemptions all
 * derive from here: three copies of this knowledge is how they drifted apart.
 */
export interface NamespaceInfo {
  prefix: Namespace;
  summary: string;
  /** Oversized results in this namespace are replaced by a `ctx:` envelope. */
  compressible: boolean;
}

export const NAMESPACE_INFO: Record<Namespace, NamespaceInfo> = {
  think: {
    prefix: "think",
    summary: "sequential thinking",
    compressible: true,
  },
  mem: {
    prefix: "mem",
    summary: "spatial memory (SQLite)",
    compressible: true,
  },
  lsp: {
    prefix: "lsp",
    summary: "language-server diagnostics and speculation",
    compressible: true,
  },
  dap: { prefix: "dap", summary: "debugger inspection", compressible: true },
  search: {
    prefix: "search",
    summary:
      "ripgrep search and file listing (use symbol/RAG tools for identifiers and concepts)",
    compressible: true,
  },
  sh: {
    prefix: "sh",
    summary:
      "fast cached POSIX runner, parallel DAG batches, background sessions, and structural web fetch",
    compressible: false,
  },
  context: {
    prefix: "context",
    summary: "reversible compression",
    compressible: false,
  },
  rag: {
    prefix: "rag",
    summary: "hybrid retrieval over an indexed corpus",
    compressible: false,
  },
  lh: {
    prefix: "lh",
    summary: "long-horizon manager/executor/auditor runs",
    compressible: false,
  },
  verify: {
    prefix: "verify",
    summary: "formal verification with Lean",
    compressible: false,
  },
};

/** Resolves the namespace prefix of an exposed tool name, if it has one. */
export function namespaceOfTool(name: string): Namespace | undefined {
  const prefix = name.split("_")[0];
  return (NAMESPACES as readonly string[]).includes(prefix)
    ? (prefix as Namespace)
    : undefined;
}

function guardSection(hooks: HooksConfig): string {
  if (!hooks.enabled || hooks.guards.length === 0) return "";
  const rules = hooks.guards
    .map(
      (rule) =>
        `${rule.id} (${rule.scope}) — ${rule.description ?? rule.guidance}`,
    )
    .join("; ");
  return (
    `Guard rules are enforced before every tool call: a call matching a rule returns that rule's guidance instead of executing, so fix the arguments and retry. Rules: ${rules}. ` +
    "Call arive_guard with generated text to check it against text-scope rules before committing it."
  );
}

/** Renders the MCP `instructions` string the gateway advertises. */
export function buildInstructions(
  hooks: HooksConfig,
  skills: readonly { name: string; description: string }[] = [],
  index?: SuggestionIndex,
  runtime?: SuggestionRuntime,
): string {
  const namespaces = NAMESPACES.map(
    (prefix) => `${prefix}_* (${NAMESPACE_INFO[prefix].summary})`,
  ).join(", ");

  const sentences: string[] = [
    `Namespaces: ${namespaces}.`,
    index && runtime ? index.instructions(runtime) : "",
  ].filter(Boolean);
  if (skills.length > 0) {
    const list = skills
      .map((s) => {
        const desc = s.description.replace(/\s+/g, " ").trim().slice(0, 80);
        return desc ? `${s.name}: ${desc}` : s.name;
      })
      .join("; ");
    sentences.push(
      `Skills installed (call skills_read with a name to load its full instructions, skills_search to find one): ${list}.`,
    );
  }

  const guards = guardSection(hooks);
  if (guards) sentences.push(guards);
  return sentences.join(" ");
}
