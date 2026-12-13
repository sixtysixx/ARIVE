import { validateUrlSsrf } from "../sh/web.js";
import { BROWSER_HEADERS } from "./http.js";
import type { FetchFn } from "./types.js";
import { decodeEntities } from "./scrapers.js";
function htmlToMarkdown(html: string): string {
  let main = html;
  const m = html.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (m) main = m[2]!;
  let text = main
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
    .replace(/<(nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  text = text
    .replace(
      /<pre\b[^>]*>\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi,
      "\n```\n$1\n```\n",
    )
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, "\n```\n$1\n```\n")
    .replace(
      /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_m, lvl: string, inner: string) =>
        `\n${"#".repeat(Number(lvl))} ${inner.replace(/<[^>]+>/g, "").trim()}\n`,
    )
    .replace(/<img\b[^>]*alt=["']([^"']*)["'][^>]*>/gi, "![$1]()")
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, "\n> $1\n")
    .replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
    .replace(/<b\b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
    .replace(/<em\b[^>]*>([\s\S]*?)<\/em>/gi, "*$1*")
    .replace(/<i\b[^>]*>([\s\S]*?)<\/i>/gi, "*$1*")
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(
      /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      "[$2]($1)",
    )
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<(?:p|div|section|article|tr|br|h[1-6])\b[^>]*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  text = decodeEntities(text);
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
export async function readUrl(
  url: string,
  opts: {
    useReader: boolean;
    timeoutMs: number;
    env: Record<string, string | undefined>;
    fetchFn?: FetchFn;
  },
): Promise<{ markdown: string; source: "jina" | "local"; finalUrl: string }> {
  const parsed = await validateUrlSsrf(url);
  const fn = opts.fetchFn ?? (fetch as FetchFn);
  const keylessDisabled =
    opts.env.WEB_KEYLESS === "false" || opts.env.WEB_KEYLESS === "0";
  if (opts.useReader && (!keylessDisabled || opts.env.JINA_API_KEY)) {
    try {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), opts.timeoutMs);
      try {
        const headers: Record<string, string> = { Accept: "text/markdown" };
        if (opts.env.JINA_API_KEY)
          headers.Authorization = `Bearer ${opts.env.JINA_API_KEY}`;
        const res = await fn(`https://r.jina.ai/${parsed.toString()}`, {
          headers,
          signal: c.signal,
        });
        if (res.ok) {
          const body = await res.text();
          if (body.trim())
            return {
              markdown: cap(body),
              source: "jina",
              finalUrl: parsed.toString(),
            };
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      /* fall through */
    }
  }
  // local with manual redirects
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), opts.timeoutMs);
  try {
    let current = parsed.toString();
    let res: Response | undefined;
    for (let i = 0; i < 5; i++) {
      await validateUrlSsrf(current);
      res = await fn(current, {
        headers: { ...BROWSER_HEADERS },
        redirect: "manual",
        signal: c.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) break;
        current = new URL(loc, current).toString();
        continue;
      }
      break;
    }
    if (!res) throw new Error("read_url: no response");
    if (!res.ok) throw new Error(`read_url: HTTP ${res.status}`);
    const body = await res.text();
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("json") || body.trimStart().startsWith("{"))
      return { markdown: cap(body), source: "local", finalUrl: current };
    return {
      markdown: cap(htmlToMarkdown(body)),
      source: "local",
      finalUrl: current,
    };
  } finally {
    clearTimeout(t);
  }
}
function cap(s: string): string {
  return s.length > 200000 ? s.slice(0, 200000) + "\n[truncated]" : s;
}
