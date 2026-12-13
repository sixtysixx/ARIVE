import fs from "node:fs";
import path from "node:path";
import { namespaceOfTool } from "../core/catalog.js";
import { optionalString, textResult, type LocalTool } from "../core/results.js";
import type { NamespaceHealth } from "../core/registry.js";

export interface CapabilityEntry {
  tool: string;
  useWhen: string;
}

export interface AgentsMdStatus {
  exists: boolean;
  path: string;
  note: string;
  bootstrap?: string;
}

const BOOTSTRAP_MARKER = "MUST write AGENTS.md to project root";

const LSP_LOCAL_TOOLS = new Set([
  "get_symbols_overview",
  "find_symbol",
  "find_referencing_symbols",
  "get_diagnostics",
  "replace_symbol_body",
  "insert_before_symbol",
  "insert_after_symbol",
  "rename_symbol",
]);

/**
 * Bootstrap instructions for generating a repository's AGENTS.md when one has
 * not been created yet. Once AGENTS.md exists, it becomes the source of truth
 * alongside README.md and this prompt is no longer emitted.
 */
export const AGENTS_MD_BOOTSTRAP = `Use parallel task research agents (or inspect the codebase with get_symbols_overview, find_symbol, search_files, rag_query, and mem_recall) across: core src, tests, configs/build, scripts/docs; synthesize findings from the current codebase and .arive/ context into one AGENTS.md.

<structure>
- Project Overview: purpose
- Architecture & Data Flow: high-level structure, key modules, data flow
- Key Directories: main source directories, purposes
- Development Commands: build, test, lint, run
- Code Conventions & Common Patterns: formatting, naming, error handling, async patterns, dependency injection, state management
- Important Files: entry points, config files, key modules
- Runtime/Tooling Preferences: required runtime (e.g., Bun vs Node), package manager, tooling constraints
- Testing & QA: test frameworks, running tests, coverage expectations
</structure>

<directives>
- MUST title document "Repository Guidelines"
- MUST use Markdown headings
- MUST be concise and practical
- MUST focus on AI-assistant-relevant codebase help
- SHOULD include helpful examples: commands, paths, naming patterns
- SHOULD include relevant file paths
- MUST explicitly call out architecture and code patterns
- SHOULD omit code-structure-obvious information
- MUST include tool routing rules: prefer ARIVE semantic LSP tools (get_symbols_overview, find_symbol, find_referencing_symbols, get_diagnostics, rename_symbol, replace_symbol_body) over grep for symbols, rag_query for concepts, mem_recall for prior decisions, and sh_run/sh_run_batch/sh_session for commands and web docs
</directives>

<output>
After analysis: MUST write AGENTS.md to project root, replacing this template. Once written, AGENTS.md is the source of truth alongside README.md and .arive/ — do not regenerate it from scratch.
</output>`;

export function resolveAgentsMdStatus(workspaceRoot: string): AgentsMdStatus {
  const agentsPath = path.join(workspaceRoot, "AGENTS.md");
  let exists = false;
  let isBootstrapStub = false;
  try {
    const content = fs.readFileSync(agentsPath, "utf8");
    exists = content.trim().length > 0;
    isBootstrapStub = content.includes(BOOTSTRAP_MARKER);
  } catch {
    exists = false;
  }

  if (exists && !isBootstrapStub) {
    return {
      exists: true,
      path: "AGENTS.md",
      note: "AGENTS.md exists and is the source of truth alongside README.md. Do not regenerate it; read it and keep it updated as the codebase evolves.",
    };
  }

  return {
    exists: false,
    path: "AGENTS.md",
    note: "No generated AGENTS.md found. Follow the bootstrap instructions once to create AGENTS.md; thereafter it is the source of truth alongside README.md.",
    bootstrap: AGENTS_MD_BOOTSTRAP,
  };
}

/**
 * The job-to-tool map. It lives beside the tools it names so a new capability
 * is one line here instead of a paragraph each client has to be told.
 */
export const ARIVE_CAPABILITIES: CapabilityEntry[] = [
  {
    tool: "get_symbols_overview",
    useWhen:
      "orient in a file or directory by listing symbols/lines without reading bodies (prefer over reading whole files or grepping)",
  },
  {
    tool: "find_symbol",
    useWhen:
      "fetch a known symbol signature or body directly without reading the containing file (prefer over grep)",
  },
  {
    tool: "find_referencing_symbols",
    useWhen:
      "find all callers/usages of a symbol across the project before changing or deleting it (prefer over grep)",
  },
  {
    tool: "get_diagnostics",
    useWhen:
      "check compiler/LSP errors and type warnings for a file or project after edits",
  },
  {
    tool: "replace_symbol_body",
    useWhen:
      "replace a function or method body wholesale by symbol name instead of line offsets",
  },
  {
    tool: "insert_before_symbol",
    useWhen: "insert code immediately before a named symbol boundary",
  },
  {
    tool: "insert_after_symbol",
    useWhen: "insert code immediately after a named symbol boundary",
  },
  {
    tool: "rename_symbol",
    useWhen:
      "scope-aware atomic rename across the project without touching comments or strings",
  },
  { tool: "rag_index", useWhen: "build a retrieval corpus over a large tree" },
  {
    tool: "rag_query",
    useWhen: "recall passages by concept without knowing where they live",
  },
  {
    tool: "mem_remember",
    useWhen: "persist a decision, rule, or finding across sessions",
  },
  { tool: "mem_recall", useWhen: "before re-deriving an earlier decision" },
  {
    tool: "context_retrieve",
    useWhen: "recover a payload replaced by a ctx: reference",
  },
  {
    tool: "search_query",
    useWhen:
      "search raw literal strings, comments, or config keys when symbol/RAG tools do not apply",
  },
  {
    tool: "search_files",
    useWhen: "enumerate files before deciding what to read",
  },
  {
    tool: "web_search",
    useWhen:
      "search the public web (keyless providers with fallback) for current/external information",
  },
  {
    tool: "read_url",
    useWhen:
      "fetch a known http(s) URL and return clean Markdown (Jina Reader, local fallback)",
  },
  {
    tool: "sh_run",
    useWhen:
      "run a shell command or cached web fetch (`fetch <url>`) in-process without spawning PowerShell/Bash",
  },
  {
    tool: "sh_run_batch",
    useWhen:
      "run multiple shell commands or DAG steps in parallel within one compact call",
  },
  {
    tool: "sh_session",
    useWhen:
      "start/read/write/kill background servers, watchers, or REPLs with wait_for readiness",
  },
  {
    tool: "arive_guard",
    useWhen: "check generated text against the configured guard rules",
  },
  {
    tool: "arive_reasoned_debug",
    useWhen: "debug a failure with reflection plus debugger inspection",
  },
  {
    tool: "fable_method",
    useWhen:
      "load the problem-solving loop, its references, or a domain adapter",
  },
  {
    tool: "fable_plan",
    useWhen:
      "turn a non-trivial or plan-first ask into a plan artifact before acting",
  },
  {
    tool: "fable_judge",
    useWhen:
      "before claiming work is done: verdict each claim against what was observed",
  },
  {
    tool: "lh_start_run",
    useWhen:
      "hand a multi-round or unattended task to the manager/executor/auditor loop",
  },
  {
    tool: "lh_run_status",
    useWhen:
      "poll a run; steer it with lh_inject_feedback and stop it with lh_stop_run",
  },
  {
    tool: "list_patterns",
    useWhen:
      "list available prompt patterns from the vendored patterns library",
  },
  {
    tool: "render_pattern",
    useWhen: "render a pattern's system.md content for a given pattern name",
  },
  {
    tool: "list_strategies",
    useWhen: "list available reasoning strategies",
  },
  {
    tool: "apply_strategy",
    useWhen: "get a strategy's prompt text to prepend to a request",
  },
  {
    tool: "suggest_pattern",
    useWhen: "suggest appropriate patterns for a task description",
  },
];

export function createCapabilityTool(deps: {
  instructions: string;
  summary: () => Record<string, NamespaceHealth>;
  workspaceRoot?: string;
}): LocalTool {
  return {
    name: "arive_capabilities",
    compressible: false,
    description:
      "[ARIVE] Start here in a new session: the job-to-tool map for this gateway, each entry's use-when trigger, and whether its namespace is live right now.",
    inputSchema: {
      type: "object",
      properties: {
        job: {
          type: "string",
          description:
            "Optional substring filter over tool names and use-when text.",
        },
      },
    },
    handler: (args) => {
      const job = optionalString(args, "job")?.toLowerCase();
      const summary = deps.summary();
      const entries = ARIVE_CAPABILITIES.filter((entry) => {
        if (job === undefined) return true;
        return `${entry.tool} ${entry.useWhen}`.toLowerCase().includes(job);
      }).map((entry) => {
        const namespace =
          namespaceOfTool(entry.tool) ??
          (LSP_LOCAL_TOOLS.has(entry.tool) ? "lsp" : undefined);
        // A gateway tool has no namespace to ask; it is always reachable.
        const available =
          namespace === undefined || summary[namespace]?.usable === true;
        return { ...entry, available };
      });
      const agentsMd = resolveAgentsMdStatus(
        deps.workspaceRoot ?? process.cwd(),
      );

      return textResult({
        instructions: deps.instructions,
        agentsMd,
        capabilities: entries,
        namespaces: summary,
      });
    },
  };
}
