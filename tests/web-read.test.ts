import { describe, expect, test } from "bun:test";
import { createWebTools } from "../src/local/web/tools.js";
import { readUrl } from "../src/local/web/read.js";
import type { WebConfig } from "../src/core/config.js";
const cfg: WebConfig = {
  keyless: true,
  chain: ["keenable"],
  timeoutMs: 8000,
  googleBrowser: false,
};
const html = `<html><body><script>evil()</script><article><h1>Title</h1><p>See <a href="https://example.com/x">link</a></p><pre><code>code1</code></pre></article></body></html>`;
describe("read_url", () => {
  test("jina success + auth header", async () => {
    let auth: string | null = "unset";
    const fetchFn = async (url: string | URL, init?: RequestInit) => {
      auth = new Headers(init?.headers).get("authorization");
      return new Response("# MD", { status: 200 });
    };
    const r = await readUrl("https://example.com/a", {
      useReader: true,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(r.source).toBe("jina");
    expect(r.markdown).toBe("# MD");
    expect(auth).toBeNull();
    const r2 = await readUrl("https://example.com/a", {
      useReader: true,
      timeoutMs: 5000,
      env: { JINA_API_KEY: "jk" },
      fetchFn,
    });
    expect(r2.source).toBe("jina");
    expect(auth).toBe("Bearer jk");
  });
  test("jina 500 falls back local, script stripped", async () => {
    const fetchFn = async (url: string | URL) =>
      String(url).includes("r.jina.ai")
        ? new Response("err", { status: 500 })
        : new Response(html, {
            status: 200,
            headers: { "content-type": "text/html" },
          });
    const r = await readUrl("https://example.com/a", {
      useReader: true,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(r.source).toBe("local");
    expect(r.markdown).toContain("# Title");
    expect(r.markdown).toContain("[link](https://example.com/x)");
    expect(r.markdown).toContain("```");
    expect(r.markdown).not.toContain("evil");
  });
  test("use_reader=false skips jina; WEB_KEYLESS=false skips jina", async () => {
    let jinaCalled = false;
    const fetchFn = async (url: string | URL) => {
      if (String(url).includes("r.jina.ai")) jinaCalled = true;
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    };
    await readUrl("https://example.com/a", {
      useReader: false,
      timeoutMs: 5000,
      env: {},
      fetchFn,
    });
    expect(jinaCalled).toBe(false);
    await readUrl("https://example.com/a", {
      useReader: true,
      timeoutMs: 5000,
      env: { WEB_KEYLESS: "false" },
      fetchFn,
    });
    expect(jinaCalled).toBe(false);
  });
  test("SSRF blocked, fetch not called for target", async () => {
    let called = false;
    const fetchFn = async () => {
      called = true;
      return new Response("x");
    };
    const tools = createWebTools(cfg, { fetchFn });
    const tool = tools.find((t) => t.name === "read_url")!;
    for (const u of ["http://127.0.0.1/x", "http://localhost/x"]) {
      const out = await tool.handler({ url: u });
      expect(out.isError).toBe(true);
    }
    expect(called).toBe(false);
  });
});
