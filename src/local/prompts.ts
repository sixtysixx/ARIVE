import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import type { LocalTool } from "../core/results.js";
import {
  textResult,
  errorResult,
  optionalString,
  optionalNumber,
} from "../core/results.js";

export interface PromptDef {
  name: string;
  description: string;
  arguments?: { name: string; description: string; required?: boolean }[];
  render: (args: Record<string, string>) => {
    role: "user";
    content: { type: "text"; text: string };
  }[];
}

export const PROMPTS: PromptDef[] = [
  {
    name: "arive-orient",
    description: "Orient to ARIVE tools and capabilities.",
    render: () => [
      {
        role: "user",
        content: {
          type: "text",
          text: "Call arive_capabilities to list the available ARIVE tools and when to use each. Summarize the tools relevant to the current task, then call the tool suggested for it.",
        },
      },
    ],
  },
  {
    name: "arive-debug",
    description: "Debug a symptom with the ARIVE debug pipeline.",
    arguments: [
      { name: "symptom", description: "Observed failure", required: true },
    ],
    render: (a) => [
      {
        role: "user",
        content: {
          type: "text",
          text: `Call arive_reasoned_debug with ${JSON.stringify({
            symptom: a.symptom ?? "",
          })}. Follow the returned steps and suggested next tools until the cause is identified.`,
        },
      },
    ],
  },
  {
    name: "arive-search",
    description: "Search the codebase with ARIVE semantic tools.",
    arguments: [{ name: "query", description: "What to find", required: true }],
    render: (a) => [
      {
        role: "user",
        content: {
          type: "text",
          text: `Search for: ${a.query ?? ""}. Call rag_query for concepts, or search_query for exact literals; then call find_symbol on the best matches.`,
        },
      },
    ],
  },
  {
    name: "arive-suggest-pattern",
    description: "Suggest prompt patterns for a task.",
    arguments: [
      { name: "task", description: "Task description", required: true },
    ],
    render: (a) => [
      {
        role: "user",
        content: {
          type: "text",
          text: `Call suggest_pattern with ${JSON.stringify({
            task: a.task ?? "",
          })}, then call render_pattern for the recommended pattern.`,
        },
      },
    ],
  },
  {
    name: "arive-guard",
    description: "Check tool-call text with the ARIVE guard.",
    arguments: [
      {
        name: "text",
        description: "Tool call text to evaluate",
        required: true,
      },
    ],
    render: (a) => [
      {
        role: "user",
        content: {
          type: "text",
          text: `Call arive_guard with ${JSON.stringify({
            text: a.text ?? "",
          })}. If the result says abort is true, discard the tool output and re-issue the call with the reminder text.`,
        },
      },
    ],
  },
  {
    name: "arive-status",
    description: "Show ARIVE status and configuration.",
    render: () => [
      {
        role: "user",
        content: {
          type: "text",
          text: "Call arive_status to show ARIVE status and configuration.",
        },
      },
    ],
  },
];

// Resolve vendored dirs relative to this file, not cwd (gateway may run elsewhere).
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PATTERNS_DIR = path.join(HERE, "patterns");
const STRATEGIES_DIR = path.join(HERE, "strategies");
// Single source of truth: the meta-pattern lives in the patterns library
// (list_patterns/render_pattern serve it) and the suggest_pattern tool reads
// the same copy.
const SUGGEST_PATTERN_DIR = path.join(PATTERNS_DIR, "suggest_pattern");

// Token guard: list tools never dump the whole library into one prompt.
const MAX_LIST = 50;
const DESC_CHARS = 120;

export function patternNames(dir: string = PATTERNS_DIR): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

export function readPatternSystem(
  name: string,
  dir: string = PATTERNS_DIR,
): string {
  // Reject traversal: pattern names are plain snake_case dir names.
  if (!/^[a-z0-9_]+$/.test(name)) return "";
  try {
    return fs.readFileSync(path.join(dir, name, "system.md"), "utf8");
  } catch {
    return "";
  }
}

export function readStrategy(
  name: string,
  dir: string = STRATEGIES_DIR,
): { description: string; prompt: string } | null {
  if (!/^[a-z0-9_-]+$/.test(name)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8"));
  } catch {
    return null;
  }
}

export function listStrategyNames(dir: string = STRATEGIES_DIR): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .map((n) => n.replace(/\.json$/, ""))
      .sort();
  } catch {
    return [];
  }
}

export function readSuggestSystem(
  dir: string = SUGGEST_PATTERN_DIR,
): string | null {
  try {
    return fs.readFileSync(path.join(dir, "system.md"), "utf8");
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#"));
  const s = (line ?? "No description available").replace(/\s+/g, " ");
  return s.length > DESC_CHARS ? s.slice(0, DESC_CHARS - 1) + "…" : s;
}

export interface PromptToolDeps {
  readSuggestSystem?: () => string | null;
}

export function createPromptTools(deps: PromptToolDeps = {}): LocalTool[] {
  const readSuggest = deps.readSuggestSystem ?? readSuggestSystem;
  return [
    {
      name: "list_patterns",
      compressible: true,
      description:
        "List prompt patterns (name + summary), paginated; use search/limit.",
      canonicalDescription:
        "List prompt patterns (name + 1-line description), paginated. Use search/limit; never returns all ~270 at once.",
      inputSchema: {
        type: "object",
        properties: {
          search: { type: "string", description: "Filter by name substring" },
          limit: {
            type: "number",
            description: "Max results (default 25, max 50)",
          },
          offset: {
            type: "number",
            description: "Pagination offset (default 0)",
          },
        },
      },
      suggest: {
        useWhen:
          "list available prompt patterns from the vendored patterns library",
      },
      handler: async (args) => {
        const search = optionalString(args, "search")?.toLowerCase();
        const limit = Math.min(
          MAX_LIST,
          Math.max(1, Math.floor(optionalNumber(args, "limit") ?? 25)),
        );
        const offset = Math.max(
          0,
          Math.floor(optionalNumber(args, "offset") ?? 0),
        );
        const all = patternNames().filter(
          (n) => !search || n.toLowerCase().includes(search),
        );
        const page = all.slice(offset, offset + limit);
        const lines = page.map(
          (n) => `- ${n}: ${firstLine(readPatternSystem(n))}`,
        );
        lines.push(
          `\n(${page.length} shown of ${all.length} matching; offset=${offset} limit=${limit})`,
        );
        return textResult(lines.join("\n"));
      },
    },
    {
      name: "render_pattern",
      compressible: true,
      description: "Render one pattern's system.md by snake_case name.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      handler: async (args) => {
        const name = optionalString(args, "name");
        if (!name) return errorResult("name is required");
        const body = readPatternSystem(name);
        if (!body) return errorResult(`Pattern not found: ${name}`);
        return textResult(body);
      },
      suggest: {
        useWhen:
          "render a pattern's system.md content for a given pattern name",
      },
    },
    {
      name: "list_strategies",
      compressible: true,
      description: "List reasoning strategies (name + description).",
      inputSchema: { type: "object", properties: {} },
      suggest: {
        useWhen: "list available reasoning strategies",
      },
      handler: async () => {
        const names = listStrategyNames();
        return textResult(
          names
            .map((n) => `- ${n}: ${readStrategy(n)?.description ?? ""}`)
            .join("\n") || "No strategies found.",
        );
      },
    },
    {
      name: "apply_strategy",
      compressible: true,
      description: "Return a strategy's prompt text to prepend to a request.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      suggest: {
        useWhen: "get a strategy's prompt text to prepend to a request",
      },
      handler: async (args) => {
        const name = optionalString(args, "name");
        if (!name) return errorResult("name is required");
        const s = readStrategy(name);
        if (!s) return errorResult(`Strategy not found: ${name}`);
        return textResult(s.prompt);
      },
    },
    {
      name: "suggest_pattern",
      compressible: true,
      description:
        "Return the suggest_pattern meta-prompt for a task; large, explicit.",
      canonicalDescription:
        "Return the suggest_pattern meta-prompt (system+task) for a task. Large; explicit call only, ctx-compressible.",
      inputSchema: {
        type: "object",
        properties: { task: { type: "string" } },
        required: ["task"],
      },
      suggest: {
        useWhen: "suggest appropriate patterns for a task description",
      },
      handler: async (args) => {
        const task = optionalString(args, "task");
        if (!task) return errorResult("task is required");
        const system = readSuggest();
        if (system === null)
          return errorResult("suggest_pattern system.md missing");
        return textResult(`${system}\n\n# TASK\n${task}`);
      },
    },
  ];
}
