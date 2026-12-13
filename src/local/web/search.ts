import type { WebConfig } from "../../core/config.js";
import type {
  FetchFn,
  SearchProvider,
  SearchQuery,
  SearchResult,
} from "./types.js";
export interface Attempt {
  provider: string;
  error?: string;
}
export class WebSearchError extends Error {
  attempts: Attempt[];
  constructor(attempts: Attempt[]) {
    super("web_search failed: all providers exhausted");
    this.name = "WebSearchError";
    this.attempts = attempts;
  }
}
export async function runWebSearch(
  q: SearchQuery,
  opts: {
    config: WebConfig;
    env: Record<string, string | undefined>;
    providers: SearchProvider[];
    forcedProvider?: string;
    fetchFn?: FetchFn;
  },
): Promise<{ results: SearchResult[]; provider: string; attempts: Attempt[] }> {
  const attempts: Attempt[] = [];
  const candidates = opts.forcedProvider
    ? [opts.forcedProvider]
    : opts.config.chain;
  for (const id of candidates) {
    const p = opts.providers.find((x) => x.id === id);
    if (!p) {
      if (opts.forcedProvider)
        throw new WebSearchError([{ provider: id, error: "unknown provider" }]);
      attempts.push({ provider: id, error: "unknown provider" });
      continue;
    }
    if (!p.configured(opts.env)) {
      attempts.push({ provider: id, error: "not configured" });
      continue;
    }
    if (!opts.config.keyless && p.keyless && !opts.forcedProvider) {
      attempts.push({ provider: id, error: "keyless disabled" });
      continue;
    }
    try {
      const results = await p.search(q, {
        timeoutMs: opts.config.timeoutMs,
        fetchFn: opts.fetchFn ?? (fetch as FetchFn),
        env: opts.env,
        googleBrowser: opts.config.googleBrowser,
      });
      if (!results.length) {
        attempts.push({ provider: id, error: "no results" });
        continue;
      }
      const seen = new Set<string>();
      const deduped: SearchResult[] = [];
      for (const r of results) {
        if (seen.has(r.url)) continue;
        seen.add(r.url);
        deduped.push(r);
        if (deduped.length >= q.maxResults) break;
      }
      return { results: deduped, provider: id, attempts };
    } catch (e) {
      attempts.push({
        provider: id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  throw new WebSearchError(attempts);
}
