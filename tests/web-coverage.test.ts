import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createWebTools } from "../src/local/web/tools.js";
import { runWebSearch, WebSearchError } from "../src/local/web/search.js";
import { tierAProviders } from "../src/local/web/providers.js";
import {
  tierBProviders,
  googleProvider,
  decodeEntities,
  cleanText,
} from "../src/local/web/scrapers.js";
import { fetchJson, fetchText } from "../src/local/web/http.js";
import { readUrl } from "../src/local/web/read.js";
import { ProviderError } from "../src/local/web/types.js";
import type { WebConfig } from "../src/core/config.js";
const cfg = (over: Partial<WebConfig> = {}): WebConfig => ({
  keyless: true,
  chain: ["keenable"],
  timeoutMs: 8000,
  googleBrowser: false,
  ...over,
});
const providers = [...tierAProviders, ...tierBProviders];
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const textRes = (body: string, status = 200, ct = "text/html") =>
  new Response(body, { status, headers: { "content-type": ct } });

describe("http helpers", () => {
  test("invalid JSON throws ProviderError", async () => {
    await expect(
      fetchJson("https://x.example/", {
        timeoutMs: 1000,
        fetchFn: async () => textRes("not json"),
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });
  test("network error wrapped as ProviderError", async () => {
    await expect(
      fetchText("https://x.example/", {
        timeoutMs: 1000,
        fetchFn: async () => {
          throw new Error("boom net");
        },
      }),
    ).rejects.toThrow("boom net");
  });
  test("non-Error throw wrapped", async () => {
    await expect(
      fetchText("https://x.example/", {
        timeoutMs: 1000,
        fetchFn: async () => {
          throw "plain";
        },
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("keenable fallback arrays", () => {
  test("data array", async () => {
    const r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ chain: ["keenable"] }),
        env: {},
        providers,
        fetchFn: async () =>
          jsonRes({ data: [{ title: "D", url: "https://d.example/1" }] }),
      },
    );
    expect(r.results[0]!.title).toBe("D");
  });
  test("items array", async () => {
    const r = await runWebSearch(
      { query: "x", maxResults: 5 },
      {
        config: cfg({ chain: ["keenable"] }),
        env: {},
        providers,
        fetchFn: async () =>
          jsonRes({ items: [{ title: "I", url: "https://i.example/1" }] }),
      },
    );
    expect(r.results[0]!.title).toBe("I");
  });
});

describe("parallel branches", () => {
  const wrap = (text: string) =>
    jsonRes({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text }] },
    });
  test("auth header when PARALLEL_API_KEY set", async () => {
    const authBox = { v: null as string | null };
    const fetchFn = async (_u: string | URL, init?: RequestInit) => {
      authBox.v = new Headers(init?.headers).get("authorization");
      return wrap(
        JSON.stringify({
          results: [{ title: "P", url: "https://p.example/1" }],
        }),
      );
    };
    await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel"] }),
        env: { PARALLEL_API_KEY: "pk" },
        providers,
        fetchFn,
      },
    );
    expect(authBox.v).toBe("Bearer pk");
  });
  test("array payload", async () => {
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel"] }),
        env: {},
        providers,
        fetchFn: async () =>
          wrap(JSON.stringify([{ title: "A", url: "https://a.example/1" }])),
      },
    );
    expect(r.results[0]!.title).toBe("A");
  });
  test("data array payload", async () => {
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel"] }),
        env: {},
        providers,
        fetchFn: async () =>
          wrap(
            JSON.stringify({
              data: [{ title: "D", url: "https://d.example/1" }],
            }),
          ),
      },
    );
    expect(r.results[0]!.title).toBe("D");
  });
  test("plain text lines fallback", async () => {
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel"] }),
        env: {},
        providers,
        fetchFn: async () =>
          wrap("Result one https://t.example/1\nno link here"),
      },
    );
    expect(r.results[0]!.url).toBe("https://t.example/1");
  });
  test("empty content -> no results -> chain advances", async () => {
    const fetchFn = async (u: string | URL) =>
      String(u).includes("parallel")
        ? wrap("")
        : textRes(`<a class="result__a" href="https://ddg.example/1">D</a>`);
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel", "duckduckgo"] }),
        env: {},
        providers,
        fetchFn,
      },
    );
    expect(r.provider).toBe("duckduckgo");
    expect(r.attempts[0]).toMatchObject({
      provider: "parallel",
      error: "no results",
    });
  });
  test("result.results fallback shape", async () => {
    const fetchFn = async () =>
      jsonRes({
        jsonrpc: "2.0",
        id: 1,
        result: { results: [{ title: "R", url: "https://r.example/1" }] },
      });
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["parallel"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.title).toBe("R");
  });
  test("provider error propagates", async () => {
    await expect(
      runWebSearch(
        { query: "x", maxResults: 3 },
        {
          config: cfg({ chain: ["parallel"] }),
          env: {},
          providers,
          fetchFn: async () => jsonRes({}, 503),
        },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
  });
  test("hits the free mcp.parallel.ai endpoint without unsupported max_results", async () => {
    const seen = { url: "", accept: "", body: "" };
    const fetchFn = async (u: string | URL, init?: RequestInit) => {
      seen.url = String(u);
      seen.accept = new Headers(init?.headers).get("accept") ?? "";
      seen.body = String(init?.body ?? "");
      return textRes(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ results: [{ title: "Free", url: "https://f.example/1" }] }) }] } })}\n\n`,
        200,
        "text/event-stream",
      );
    };
    const r = await runWebSearch(
      { query: "free search", maxResults: 3 },
      { config: cfg({ chain: ["parallel"] }), env: {}, providers, fetchFn },
    );
    expect(seen.url).toBe("https://mcp.parallel.ai/mcp");
    expect(seen.accept).toContain("text/event-stream");
    expect(seen.body).toContain('"objective":"free search"');
    expect(seen.body).toContain('"search_queries":["free search"]');
    expect(seen.body).not.toContain("max_results");
    expect(r.results[0]!.title).toBe("Free");
  });
  test("SSE frames starting with data: are parsed", async () => {
    const fetchFn = async () =>
      textRes(
        `data: ${JSON.stringify({ result: { content: [{ text: JSON.stringify([{ title: "S", url: "https://s.example/1" }]) }] } })}\n\n`,
        200,
        "text/event-stream",
      );
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["parallel"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.title).toBe("S");
  });
  test("invalid SSE and plain JSON responses fail cleanly", async () => {
    await expect(
      runWebSearch(
        { query: "x", maxResults: 3 },
        {
          config: cfg({ chain: ["parallel"] }),
          env: {},
          providers,
          fetchFn: async () =>
            textRes("event: message\n", 200, "text/event-stream"),
        },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
    await expect(
      runWebSearch(
        { query: "x", maxResults: 3 },
        {
          config: cfg({ chain: ["parallel"] }),
          env: {},
          providers,
          fetchFn: async () =>
            textRes("event: message\ndata: not-json", 200, "text/event-stream"),
        },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
    await expect(
      runWebSearch(
        { query: "x", maxResults: 3 },
        {
          config: cfg({ chain: ["parallel"] }),
          env: {},
          providers,
          fetchFn: async () => textRes("not-json", 200, "application/json"),
        },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
  });
  test("JSON-RPC errors and MCP isError results surface as provider errors", async () => {
    const rpcError = async () =>
      jsonRes({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: "rate limited" },
      });
    const err1 = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel"] }),
        env: {},
        providers,
        fetchFn: rpcError,
      },
    ).catch((e: unknown) => e);
    expect(err1).toBeInstanceOf(WebSearchError);
    expect((err1 as WebSearchError).attempts[0]!.error).toContain(
      "rate limited",
    );

    const isErr = async () =>
      jsonRes({
        jsonrpc: "2.0",
        id: 1,
        result: {
          isError: true,
          content: [{ type: "text", text: "bad args" }],
        },
      });
    const err2 = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel"] }),
        env: {},
        providers,
        fetchFn: isErr,
      },
    ).catch((e: unknown) => e);
    expect((err2 as WebSearchError).attempts[0]!.error).toContain("bad args");

    const isErrEmpty = async () =>
      jsonRes({
        jsonrpc: "2.0",
        id: 1,
        result: { isError: true, content: [] },
      });
    const err3 = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["parallel"] }),
        env: {},
        providers,
        fetchFn: isErrEmpty,
      },
    ).catch((e: unknown) => e);
    expect((err3 as WebSearchError).attempts[0]!.error).toContain(
      "tool call failed",
    );
  });
});

describe("credentialed providers", () => {
  test("exa maps results", async () => {
    const keyBox = { v: null as string | null };
    const fetchFn = async (_u: string | URL, init?: RequestInit) => {
      keyBox.v = new Headers(init?.headers).get("x-api-key");
      return jsonRes({
        results: [
          {
            title: "E",
            url: "https://e.example/1",
            text: "et",
            publishedDate: "2026-02-02",
          },
        ],
      });
    };
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["exa"] }),
        env: { EXA_API_KEY: "ek" },
        providers,
        fetchFn,
      },
    );
    expect(keyBox.v).toBe("ek");
    expect(r.results[0]).toMatchObject({
      title: "E",
      snippet: "et",
      publishedDate: "2026-02-02",
    });
  });
  test("firecrawl data.web + base url + auth", async () => {
    let url = "";
    const authBox = { v: null as string | null };
    const fetchFn = async (u: string | URL, init?: RequestInit) => {
      url = String(u);
      authBox.v = new Headers(init?.headers).get("authorization");
      return jsonRes({
        data: {
          web: [{ title: "F", url: "https://f.example/1", description: "fd" }],
        },
      });
    };
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["firecrawl"] }),
        env: {
          FIRECRAWL_API_KEY: "fk",
          FIRECRAWL_BASE_URL: "https://fc.example/v2/",
        },
        providers,
        fetchFn,
      },
    );
    expect(url).toBe("https://fc.example/v2/search");
    expect(authBox.v).toBe("Bearer fk");
    expect(r.results[0]).toMatchObject({ title: "F", snippet: "fd" });
  });
  test("firecrawl data array fallback, no key", async () => {
    const fetchFn = async () =>
      jsonRes({ data: [{ title: "F2", url: "https://f2.example/1" }] });
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["firecrawl"] }),
        env: { FIRECRAWL_BASE_URL: "https://fc.example/v2" },
        providers,
        fetchFn,
      },
    );
    expect(r.results[0]!.title).toBe("F2");
  });
  test("perplexity maps JSON array", async () => {
    const content = JSON.stringify([
      { title: "PP", url: "https://pp.example/1", snippet: "ps" },
    ]);
    const fetchFn = async () =>
      jsonRes({ choices: [{ message: { content } }] });
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["perplexity"] }),
        env: { PERPLEXITY_API_KEY: "pk" },
        providers,
        fetchFn,
      },
    );
    expect(r.results[0]).toMatchObject({ title: "PP", snippet: "ps" });
  });
  test("perplexity non-array throws ProviderError", async () => {
    const fetchFn = async () =>
      jsonRes({ choices: [{ message: { content: "{}" } }] });
    await expect(
      runWebSearch(
        { query: "x", maxResults: 3 },
        {
          config: cfg({ chain: ["perplexity"] }),
          env: { PERPLEXITY_API_KEY: "pk" },
          providers,
          fetchFn,
        },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
  });
  test("perplexity invalid JSON throws ProviderError", async () => {
    const fetchFn = async () =>
      jsonRes({ choices: [{ message: { content: "nope" } }] });
    await expect(
      runWebSearch(
        { query: "x", maxResults: 3 },
        {
          config: cfg({ chain: ["perplexity"] }),
          env: { PERPLEXITY_API_KEY: "pk" },
          providers,
          fetchFn,
        },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
  });
});

describe("orchestrator edges", () => {
  test("unknown provider in chain recorded, next succeeds", async () => {
    const fetchFn = async () =>
      textRes(`<a class="result__a" href="https://ddg.example/1">D</a>`);
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      {
        config: cfg({ chain: ["bogus", "duckduckgo"] }),
        env: {},
        providers,
        fetchFn,
      },
    );
    expect(r.provider).toBe("duckduckgo");
    expect(r.attempts[0]).toMatchObject({
      provider: "bogus",
      error: "unknown provider",
    });
  });
  test("forced unknown provider throws", async () => {
    await expect(
      runWebSearch(
        { query: "x", maxResults: 3 },
        { config: cfg(), env: {}, providers, forcedProvider: "bogus" },
      ),
    ).rejects.toBeInstanceOf(WebSearchError);
  });
});

describe("scraper helpers and fallbacks", () => {
  test("decodeEntities numeric + cleanText", () => {
    expect(decodeEntities("a &#65; &amp; b")).toBe("a A & b");
    expect(cleanText("<p>hi   there</p>")).toBe("hi there");
  });
  test("google /url?q= unwrap via DDG-style href", async () => {
    const fetchFn = async () =>
      textRes(
        `<a class="result__a" href="https://www.google.com/url?q=https://g.example/9&sa=U">G</a>`,
      );
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["duckduckgo"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.url).toBe("https://g.example/9");
  });
  test("startpage fallback anchors when no w-gl classes", async () => {
    const fetchFn = async () =>
      textRes(`<div><a href="https://sp.example/1">SP1</a></div>`);
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["startpage"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]).toMatchObject({ title: "SP1", source: "startpage" });
  });
  test("startpage h3 anchor without class", async () => {
    const fetchFn = async () =>
      textRes(`<h3><a href="https://sp.example/2">SP2</a></h3>`);
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["startpage"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.title).toBe("SP2");
  });
  test("ecosia result__url anchor", async () => {
    const fetchFn = async () =>
      textRes(
        `<a class="result__url" href="https://ec.example/1">EC1</a><span class="result__snippet">es</span>`,
      );
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["ecosia"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]).toMatchObject({ title: "EC1", snippet: "es" });
  });
  test("invalid href kept via resolve catch", async () => {
    const fetchFn = async () =>
      textRes(`<a class="result__a" href="http://exa mple.com/bad">Bad</a>`);
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["duckduckgo"] }), env: {}, providers, fetchFn },
    );
    expect(r.results[0]!.url).toContain("exa");
  });
});

describe("google provider", () => {
  test("disabled googleBrowser throws", async () => {
    await expect(
      googleProvider.search(
        { query: "x", maxResults: 3 },
        {
          timeoutMs: 1000,
          fetchFn: fetch,
          env: { WEB_GOOGLE_BROWSER_PATH: "x" },
          googleBrowser: false,
        },
      ),
    ).rejects.toThrow("googleBrowser disabled");
  });
  test("missing exe env throws", async () => {
    await expect(
      googleProvider.search(
        { query: "x", maxResults: 3 },
        { timeoutMs: 1000, fetchFn: fetch, env: {}, googleBrowser: true },
      ),
    ).rejects.toThrow("WEB_GOOGLE_BROWSER_PATH not set");
  });
  test("spawn ENOENT wrapped", async () => {
    await expect(
      googleProvider.search(
        { query: "x", maxResults: 3 },
        {
          timeoutMs: 5000,
          fetchFn: fetch,
          env: {
            WEB_GOOGLE_BROWSER_PATH: path.join(
              os.tmpdir(),
              "arive-no-such-exe-xyz",
            ),
          },
          googleBrowser: true,
        },
      ),
    ).rejects.toBeInstanceOf(ProviderError);
  });
  test("empty dom -> no results parsed", async () => {
    await expect(
      googleProvider.search(
        { query: "x", maxResults: 3 },
        {
          timeoutMs: 10000,
          fetchFn: fetch,
          env: { WEB_GOOGLE_BROWSER_PATH: process.execPath },
          googleBrowser: true,
        },
      ),
    ).rejects.toThrow("no results parsed");
  });
});

describe("google provider compiled fake exe", () => {
  let exe = "";
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-fake-google-"));
    const src = path.join(dir, "fake.ts");
    exe = path.join(dir, process.platform === "win32" ? "fake.exe" : "fake");
    fs.writeFileSync(
      src,
      `console.log('<a href="/url?q=https://g.example/1">G1</a>');\n`,
    );
    const proc = Bun.spawn(
      ["bun", "build", src, "--compile", "--outfile", exe],
      { stdout: "pipe", stderr: "pipe" },
    );
    const code = await proc.exited;
    if (code !== 0) exe = "";
  }, 120000);
  afterAll(() => {
    if (exe) fs.rmSync(path.dirname(exe), { recursive: true, force: true });
  });
  test("parses /url?q= anchors from dumped dom", async () => {
    if (!exe) return;
    const r = await googleProvider.search(
      { query: "x", maxResults: 3 },
      {
        timeoutMs: 10000,
        fetchFn: fetch,
        env: { WEB_GOOGLE_BROWSER_PATH: exe },
        googleBrowser: true,
      },
    );
    expect(r[0]).toMatchObject({
      title: "G1",
      url: "https://g.example/1",
      source: "google",
    });
  });
});

describe("read_url branches", () => {
  test("json content-type passthrough (local)", async () => {
    const fetchFn = async () => textRes('{"a":1}', 200, "application/json");
    const r = await readUrl("https://example.com/data", {
      useReader: false,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(r.markdown).toBe('{"a":1}');
    expect(r.source).toBe("local");
  });
  test("redirect followed, finalUrl updated", async () => {
    let n = 0;
    const fetchFn = async () => {
      n++;
      return n === 1
        ? new Response("", {
            status: 302,
            headers: { location: "https://example.com/final" },
          })
        : textRes("<html><body><h1>Final</h1></body></html>");
    };
    const r = await readUrl("https://example.com/start", {
      useReader: false,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(r.finalUrl).toBe("https://example.com/final");
    expect(r.markdown).toContain("# Final");
  });
  test("redirect without location surfaces HTTP error", async () => {
    const fetchFn = async () =>
      new Response("<html><body><p>here</p></body></html>", {
        status: 302,
        headers: { "content-type": "text/html" },
      });
    await expect(
      readUrl("https://example.com/x", {
        useReader: false,
        timeoutMs: 5000,
        env: {},
        fetchFn,
      }),
    ).rejects.toThrow("HTTP 302");
  });
  test("jina network error falls through to local", async () => {
    const fetchFn = async (u: string | URL) => {
      if (String(u).includes("r.jina.ai")) throw new Error("jina down");
      return textRes("<html><body><p>local body</p></body></html>");
    };
    const r = await readUrl("https://example.com/x", {
      useReader: true,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(r.source).toBe("local");
    expect(r.markdown).toContain("local body");
  });
  test("output capped at 200k", async () => {
    const big = "<html><body><p>" + "x".repeat(210000) + "</p></body></html>";
    const fetchFn = async () => textRes(big);
    const r = await readUrl("https://example.com/big", {
      useReader: false,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(r.markdown.length).toBeLessThanOrEqual(200020);
    expect(r.markdown).toContain("[truncated]");
  });
  test("html extensions: img/blockquote/strong/em/code", async () => {
    const html = `<html><body><article><p><strong>bold</strong> <em>it</em> <code>code</code></p><blockquote>quoted</blockquote><img alt="pic" src="x.png"></article></body></html>`;
    const fetchFn = async () => textRes(html);
    const r = await readUrl("https://example.com/x", {
      useReader: false,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(r.markdown).toContain("**bold**");
    expect(r.markdown).toContain("*it*");
    expect(r.markdown).toContain("`code`");
    expect(r.markdown).toContain("> quoted");
    expect(r.markdown).toContain("![pic]()");
  });
});

describe("tools edges", () => {
  test("invalid recency -> errorResult", async () => {
    const tools = createWebTools(cfg(), { fetchFn: async () => textRes("") });
    const out = await tools
      .find((t) => t.name === "web_search")!
      .handler({ query: "x", recency: "decade" });
    expect(out.isError).toBe(true);
  });
  test("read_url handler error -> errorResult", async () => {
    const tools = createWebTools(cfg(), { fetchFn: async () => textRes("x") });
    const out = await tools
      .find((t) => t.name === "read_url")!
      .handler({ url: "http://127.0.0.1/x" });
    expect(out.isError).toBe(true);
  });
  test("read_url handler success shape", async () => {
    const tools = createWebTools(cfg(), {
      fetchFn: async () => textRes("<html><body><h1>Hi</h1></body></html>"),
    });
    const out = await tools
      .find((t) => t.name === "read_url")!
      .handler({ url: "https://example.com/x", use_reader: false });
    expect(out.isError).toBeUndefined();
  });
  test("web_search max_results=0 clamped to 1", async () => {
    const tools = createWebTools(cfg({ chain: ["keenable"] }), {
      fetchFn: async () =>
        jsonRes({
          results: [
            { title: "A", url: "https://a.example/1" },
            { title: "B", url: "https://a.example/2" },
          ],
        }),
    });
    const out = await tools
      .find((t) => t.name === "web_search")!
      .handler({ query: "x", max_results: 0 });
    const parsed = JSON.parse((out.content[0] as { text: string }).text) as {
      results: unknown[];
    };
    expect(parsed.results).toHaveLength(1);
  });
});

describe("remaining branches", () => {
  test("valid recency passes through to provider", async () => {
    let seen = "";
    const fetchFn = async (u: string | URL) => {
      seen = String(u);
      return jsonRes({ hits: [{ title: "H", url: "https://h.example/1" }] });
    };
    const tools = createWebTools(cfg({ chain: ["hackernews"] }), { fetchFn });
    const out = await tools
      .find((t) => t.name === "web_search")!
      .handler({ query: "x", recency: "day" });
    expect(out.isError).toBeUndefined();
    expect(seen).toContain("created_at_timestamp");
  });
  test("ecosia skips anchors without result classes", async () => {
    const fetchFn = async () =>
      textRes(
        `<a href="https://nav.example/">Nav</a><a class="result__a" href="https://ec.example/1">EC1</a>`,
      );
    const r = await runWebSearch(
      { query: "x", maxResults: 3 },
      { config: cfg({ chain: ["ecosia"] }), env: {}, providers, fetchFn },
    );
    expect(r.results).toHaveLength(1);
    expect(r.results[0]!.title).toBe("EC1");
  });
  test("google spawn timeout kills and rejects", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-fake-slow-"));
    const src = path.join(dir, "slow.ts");
    const exe = path.join(
      dir,
      process.platform === "win32" ? "slow.exe" : "slow",
    );
    fs.writeFileSync(src, `await Bun.sleep(30000);\n`);
    const proc = Bun.spawn(
      ["bun", "build", src, "--compile", "--outfile", exe],
      { stdout: "pipe", stderr: "pipe" },
    );
    if ((await proc.exited) !== 0) return;
    try {
      await expect(
        googleProvider.search(
          { query: "x", maxResults: 3 },
          {
            timeoutMs: 300,
            fetchFn: fetch,
            env: { WEB_GOOGLE_BROWSER_PATH: exe },
            googleBrowser: true,
          },
        ),
      ).rejects.toBeInstanceOf(ProviderError);
    } finally {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* Windows may hold the killed exe briefly */
      }
    }
  }, 120000);
});

describe("types helpers", () => {
  test("asArray/asRecord/str fallbacks", async () => {
    const { asArray, asRecord, str } =
      await import("../src/local/web/types.js");
    expect(asArray("nope")).toEqual([]);
    expect(asArray(null)).toEqual([]);
    expect(asRecord(42)).toEqual({});
    expect(asRecord(null)).toEqual({});
    expect(str(42)).toBe("");
    expect(str("x")).toBe("x");
  });
});

describe("tools defensive catch", () => {
  test("non-WebSearchError from orchestrator -> errorResult(message)", async () => {
    const evil = cfg();
    Object.defineProperty(evil, "chain", {
      get() {
        throw new Error("chain boom");
      },
    });
    const tools = createWebTools(evil, { fetchFn: async () => textRes("") });
    const out = await tools
      .find((t) => t.name === "web_search")!
      .handler({ query: "x" });
    expect(out.isError).toBe(true);
    const parsed = JSON.parse((out.content[0] as { text: string }).text) as {
      error: string;
    };
    expect(parsed.error).toContain("chain boom");
  });
});
