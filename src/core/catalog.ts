import { NAMESPACES, type HooksConfig, type Namespace } from "./config.js";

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
  fable: {
    prefix: "fable",
    summary: "fable method: loop, plan artifacts, adversarial judge",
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
): string {
  const namespaces = NAMESPACES.map(
    (prefix) => `${prefix}_* (${NAMESPACE_INFO[prefix].summary})`,
  ).join(", ");

  const toolSelection =
    "Prefer ARIVE semantic tools over built-in grep/file search whenever your intent is about a symbol or concept: use get_symbols_overview to inspect a file/directory outline, find_symbol for definitions/bodies, find_referencing_symbols before changing or deleting a symbol, get_diagnostics after edits, replace_symbol_body / insert_before_symbol / insert_after_symbol / rename_symbol for symbol-addressed edits, rag_query for conceptual search, and mem_recall for prior decisions. Only fall back to search_query or raw grep when searching for literal strings, comments, or config keys; if you can name the symbol, use an LSP symbol tool. Before editing any symbol referenced elsewhere, call find_referencing_symbols first.";

  const sentences = [
    `ARIVE gateway. Every tool is namespaced or semantic: ${namespaces}, plus LSP symbol tools (get_symbols_overview, find_symbol, find_referencing_symbols, get_diagnostics, replace_symbol_body, insert_before_symbol, insert_after_symbol, rename_symbol).`,
    "Oversized outputs are replaced by an envelope containing a ctx: reference; call context_retrieve with that ref to recover the original losslessly.",
    "Use arive_reasoned_debug for reflection plus debugger inspection.",
    "Call arive_status to see which namespaces are live before relying on a downstream tool.",
    "Route by job: get_symbols_overview/find_symbol/find_referencing_symbols for code symbols and callers (prefer over grep), rag_index+rag_query to retrieve concepts from a corpus, mem_remember/mem_recall for durable decisions, sh_run/sh_run_batch/sh_session for fast cached shell commands, parallel batches, and web docs, search_query/search_files only for raw literal strings/patterns or file enumeration, fable_method before non-trivial work, fable_plan to produce a plan artifact, fable_judge before reporting any work as done, lh_start_run for long unattended runs (poll lh_run_status, steer with lh_inject_feedback, stop with lh_stop_run), and arive_capabilities for the live job-to-tool map.",
    toolSelection,
    "Downstream tools are discovered after startup; the gateway emits notifications/tools/list_changed when the tool list changes.",
  ];
  if (skills.length > 0) {
    const list = skills
      .map((s) => {
        const desc = s.description.replace(/\s+/g, " ").trim().slice(0, 120);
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
