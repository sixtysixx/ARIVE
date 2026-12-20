import type { Suggestion } from "./suggest.js";
import type {
  CallToolResult,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";

export type JsonObject = Record<string, unknown>;

export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface LocalTool {
  name: string;
  /** Concise tool description kept under 80 characters. */
  description: string;
  /**
   * Full single-line description preserved in `_meta.arive.description` when
   * `description` is abbreviated for compact tool listings.
   */
  canonicalDescription?: string;
  inputSchema: JsonSchemaObject;
  handler: (args: JsonObject) => Promise<CallToolResult> | CallToolResult;
  /** Set false to keep this tool's payload out of a `ctx:` envelope. */
  compressible?: boolean;
  /** MCP tool annotations (hints). */
  annotations?: ToolAnnotations;
  /** Routing contract: when to call this tool and what follows it. */
  suggest: {
    useWhen: string;
    /** Role ids suggested after a successful call. */
    next?: string[];
    /** Role ids suggested after an error; defaults to arive_capabilities. */
    onError?: string[];
    /** Static arguments included with the suggestion. */
    args?: JsonObject;
  };
}

export function textResult(value: unknown): CallToolResult {
  const text =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: "text", text }] };
}

export function errorResult(
  message: string,
  extra?: JsonObject,
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: message, ...(extra ?? {}) }, null, 2),
      },
    ],
  };
}
export function withSuggestions(
  result: CallToolResult,
  suggestions: readonly Suggestion[],
): CallToolResult {
  if (suggestions.length === 0) return result;
  const meta = (result._meta ?? {}) as {
    arive?: { suggest?: Suggestion[] };
  };
  const arive = meta.arive ?? {};
  arive.suggest = suggestions.map((s) => ({
    tool: s.tool,
    reason: s.reason,
    ...(s.args ? { args: s.args } : {}),
  }));
  meta.arive = arive;
  result._meta = meta;
  return result;
}

export function isTextBlock(
  block: unknown,
): block is { type: "text"; text: string } {
  return (
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "text" &&
    typeof (block as { text?: unknown }).text === "string"
  );
}

export function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null
    ? (value as JsonObject)
    : {};
}

export function requireString(
  args: JsonObject,
  key: string,
  tool: string,
): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      `'${key}' is required for ${tool} and must be a non-empty string`,
    );
  }
  return value;
}

export function optionalString(
  args: JsonObject,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function optionalNumber(
  args: JsonObject,
  key: string,
): number | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === "") return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

export function optionalBoolean(
  args: JsonObject,
  key: string,
): boolean | undefined {
  const value = args[key];
  return typeof value === "boolean" ? value : undefined;
}
