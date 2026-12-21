import type { WebConfig } from "../../core/config.js";
import {
  errorResult,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requireString,
  textResult,
  type LocalTool,
} from "../../core/results.js";
import { tierAProviders } from "./providers.js";
import { tierBProviders } from "./scrapers.js";
import { runWebSearch, WebSearchError } from "./search.js";
import { readUrl } from "./read.js";
import type { FetchFn, Recency } from "./types.js";
const RECENCIES: Recency[] = ["day", "week", "month", "year"];
export function createWebTools(
  config: WebConfig,
  deps?: { fetchFn?: FetchFn },
): LocalTool[] {
  const providers = [...tierAProviders, ...tierBProviders];
  return [
    {
      name: "web_search",
      description:
        "[WEB] Search the public web for current info; use read_url for URLs.",
      canonicalDescription:
        "[WEB] Search the public web (keyless providers, sequential fallback) for current/external info. Known URL → read_url; local files/code → read/search_query.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string" },
          max_results: { type: "number", default: 5 },
          provider: { type: "string" },
          recency: { type: "string", enum: RECENCIES },
        },
        required: ["query"],
      },
      suggest: {
        useWhen:
          "search the public web (keyless providers with fallback) for current/external information",
      },
      handler: async (args) => {
        const query = requireString(args, "query", "web_search");
        const maxResults = Math.max(
          1,
          Math.min(20, Math.floor(optionalNumber(args, "max_results") ?? 5)),
        );
        const recRaw = optionalString(args, "recency");
        let recency: Recency | undefined;
        if (recRaw) {
          if (!(RECENCIES as string[]).includes(recRaw))
            return errorResult(`invalid recency '${recRaw}'`);
          recency = recRaw as Recency;
        }
        try {
          const r = await runWebSearch(
            { query, maxResults, recency },
            {
              config,
              env: process.env,
              providers,
              forcedProvider: optionalString(args, "provider"),
              fetchFn: deps?.fetchFn,
            },
          );
          return textResult({
            query,
            provider: r.provider,
            results: r.results,
            attempts: r.attempts,
          });
        } catch (e) {
          if (e instanceof WebSearchError)
            return errorResult("web_search failed: all providers exhausted", {
              attempts: e.attempts,
            });
          return errorResult(e instanceof Error ? e.message : String(e));
        }
      },
    },
    {
      name: "read_url",
      description: "[WEB] Fetch a known http(s) URL as clean Markdown.",
      canonicalDescription:
        "[WEB] Fetch a known http(s) URL as clean Markdown (Jina Reader, local fallback). Discovering URLs → web_search; local files → read.",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string" },
          use_reader: { type: "boolean", default: true },
        },
        required: ["url"],
      },
      suggest: {
        useWhen:
          "fetch a known http(s) URL and return clean Markdown (Jina Reader, local fallback)",
      },
      handler: async (args) => {
        const url = requireString(args, "url", "read_url");
        const useReader = optionalBoolean(args, "use_reader") ?? true;
        try {
          const r = await readUrl(url, {
            useReader,
            timeoutMs: Math.max(config.timeoutMs, 15000),
            env: process.env,
            fetchFn: deps?.fetchFn,
          });
          return textResult({
            url,
            finalUrl: r.finalUrl,
            source: r.source,
            markdown: r.markdown,
          });
        } catch (e) {
          return errorResult(e instanceof Error ? e.message : String(e));
        }
      },
    },
  ];
}
