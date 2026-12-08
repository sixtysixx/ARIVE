import { createHash } from "node:crypto";
import * as dns from "node:dns/promises";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildStructuralMap,
  extractFindRegex,
  extractLines,
  extractQueryMatches,
  extractSection,
  truncateFenceSafe,
} from "./digest.js";

const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_DIGEST_BYTES = 8_400;

interface WebCacheEntry {
  url: string;
  finalUrl: string;
  kind: string;
  body: string;
  originalBytes: number;
  cachedAt: number;
  etag?: string;
}

export interface FetchOptions {
  url: string;
  raw?: boolean;
  fresh?: boolean;
  maxChars?: number;
  lines?: [number, number];
  find?: string;
  section?: string;
  query?: string;
  timeoutMs?: number;
  outFile?: string;
  allowLocalForTest?: boolean;
}

export interface FetchResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  webTag: string;
  fromCache: boolean;
  originalBytes: number;
}

const memCache = new Map<string, WebCacheEntry>();

function webCacheDir(): string {
  const localApp = process.env.LOCALAPPDATA;
  if (localApp && localApp.trim()) {
    return path.join(localApp, "arive", "cache", "web");
  }
  return path.join(os.tmpdir(), "arive-web-cache");
}

function cacheKey(url: string, raw: boolean): string {
  return createHash("sha256")
    .update(`${raw ? "raw:" : "clean:"}${url}`)
    .digest("hex")
    .slice(0, 32);
}

export function isPrivateOrLoopbackIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "");
  if (net.isIPv4(clean)) {
    const parts = clean.split(".").map(Number);
    const [a = 0, b = 0, c = 0] = parts;
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }
  if (net.isIPv6(clean)) {
    const low = clean.toLowerCase();
    if (low.startsWith("::ffff:")) {
      return isPrivateOrLoopbackIp(low.slice("::ffff:".length));
    }
    return (
      low === "::1" ||
      low === "::" ||
      low.startsWith("fc") ||
      low.startsWith("fd") ||
      low.startsWith("fe8") ||
      low.startsWith("fe9") ||
      low.startsWith("fea") ||
      low.startsWith("feb") ||
      low.startsWith("ff")
    );
  }
  return false;
}

function isDisallowedHostname(host: string): boolean {
  const low = host.replace(/\.$/, "").toLowerCase();
  return (
    !low ||
    low === "localhost" ||
    low.endsWith(".localhost") ||
    low.endsWith(".local") ||
    low.endsWith(".internal") ||
    low === "metadata"
  );
}

export async function validateUrlSsrf(
  rawUrl: string,
  allowLocal = false,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      `fetch: invalid URL '${rawUrl}' (expected http:// or https://)`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `fetch: invalid URL scheme '${parsed.protocol}' (expected http:// or https://)`,
    );
  }
  if (allowLocal) return parsed;
  const host = parsed.hostname;
  if (isDisallowedHostname(host)) {
    throw new Error(
      `[blocked by SSRF guard: private/loopback host '${host}' is not allowed]`,
    );
  }
  const cleanHost = host.replace(/^\[|\]$/g, "");
  if (net.isIP(cleanHost)) {
    if (isPrivateOrLoopbackIp(cleanHost)) {
      throw new Error(
        `[blocked by SSRF guard: private/loopback IP '${cleanHost}' is not allowed]`,
      );
    }
    return parsed;
  }
  try {
    const addrs = await dns.lookup(cleanHost, { all: true });
    for (const addr of addrs) {
      if (isPrivateOrLoopbackIp(addr.address)) {
        throw new Error(
          `[blocked by SSRF guard: host '${host}' resolves to private/loopback IP '${addr.address}']`,
        );
      }
    }
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.startsWith("[blocked by SSRF guard")
    )
      throw err;
    // Allow fetch() to surface DNS resolution errors directly.
  }
  return parsed;
}

function htmlToMarkdown(html: string): string {
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "");

  text = text
    .replace(
      /<pre\b[^>]*>\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi,
      "\n```\n$1\n```\n",
    )
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, "\n```\n$1\n```\n")
    .replace(
      /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_m, lvl: string, inner: string) => {
        return `\n${"#".repeat(Number(lvl))} ${inner.replace(/<[^>]+>/g, "").trim()}\n`;
      },
    )
    .replace(
      /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      "[$2]($1)",
    )
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<(?:p|div|section|article|tr|br)\b[^>]*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function readDiskCache(key: string): WebCacheEntry | null {
  const dir = webCacheDir();
  const metaPath = path.join(dir, `${key}.meta.json`);
  const bodyPath = path.join(dir, `${key}.txt`);
  try {
    if (!fs.existsSync(metaPath) || !fs.existsSync(bodyPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Omit<
      WebCacheEntry,
      "body"
    >;
    const body = fs.readFileSync(bodyPath, "utf8");
    return { ...meta, body };
  } catch {
    return null;
  }
}

function writeDiskCache(key: string, entry: WebCacheEntry): void {
  const dir = webCacheDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.txt`), entry.body, "utf8");
    const { body: _ignored, ...meta } = entry;
    void _ignored;
    fs.writeFileSync(
      path.join(dir, `${key}.meta.json`),
      JSON.stringify(meta),
      "utf8",
    );
  } catch {
    // Non-fatal: in-memory cache still works.
  }
}

function formatFetchedBody(entry: WebCacheEntry, opts: FetchOptions): string {
  if (opts.outFile) {
    fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
    fs.writeFileSync(opts.outFile, entry.body, "utf8");
    return `Saved ${Buffer.byteLength(entry.body, "utf8")} B from ${entry.finalUrl} -> ${opts.outFile}`;
  }
  const cap =
    opts.maxChars && opts.maxChars > 0 ? opts.maxChars : DEFAULT_DIGEST_BYTES;
  if (opts.lines) {
    return truncateFenceSafe(
      extractLines(entry.body, opts.lines[0], opts.lines[1]),
      cap,
    );
  }
  if (opts.section) {
    return truncateFenceSafe(extractSection(entry.body, opts.section), cap);
  }
  if (opts.query) {
    return truncateFenceSafe(extractQueryMatches(entry.body, opts.query), cap);
  }
  if (opts.find) {
    return truncateFenceSafe(extractFindRegex(entry.body, opts.find), cap);
  }
  if (opts.raw) {
    return truncateFenceSafe(entry.body, cap);
  }
  return buildStructuralMap(entry.body, opts.url, entry.kind, cap);
}

export async function fetchUrl(opts: FetchOptions): Promise<FetchResult> {
  try {
    await validateUrlSsrf(opts.url, opts.allowLocalForTest === true);
  } catch (err) {
    return {
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: 1,
      webTag: "web · blocked",
      fromCache: false,
      originalBytes: 0,
    };
  }

  const raw = opts.raw === true;
  const key = cacheKey(opts.url, raw);
  const now = Date.now();
  let cached = memCache.get(key) ?? readDiskCache(key);
  if (cached && !memCache.has(key)) memCache.set(key, cached);

  if (cached && !opts.fresh && now - cached.cachedAt < CACHE_TTL_MS) {
    const out = formatFetchedBody(cached, opts);
    return {
      stdout: out,
      stderr: "",
      exitCode: 0,
      webTag: "web · cached",
      fromCache: true,
      originalBytes: cached.originalBytes,
    };
  }

  const headers: Record<string, string> = {
    Accept:
      "text/markdown, text/plain;q=0.9, text/html;q=0.8, application/json;q=0.7, */*;q=0.5",
    "User-Agent": "arive-sh/1.0",
  };
  if (cached?.etag && !opts.fresh) {
    headers["If-None-Match"] = cached.etag;
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let currentUrl = opts.url;
    let response: Response | undefined;
    for (let redirects = 0; redirects < 5; redirects++) {
      await validateUrlSsrf(currentUrl, opts.allowLocalForTest === true);
      response = await fetch(currentUrl, {
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get("location");
        if (!loc) break;
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }

    if (!response) {
      throw new Error("fetch: no response");
    }

    if (response.status === 304 && cached) {
      cached = { ...cached, cachedAt: Date.now() };
      memCache.set(key, cached);
      writeDiskCache(key, cached);
      return {
        stdout: formatFetchedBody(cached, opts),
        stderr: "",
        exitCode: 0,
        webTag: "web · 304",
        fromCache: true,
        originalBytes: cached.originalBytes,
      };
    }

    if (!response.ok) {
      return {
        stdout: "",
        stderr: `fetch: HTTP ${response.status} ${response.statusText} for ${currentUrl}`,
        exitCode: 1,
        webTag: `web · ${response.status}`,
        fromCache: false,
        originalBytes: 0,
      };
    }

    const buf = Buffer.from(await response.arrayBuffer());
    const clipped =
      buf.length > MAX_TEXT_BYTES ? buf.subarray(0, MAX_TEXT_BYTES) : buf;
    const rawText = clipped.toString("utf8");
    const ctype = (response.headers.get("content-type") ?? "").toLowerCase();
    const isHtml =
      ctype.includes("html") ||
      /^\s*<!doctype\s+html/i.test(rawText) ||
      /^\s*<html\b/i.test(rawText);
    const kind = ctype.includes("json")
      ? "json"
      : ctype.includes("markdown")
        ? "md"
        : isHtml
          ? "md"
          : undefined;
    const body = raw || !isHtml ? rawText : htmlToMarkdown(rawText);

    const entry: WebCacheEntry = {
      url: opts.url,
      finalUrl: currentUrl,
      kind: kind ?? "flat",
      body,
      originalBytes: buf.length,
      cachedAt: Date.now(),
      etag: response.headers.get("etag") ?? undefined,
    };
    memCache.set(key, entry);
    writeDiskCache(key, entry);

    return {
      stdout: formatFetchedBody(entry, opts),
      stderr: "",
      exitCode: 0,
      webTag: "web · live",
      fromCache: false,
      originalBytes: buf.length,
    };
  } catch (err) {
    return {
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: 1,
      webTag: "web · error",
      fromCache: false,
      originalBytes: 0,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function clearWebCacheForTest(): void {
  memCache.clear();
}
