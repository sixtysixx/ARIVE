import { fetchJson, fetchText } from "./http.js";
import {
  ProviderError,
  asArray,
  asRecord,
  str,
  type SearchProvider,
  type SearchResult,
} from "./types.js";
function map(
  id: string,
  arr: unknown[],
  q: { maxResults: number },
): SearchResult[] {
  const out: SearchResult[] = [];
  for (const item of arr) {
    const r = asRecord(item);
    const title = str(r.title) || str(r.name);
    const url = str(r.url) || str(r.link);
    if (!url) continue;
    out.push({
      title,
      url,
      snippet:
        str(r.snippet) ||
        str(r.description) ||
        str(r.excerpt) ||
        str(r.text) ||
        str(asArray(r.excerpts)[0]).slice(0, 500),
      source: id,
      ...(str(r.publishedDate) || str(r.published_date) || str(r.publish_date)
        ? {
            publishedDate:
              str(r.publishedDate) || str(r.published_date) || str(r.publish_date),
          }
        : {}),
    });
    if (out.length >= q.maxResults) break;
  }
  return out;
}
export const keenableProvider: SearchProvider = {
  id: "keenable",
  keyless: true,
  configured: () => true,
  async search(q, ctx) {
    // Verified live 2026-12-13: api.keenable.ai, query/max_results params, X-Keenable-Title required for token-less requests.
    const url = `https://api.keenable.ai/v1/search/public?query=${encodeURIComponent(q.query)}&max_results=${q.maxResults}`;
    const data = asRecord(
      await fetchJson(url, {
        timeoutMs: ctx.timeoutMs,
        fetchFn: ctx.fetchFn,
        headers: {
          "X-Keenable-Title": "arive-mcp",
          "User-Agent": "arive-mcp/1.0 (web_search)",
        },
      }),
    );
    const arr = asArray(data.results).length
      ? asArray(data.results)
      : asArray(data.data).length
        ? asArray(data.data)
        : asArray(data.items);
    return map("keenable", arr, q);
  },
};
export const parallelProvider: SearchProvider = {
  id: "parallel",
  keyless: true,
  configured: () => true,
  async search(q, ctx) {
    const env = ctx.env ?? {};
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (env.PARALLEL_API_KEY)
      headers.Authorization = `Bearer ${env.PARALLEL_API_KEY}`;
    const tryCall = async (method: string, args: unknown) => {
      const data = asRecord(
        await fetchJson("https://search.parallel.ai/mcp", {
          timeoutMs: ctx.timeoutMs,
          fetchFn: ctx.fetchFn,
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "web_search", arguments: args },
          }),
        }),
      );
      void method;
      return data;
    };
    let data: Record<string, unknown>;
    try {
      // Verified live 2026-12-13: web_search requires objective + search_queries; response text is JSON {results:[{url,title,publish_date,excerpts[]}]}.
      data = await tryCall("tools/call", {
        objective: q.query,
        search_queries: [q.query],
        max_results: q.maxResults,
      });
    } catch (e) {
      if (e instanceof ProviderError && e.status && e.status < 500) throw e;
      throw e;
    }
    const result = asRecord(data.result);
    const content = asArray(result.content);
    for (const c of content) {
      const rec = asRecord(c);
      const text = str(rec.text);
      if (!text) continue;
      try {
        const parsed: unknown = JSON.parse(text);
        if (Array.isArray(parsed)) return map("parallel", parsed, q);
        const pr = asRecord(parsed);
        const arr = asArray(pr.results).length
          ? asArray(pr.results)
          : asArray(pr.data);
        if (arr.length) return map("parallel", arr, q);
      } catch {
        /* text lines */
      }
      const lines = text.split("\n").filter((l) => /https?:\/\//.test(l));
      const mapped = lines
        .map((l) => {
          const m = l.match(/https?:\/\/\S+/);
          return { title: l.slice(0, 120), url: m ? m[0] : "", snippet: l };
        })
        .filter((x) => x.url);
      if (mapped.length) return map("parallel", mapped, q);
    }
    // fallback shape: result directly array-ish
    const arr = asArray(result.results);
    if (arr.length) return map("parallel", arr, q);
    return [];
  },
};
export const hackernewsProvider: SearchProvider = {
  id: "hackernews",
  keyless: true,
  configured: () => true,
  async search(q, ctx) {
    let url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q.query)}&hitsPerPage=${q.maxResults}`;
    if (q.recency) {
      const win = { day: 86400, week: 604800, month: 2592000, year: 31536000 }[
        q.recency
      ];
      const since = Math.floor(Date.now() / 1000) - win;
      url += `&numericFilters=created_at_timestamp>${since}`;
    }
    const data = asRecord(
      await fetchJson(url, { timeoutMs: ctx.timeoutMs, fetchFn: ctx.fetchFn }),
    );
    return asArray(data.hits)
      .map((h) => {
        const r = asRecord(h);
        const oid = str(r.objectID);
        return {
          title: str(r.title) || str(r.story_title),
          url:
            str(r.url) ||
            (oid ? `https://news.ycombinator.com/item?id=${oid}` : ""),
          snippet: (str(r.comment_text) || str(r.story_text)).replace(
            /<[^>]+>/g,
            "",
          ),
          source: "hackernews",
          ...(str(r.created_at) ? { publishedDate: str(r.created_at) } : {}),
        };
      })
      .filter((x) => x.url)
      .slice(0, q.maxResults);
  },
};
export const exaProvider: SearchProvider = {
  id: "exa",
  keyless: false,
  configured: (e) => !!e.EXA_API_KEY,
  async search(q, ctx) {
    const data = asRecord(
      await fetchJson("https://api.exa.ai/search", {
        timeoutMs: ctx.timeoutMs,
        fetchFn: ctx.fetchFn,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ctx.env?.EXA_API_KEY ?? "",
        },
        body: JSON.stringify({
          query: q.query,
          numResults: q.maxResults,
          type: "auto",
        }),
      }),
    );
    return map("exa", asArray(data.results), q);
  },
};
export const firecrawlProvider: SearchProvider = {
  id: "firecrawl",
  keyless: false,
  configured: (e) => !!(e.FIRECRAWL_API_KEY || e.FIRECRAWL_BASE_URL),
  async search(q, ctx) {
    const base = (
      ctx.env?.FIRECRAWL_BASE_URL ?? "https://api.firecrawl.dev/v2"
    ).replace(/\/$/, "");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (ctx.env?.FIRECRAWL_API_KEY)
      headers.Authorization = `Bearer ${ctx.env.FIRECRAWL_API_KEY}`;
    const data = asRecord(
      await fetchJson(`${base}/search`, {
        timeoutMs: ctx.timeoutMs,
        fetchFn: ctx.fetchFn,
        method: "POST",
        headers,
        body: JSON.stringify({ query: q.query, limit: q.maxResults }),
      }),
    );
    const d = asRecord(data.data);
    const arr = asArray(d.web).length ? asArray(d.web) : asArray(data.data);
    return map("firecrawl", arr, q);
  },
};
export const perplexityProvider: SearchProvider = {
  id: "perplexity",
  keyless: false,
  configured: (e) => !!e.PERPLEXITY_API_KEY,
  async search(q, ctx) {
    const data = asRecord(
      await fetchJson("https://api.perplexity.ai/chat/completions", {
        timeoutMs: ctx.timeoutMs,
        fetchFn: ctx.fetchFn,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ctx.env?.PERPLEXITY_API_KEY ?? ""}`,
        },
        body: JSON.stringify({
          model: "sonar",
          messages: [
            {
              role: "user",
              content: `${q.query} Return JSON array of {title,url,snippet}.`,
            },
          ],
        }),
      }),
    );
    const choices = asArray(data.choices);
    const msg = asRecord(asRecord(choices[0]).message);
    const content = str(msg.content);
    try {
      const parsed: unknown = JSON.parse(content);
      if (!Array.isArray(parsed))
        throw new ProviderError("perplexity: expected JSON array");
      return map("perplexity", parsed, q);
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError("perplexity: failed to parse JSON array");
    }
  },
};
export const tierAProviders: SearchProvider[] = [
  keenableProvider,
  parallelProvider,
  hackernewsProvider,
  exaProvider,
  firecrawlProvider,
  perplexityProvider,
];
