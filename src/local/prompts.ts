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
  render: (
    args: Record<string, string>,
  ) => { role: string; content: { type: "text"; text: string } }[];
}

export const PROMPTS: PromptDef[] = [
  {
    name: "arive-orient",
    description: "Orient to ARIVE capabilities.",
    render: () => [
      {
        role: "user",
        content: {
          type: "text",
          text: "Call arive_capabilities and summarize available tools.",
        },
      },
    ],
  },
  {
    name: "arive-debug",
    description: "Debug a symptom with ARIVE.",
    arguments: [
      { name: "symptom", description: "Observed failure", required: true },
    ],
    render: (a) => [
      {
        role: "user",
        content: { type: "text", text: `Debug: ${a.symptom ?? ""}` },
      },
    ],
  },
  {
    name: "arive-search",
    description: "Search the codebase.",
    arguments: [{ name: "query", description: "What to find", required: true }],
    render: (a) => [
      {
        role: "user",
        content: { type: "text", text: `Find: ${a.query ?? ""}` },
      },
    ],
  },
  {
    name: "arive-suggest-pattern",
    description: "Suggest a prompt pattern for a task.",
    arguments: [
      { name: "task", description: "Task description", required: true },
    ],
    render: (a) => [
      {
        role: "user",
        content: {
          type: "text",
          text: `Call suggest_pattern with task: ${a.task ?? ""}`,
        },
      },
    ],
  },
];

// Resolve vendored dirs relative to this file, not cwd (gateway may run elsewhere).
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PATTERNS_DIR = path.join(HERE, "patterns");
const STRATEGIES_DIR = path.join(HERE, "strategies");
const SUGGEST_PATTERN_DIR = path.join(HERE, "suggest_pattern");

// Token guard: list tools never dump the whole library into one prompt.
const MAX_LIST = 50;
const DESC_CHARS = 120;

function patternNames(): string[] {
  try {
    return fs
      .readdirSync(PATTERNS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function readPatternSystem(name: string): string {
  // Reject traversal: pattern names are plain snake_case dir names.
  if (!/^[a-z0-9_]+$/.test(name)) return "";
  try {
    return fs.readFileSync(path.join(PATTERNS_DIR, name, "system.md"), "utf8");
  } catch {
    return "";
  }
}

function readStrategy(
  name: string,
): { description: string; prompt: string } | null {
  if (!/^[a-z0-9_-]+$/.test(name)) return null;
  try {
    return JSON.parse(
      fs.readFileSync(path.join(STRATEGIES_DIR, `${name}.json`), "utf8"),
    );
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

export function createPromptTools(): LocalTool[] {
  return [
    {
      name: "list_patterns",
      compressible: true,
      description:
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
    },
    {
      name: "list_strategies",
      compressible: true,
      description: "List reasoning strategies (name + description).",
      inputSchema: { type: "object", properties: {} },
      handler: async () => {
        let names: string[] = [];
        try {
          names = fs
            .readdirSync(STRATEGIES_DIR)
            .filter((n) => n.endsWith(".json"))
            .map((n) => n.replace(/\.json$/, ""))
            .sort();
        } catch {}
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
        "Return the suggest_pattern meta-prompt for a task (system prompt + task). Large by design; only returned on explicit call and ctx-compressible.",
      inputSchema: {
        type: "object",
        properties: { task: { type: "string" } },
        required: ["task"],
      },
      handler: async (args) => {
        const task = optionalString(args, "task");
        if (!task) return errorResult("task is required");
        let system: string;
        try {
          system = fs.readFileSync(
            path.join(SUGGEST_PATTERN_DIR, "system.md"),
            "utf8",
          );
        } catch {
          return errorResult("suggest_pattern system.md missing");
        }
        return textResult(`${system}\n\n# TASK\n${task}`);
      },
    },
  ];
}
