import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
  clearWebCacheForTest,
  fetchUrl,
  isPrivateOrLoopbackIp,
  validateUrlSsrf,
} from "../src/local/sh/web.js";

let server: ReturnType<typeof Bun.serve>;
let base = "";
let cacheHome = "";
let originalLocalAppData: string | undefined;

const HTML_PAGE = `<!doctype html>
<html>
<head>
<title>Test</title>
<style>body { color: red; }</style>
<script>console.log("ignored");</script>
<noscript>no js</noscript>
</head>
<body>
<h1>Main &amp; Title</h1>
<p>Hello&nbsp;world &lt;tag&gt; &quot;quoted&quot; &#39;single&#39;</p>
<pre><code>const x = 1;</code></pre>
<pre>plain pre</pre>
<a href="https://example.com/x">Link text</a>
<ul><li>Item one</li><li>Item two</li></ul>
<div>block</div>
</body>
</html>`;

beforeAll(() => {
  cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), "arive-webcache-"));
  originalLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = cacheHome;
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/plain") {
        return new Response("line one\nline two\nline three\n", {
          headers: { "content-type": "text/plain" },
        });
      }
      if (url.pathname === "/html") {
        return new Response(HTML_PAGE, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/json") {
        return new Response('{"a":1}', {
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname === "/md") {
        return new Response("# Title\n\nSome markdown\n", {
          headers: { "content-type": "text/markdown" },
        });
      }
      if (url.pathname === "/plain-noctype") {
        return new Response("<html><body><h1>Hi</h1></body></html>", {
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (url.pathname === "/redirect") {
        return new Response("", {
          status: 302,
          headers: { location: "/plain" },
        });
      }
      if (url.pathname === "/redirect-noloc") {
        return new Response("", { status: 302 });
      }
      if (url.pathname === "/notfound") {
        return new Response("missing", {
          status: 404,
          statusText: "Not Found",
        });
      }
      if (url.pathname === "/etag") {
        if (req.headers.get("if-none-match") === '"v1"') {
          return new Response(null, { status: 304 });
        }
        return new Response("etag body\n", {
          headers: { "content-type": "text/plain", etag: '"v1"' },
        });
      }
      if (url.pathname === "/slow") {
        return new Promise<Response>((resolve) => {
          setTimeout(() => resolve(new Response("late")), 500);
        });
      }
      if (url.pathname === "/large") {
        return new Response("a".repeat(2 * 1024 * 1024 + 50), {
          headers: { "content-type": "text/plain" },
        });
      }
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  if (originalLocalAppData === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = originalLocalAppData;
  try {
    fs.rmSync(cacheHome, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    });
  } catch {
    /* windows lock */
  }
});

describe("sh web coverage: SSRF validation", () => {
  test("isPrivateOrLoopbackIp classifies ranges", () => {
    for (const ip of [
      "10.0.0.1",
      "127.0.0.1",
      "0.0.0.0",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "100.64.0.1",
      "192.0.2.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "::1",
      "::",
      "fc00::1",
      "fd00::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isPrivateOrLoopbackIp(ip)).toBe(true);
    }
    expect(isPrivateOrLoopbackIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrLoopbackIp("not-an-ip")).toBe(false);
  });

  test("validateUrlSsrf rejects bad URLs, hosts, and private IPs", async () => {
    await expect(validateUrlSsrf("not a url")).rejects.toThrow(/invalid URL/);
    await expect(validateUrlSsrf("ftp://example.com/x")).rejects.toThrow(
      /invalid URL scheme/,
    );
    await expect(validateUrlSsrf("http://localhost/")).rejects.toThrow(
      /SSRF guard/,
    );
    await expect(validateUrlSsrf("http://foo.localhost/")).rejects.toThrow(
      /SSRF guard/,
    );
    await expect(validateUrlSsrf("http://thing.internal/")).rejects.toThrow(
      /SSRF guard/,
    );
    await expect(validateUrlSsrf("http://metadata/")).rejects.toThrow(
      /SSRF guard/,
    );
    await expect(validateUrlSsrf("http://10.0.0.1/")).rejects.toThrow(
      /SSRF guard/,
    );
    await expect(validateUrlSsrf("http://127.0.0.1/")).rejects.toThrow(
      /SSRF guard/,
    );
    await expect(validateUrlSsrf("http://[::1]/")).rejects.toThrow(
      /SSRF guard/,
    );

    const publicIp = await validateUrlSsrf("http://8.8.8.8/");
    expect(publicIp.hostname).toBe("8.8.8.8");

    const local = await validateUrlSsrf("http://127.0.0.1:1234/", true);
    expect(local.port).toBe("1234");
  });

  test("validateUrlSsrf tolerates DNS failures", async () => {
    const parsed = await validateUrlSsrf(
      "http://nonexistent-arive-host.invalid/",
    );
    expect(parsed.hostname).toBe("nonexistent-arive-host.invalid");
  });
});

describe("sh web coverage: fetching and formatting", () => {
  test("fetches plain text, caches, and honors fresh/raw", async () => {
    clearWebCacheForTest();
    const url = `${base}/plain?t=1`;
    const first = await fetchUrl({ url, allowLocalForTest: true });
    expect(first.exitCode).toBe(0);
    expect(first.webTag).toBe("web · live");
    expect(first.stdout).toContain("line one");

    const second = await fetchUrl({ url, allowLocalForTest: true });
    expect(second.webTag).toBe("web · cached");
    expect(second.fromCache).toBe(true);

    const fresh = await fetchUrl({ url, allowLocalForTest: true, fresh: true });
    expect(fresh.webTag).toBe("web · live");

    const raw = await fetchUrl({
      url: `${base}/plain?t=1&raw=1`,
      allowLocalForTest: true,
      raw: true,
    });
    expect(raw.stdout).toContain("line one");
  });

  test("formats lines, sections, queries, find, and outFile from cache", async () => {
    const url = `${base}/plain?t=2`;
    await fetchUrl({ url, allowLocalForTest: true });
    const lines = await fetchUrl({
      url,
      allowLocalForTest: true,
      lines: [2, 3],
    });
    expect(lines.stdout).toContain("line two");

    const section = await fetchUrl({
      url,
      allowLocalForTest: true,
      section: "two",
    });
    expect(typeof section.stdout).toBe("string");

    const query = await fetchUrl({
      url,
      allowLocalForTest: true,
      query: "three",
    });
    expect(query.stdout).toContain("three");

    const find = await fetchUrl({
      url,
      allowLocalForTest: true,
      find: "line\\s+two",
    });
    expect(find.stdout).toContain("line two");

    const outFile = path.join(cacheHome, "out", "saved.txt");
    const saved = await fetchUrl({
      url,
      allowLocalForTest: true,
      outFile,
    });
    expect(saved.stdout).toContain("Saved");
    expect(fs.existsSync(outFile)).toBe(true);
  });

  test("converts HTML to markdown and handles kinds", async () => {
    const html = await fetchUrl({
      url: `${base}/html`,
      allowLocalForTest: true,
      maxChars: 100000,
    });
    expect(html.stdout).toContain("# Main & Title");
    expect(html.stdout).toContain("[Link text](https://example.com/x)");
    expect(html.stdout).toContain("- Item one");
    expect(html.stdout).not.toContain("ignored");

    const rawHtml = await fetchUrl({
      url: `${base}/html`,
      allowLocalForTest: true,
      raw: true,
    });
    expect(rawHtml.stdout).toContain("<h1>Main &amp; Title</h1>");

    const json = await fetchUrl({
      url: `${base}/json`,
      allowLocalForTest: true,
    });
    expect(json.stdout).toContain('"a":1');

    const md = await fetchUrl({ url: `${base}/md`, allowLocalForTest: true });
    expect(md.stdout).toContain("Title");

    const noType = await fetchUrl({
      url: `${base}/plain-noctype`,
      allowLocalForTest: true,
    });
    expect(noType.stdout).toContain("Hi");
  });

  test("follows redirects and reports HTTP errors", async () => {
    const redirected = await fetchUrl({
      url: `${base}/redirect`,
      allowLocalForTest: true,
    });
    expect(redirected.exitCode).toBe(0);
    expect(redirected.stdout).toContain("line one");

    const noLoc = await fetchUrl({
      url: `${base}/redirect-noloc`,
      allowLocalForTest: true,
    });
    expect(noLoc.exitCode).toBe(1);
    expect(noLoc.stderr).toContain("HTTP 302");

    const notFound = await fetchUrl({
      url: `${base}/notfound`,
      allowLocalForTest: true,
    });
    expect(notFound.exitCode).toBe(1);
    expect(notFound.webTag).toBe("web · 404");
  });

  test("handles 304 revalidation from disk cache", async () => {
    clearWebCacheForTest();
    const url = `${base}/etag`;
    const key = createHash("sha256")
      .update(`clean:${url}`)
      .digest("hex")
      .slice(0, 32);
    const dir = path.join(cacheHome, "arive", "cache", "web");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.txt`), "etag body\n");
    fs.writeFileSync(
      path.join(dir, `${key}.meta.json`),
      JSON.stringify({
        url,
        finalUrl: url,
        kind: "flat",
        originalBytes: 10,
        cachedAt: Date.now() - 2 * 60 * 60 * 1000,
        etag: '"v1"',
      }),
    );
    const out = await fetchUrl({ url, allowLocalForTest: true });
    expect(out.webTag).toBe("web · 304");
    expect(out.fromCache).toBe(true);
    expect(out.stdout).toContain("etag body");
  });

  test("tolerates corrupt disk cache and unwritable cache dirs", async () => {
    clearWebCacheForTest();
    const url = `${base}/plain?t=corrupt`;
    const key = createHash("sha256")
      .update(`clean:${url}`)
      .digest("hex")
      .slice(0, 32);
    const dir = path.join(cacheHome, "arive", "cache", "web");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.meta.json`), "{not json");
    fs.writeFileSync(path.join(dir, `${key}.txt`), "x");
    const out = await fetchUrl({ url, allowLocalForTest: true });
    expect(out.exitCode).toBe(0);

    // A file where the cache directory should be makes disk writes fail.
    const badHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "arive-webcache-bad-"),
    );
    fs.writeFileSync(path.join(badHome, "arive"), "not a dir");
    const saved = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = badHome;
    try {
      clearWebCacheForTest();
      const live = await fetchUrl({
        url: `${base}/plain?t=badcache`,
        allowLocalForTest: true,
      });
      expect(live.exitCode).toBe(0);
    } finally {
      process.env.LOCALAPPDATA = saved;
    }
  });

  test("uses tmpdir cache when LOCALAPPDATA is unset", async () => {
    const saved = process.env.LOCALAPPDATA;
    delete process.env.LOCALAPPDATA;
    try {
      clearWebCacheForTest();
      const out = await fetchUrl({
        url: `${base}/plain?t=noappdata`,
        allowLocalForTest: true,
      });
      expect(out.exitCode).toBe(0);
    } finally {
      if (saved !== undefined) process.env.LOCALAPPDATA = saved;
    }
  });

  test("reports blocked URLs, timeouts, and large bodies", async () => {
    const blocked = await fetchUrl({ url: "http://127.0.0.1:1/secret" });
    expect(blocked.webTag).toBe("web · blocked");
    expect(blocked.exitCode).toBe(1);

    const timedOut = await fetchUrl({
      url: `${base}/slow`,
      allowLocalForTest: true,
      timeoutMs: 30,
    });
    expect(timedOut.exitCode).toBe(1);
    expect(timedOut.webTag).toBe("web · error");

    const large = await fetchUrl({
      url: `${base}/large`,
      allowLocalForTest: true,
      raw: true,
      maxChars: 20,
    });
    expect(large.exitCode).toBe(0);
    expect(large.originalBytes).toBeGreaterThan(2 * 1024 * 1024);
    expect(large.stdout.length).toBeLessThan(200);
  });
});

describe("sh web coverage extras 2", () => {
  test("validateUrlSsrf blocks hostnames resolving to private addresses", async () => {
    const lookup = (async () => [
      { address: "127.0.0.1", family: 4 },
    ]) as unknown as typeof import("node:dns/promises").lookup;
    await expect(
      validateUrlSsrf("http://evil.example.com/", false, lookup),
    ).rejects.toThrow(/resolves to private\/loopback IP/);

    const failingLookup = (async () => {
      throw new Error("DNS down");
    }) as unknown as typeof import("node:dns/promises").lookup;
    const parsed = await validateUrlSsrf(
      "http://example.com/",
      false,
      failingLookup,
    );
    expect(parsed.hostname).toBe("example.com");
  });
});
