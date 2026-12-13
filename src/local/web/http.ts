import { ProviderError, type FetchFn } from "./types.js";
export interface FetchOpts {
  timeoutMs: number;
  headers?: Record<string, string>;
  method?: string;
  body?: string;
  fetchFn?: FetchFn;
}
export const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};
export async function fetchText(url: string, opts: FetchOpts): Promise<string> {
  const fn = opts.fetchFn ?? (fetch as FetchFn);
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), opts.timeoutMs);
  try {
    const res = await fn(url, {
      method: opts.method ?? "GET",
      headers: { ...BROWSER_HEADERS, ...(opts.headers ?? {}) },
      body: opts.body,
      signal: c.signal,
    });
    if (!res.ok)
      throw new ProviderError(`HTTP ${res.status} for ${url}`, res.status);
    return await res.text();
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (e instanceof Error && e.name === "AbortError")
      throw new ProviderError(`timeout after ${opts.timeoutMs}ms for ${url}`);
    throw new ProviderError(e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(t);
  }
}
export async function fetchJson(
  url: string,
  opts: FetchOpts,
): Promise<unknown> {
  const text = await fetchText(url, {
    ...opts,
    headers: { Accept: "application/json", ...(opts.headers ?? {}) },
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(`invalid JSON from ${url}`);
  }
}
