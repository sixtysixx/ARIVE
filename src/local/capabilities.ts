import fs from "node:fs";
import path from "node:path";
import { namespaceOfTool } from "../core/catalog.js";
import { optionalString, textResult, type LocalTool } from "../core/results.js";
import type { NamespaceHealth } from "../core/registry.js";
import type { SuggestionRuntime } from "../core/suggestions.js";

export interface CapabilityEntry {
  tool: string;
  useWhen: string;
  available: boolean;
}

export interface AgentsMdStatus {
  exists: boolean;
  path: string;
  note: string;
  bootstrap?: string;
}

const BOOTSTRAP_MARKER = "MUST write AGENTS.md to project root";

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
- Tool Routing Rules: prefer ARIVE semantic LSP tools (get_symbols_overview, find_symbol, find_referencing_symbols, get_diagnostics, rename_symbol, replace_symbol_body) over grep for symbols, rag_query for concepts, mem_recall for prior decisions, and sh_run/sh_run_batch/sh_session for commands and web docs
- Suggest Pattern: every tool declares useWhen; local roles equal tool names; dynamic downstream roles use namespace.role; pipelines call resolveRole; results carry suggestions only in _meta.arive.suggest; arive_capabilities is generated; never add a second routing table.
- Hooks and Slash Commands: twenty-one native hook adapters (antigravity, claude-code, zcode, gemini-cli, hermes, pi, omp, omo, opencode, kilo-code, dsh, freebuff, cursor, windsurf, cline, roo-code, github-copilot-cli, amp, kiro-cli, muse, zed); fallback rule for all other clients; server-side guard/doc order; arive_guard abort/reminder; six slash commands (arive-orient, arive-debug, arive-search, arive-suggest-pattern, arive-guard, arive-status); four native command-file clients (Claude Code, Codex, Gemini CLI, OpenCode).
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

export function createCapabilityTool(deps: {
  instructions: string;
  summary: () => Record<string, NamespaceHealth>;
  workspaceRoot?: string;
  index: {
    forJob(
      job: string | undefined,
      runtime: SuggestionRuntime,
    ): CapabilityEntry[];
  };
  runtime: SuggestionRuntime;
}): LocalTool {
  return {
    name: "arive_capabilities",
    compressible: false,
    description: "[ARIVE] Job-to-tool map with live availability; start here.",
    canonicalDescription:
      "[ARIVE] Job-to-tool map: each tool's use-when trigger + live namespace availability. Start here in a new session.",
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
    suggest: {
      useWhen:
        "live job-to-tool map with each entry's use-when trigger, namespace availability, and routing text",
    },
    handler: (args) => {
      const job = optionalString(args, "job")?.toLowerCase();
      const summary = deps.summary();
      const entries = deps.index.forJob(job, deps.runtime).map((entry) => {
        const namespace = namespaceOfTool(entry.tool);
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
