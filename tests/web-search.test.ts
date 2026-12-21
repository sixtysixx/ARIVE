import { describe, expect, test } from "bun:test";
import { createWebTools } from "../src/local/web/tools.js";
import { runWebSearch, WebSearchError } from "../src/local/web/search.js";
import { tierAProviders } from "../src/local/web/providers.js";
import { tierBProviders } from "../src/local/web/scrapers.js";
import type { WebConfig } from "../src/core/config.js";
import { isTextBlock } from "../src/core/results.js";
const cfg = (over: Partial<WebConfig> = {}): WebConfig => ({
  keyless: true,
  chain: [
    "keenable",
    "duckduckgo",
    "startpage",
    "mojeek",
    "ecosia",
    "hackernews",
    "parallel",
  ],
  timeoutMs: 8000,
  googleBrowser: false,
  ...over,
});
const providers = [...tierAProviders, ...tierBProviders];
function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function textRes(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html" },
  });
}
const ddgHtml = `<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">First</a><a class="result__snippet">Snip one</a><a class="result__a" href="https://example.com/b">Second</a><a class="result__snippet">Snip two</a>`;
describe("web_search providers", () => {
  test("duckduckgo unwraps uddg", async () => {
    const fetchFn = async () => textRes(ddgHtml);
    const r = await runWebSearch(
      { query: "x", maxResults: 5 },
      { config: cfg({ chain: ["duckduckgo"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.url).toBe("https://example.com/a");
    expect(r.results[0]!.snippet).toContain("Snip one");
    expect(r.results[1]!.title).toBe("Second");
  });
  test("mojeek/ecosia/startpage parsers", async () => {
    const mojeek = `<ul><li class="result"><a class="title" href="https://m.example/1">M1</a><p class="snippet">ms</p></li></ul>`;
    let r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ chain: ["mojeek"] }),
        env: {},
        providers,
        fetchFn: async () => textRes(mojeek),
      },
    );
    expect(r.results[0]).toMatchObject({
      title: "M1",
      url: "https://m.example/1",
      source: "mojeek",
    });
    const ecosia = `<a class="result__a" href="https://e.example/1">E1</a><span class="result__snippet">es</span>`;
    r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ chain: ["ecosia"] }),
        env: {},
        providers,
        fetchFn: async () => textRes(ecosia),
      },
    );
    expect(r.results[0]).toMatchObject({ title: "E1", source: "ecosia" });
    const sp = `<h3><a class="w-gl__result-title" href="https://s.example/1">S1</a></h3><p class="w-gl__description">ss</p>`;
    r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ chain: ["startpage"] }),
        env: {},
        providers,
        fetchFn: async () => textRes(sp),
      },
    );
    expect(r.results[0]).toMatchObject({ title: "S1", source: "startpage" });
  });
  test("hackernews mapping + recency", async () => {
    let seenUrl = "";
    const fetchFn = async (url: string | URL) => {
      seenUrl = String(url);
      return jsonRes({
        hits: [
          {
            title: "HN1",
            objectID: "42",
            created_at: "2024-01-01",
            story_text: "hi",
          },
        ],
      });
    };
    const r = await runWebSearch(
      { query: "x", maxResults: 5, recency: "week" },
      { config: cfg({ chain: ["hackernews"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.url).toBe("https://news.ycombinator.com/item?id=42");
    expect(r.results[0]!.publishedDate).toBe("2024-01-01");
    expect(seenUrl).toContain("created_at_timestamp");
  });
  test("keenable mapping and 429 fallback", async () => {
    const ok = async () =>
      jsonRes({
        results: [{ title: "K1", url: "https://k.example/1", snippet: "ks" }],
      });
    let r = await runWebSearch(
      { query: "x", maxResults: 5 },
      { config: cfg({ chain: ["keenable"] }), env: {}, providers, fetchFn: ok },
    );
    expect(r.results[0]).toMatchObject({ title: "K1", source: "keenable" });
    const fetchFn = async (url: string | URL) =>
      String(url).includes("keenable") ? jsonRes({}, 429) : textRes(ddgHtml);
    r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ chain: ["keenable", "duckduckgo"] }),
        env: {},
        providers,
        fetchFn,
      },
    );
    expect(r.provider).toBe("duckduckgo");
    expect(r.attempts[0]!.provider).toBe("keenable");
    expect(r.attempts[0]!.error).toContain("429");
  });
  test("timeout falls through", async () => {
    const fetchFn = (url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        const sig = init?.signal;
        if (sig)
          sig.addEventListener("abort", () =>
            rej(new DOMException("aborted", "AbortError")),
          );
      });
    const wrapped = async (url: string | URL, init?: RequestInit) =>
      String(url).includes("keenable") ? fetchFn(url, init) : textRes(ddgHtml);
    const r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ chain: ["keenable", "duckduckgo"], timeoutMs: 50 }),
        env: {},
        providers,
        fetchFn: wrapped,
      },
    );
    expect(r.provider).toBe("duckduckgo");
  });
  test("keyless=false gates, forced bypasses", async () => {
    let ddgCalled = false;
    const fetchFn = async (url: string | URL) => {
      if (String(url).includes("duckduckgo")) ddgCalled = true;
      return textRes(ddgHtml);
    };
    await expect(
      runWebSearch(
        { query: "x", maxResults: 5 },
        {
          config: cfg({ keyless: false, chain: ["duckduckgo", "exa"] }),
          env: {},
          providers,
          fetchFn,
        },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
    expect(ddgCalled).toBe(false);
    const r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ keyless: false }),
        env: {},
        providers,
        fetchFn,
        forcedProvider: "duckduckgo",
      },
    );
    expect(r.provider).toBe("duckduckgo");
    const exaFetch = async () =>
      jsonRes({
        results: [{ title: "Ex", url: "https://ex.example/1", text: "t" }],
      });
    const r2 = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ keyless: false, chain: ["exa"] }),
        env: { EXA_API_KEY: "k" },
        providers,
        fetchFn: exaFetch,
      },
    );
    expect(r2.provider).toBe("exa");
  });
  test("dedup/cap and tool clamping + all-fail errorResult", async () => {
    const dup = async () =>
      jsonRes({
        results: [
          { title: "A", url: "https://a.example/1" },
          { title: "A2", url: "https://a.example/1" },
          { title: "B", url: "https://a.example/2" },
        ],
      });
    const r = await runWebSearch(
      { query: "x", maxResults: 1 },
      {
        config: cfg({ chain: ["keenable"] }),
        env: {},
        providers,
        fetchFn: dup,
      },
    );
    expect(r.results).toHaveLength(1);
    const tools = createWebTools(cfg({ chain: ["keenable"] }), {
      fetchFn: dup,
    });
    const ws = tools.find((t) => t.name === "web_search")!;
    const res99 = await ws.handler({ query: "x", max_results: 99 });
    const blk99 = res99.content[0];
    const out = JSON.parse(isTextBlock(blk99) ? blk99.text : "") as {
      results: unknown[];
    };
    expect(out.results.length).toBeLessThanOrEqual(20);
    const failTools = createWebTools(cfg({ chain: ["keenable"] }), {
      fetchFn: async () => jsonRes({}, 500),
    });
    const failOut = await failTools
      .find((t) => t.name === "web_search")!
      .handler({ query: "x" });
    expect(failOut.isError).toBe(true);
    expect(
      JSON.parse(
        isTextBlock(failOut.content[0]) ? failOut.content[0].text : "",
      ),
    ).toHaveProperty("attempts");
  });
});

describe("live-verified provider shapes (2026-12-13)", () => {
  test("keenable hits api.keenable.ai with query/max_results and X-Keenable-Title", async () => {
    let seenUrl = "";
    let seenTitle: string | null = null;
    const seenTitleBox = {
      get value() {
        return seenTitle;
      },
    };
    const fetchFn = async (url: string | URL, init?: RequestInit) => {
      seenUrl = String(url);
      seenTitle = new Headers(init?.headers).get("x-keenable-title");
      return jsonRes({
        results: [{ title: "K", url: "https://k.example/1", snippet: "s" }],
      });
    };
    const r = await runWebSearch(
      { query: "bun runtime", maxResults: 3 },
      { config: cfg({ chain: ["keenable"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.title).toBe("K");
    expect(seenUrl).toContain(
      "api.keenable.ai/v1/search/public?query=bun%20runtime&max_results=3",
    );
    expect(seenTitleBox.value).toBe("arive-mcp");
  });
  test("parallel hits the free MCP endpoint with objective+search_queries and maps excerpts/publish_date", async () => {
    let body = "";
    let seenUrl = "";
    const fetchFn = async (url: string | URL, init?: RequestInit) => {
      seenUrl = String(url);
      body = String(init?.body ?? "");
      const payload = {
        results: [
          {
            url: "https://p.example/1",
            title: "P1",
            publish_date: "2026-01-01",
            excerpts: ["excerpt one"],
          },
        ],
      };
      return jsonRes({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
      });
    };
    const r = await runWebSearch(
      { query: "bun runtime", maxResults: 3 },
      { config: cfg({ chain: ["parallel"] }), env: {}, providers, fetchFn },
    );
    expect(seenUrl).toBe("https://mcp.parallel.ai/mcp");
    expect(body).toContain('"objective":"bun runtime"');
    expect(body).toContain('"search_queries":["bun runtime"]');
    expect(body).not.toContain("max_results");
    expect(r.results[0]).toMatchObject({
      title: "P1",
      url: "https://p.example/1",
      snippet: "excerpt one",
      publishedDate: "2026-01-01",
      source: "parallel",
    });
  });
});
