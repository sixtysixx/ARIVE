import { spawn } from "node:child_process";
import { fetchText } from "./http.js";
import {
  ProviderError,
  type FetchFn,
  type SearchProvider,
  type SearchResult,
} from "./types.js";
export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)));
}
export function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " "));
}
export function cleanText(s: string): string {
  return stripTags(s).replace(/\s+/g, " ").trim();
}
function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i"));
  return m ? decodeEntities(m[1]!) : "";
}
function resolve(href: string, base: string): string {
  try {
    const u = new URL(href, base);
    const uddg = u.searchParams.get("uddg");
    if (uddg) return decodeURIComponent(uddg);
    if (u.pathname.startsWith("/url")) {
      const q = u.searchParams.get("q");
      if (q) return decodeURIComponent(q);
    }
    return u.toString();
  } catch {
    return href;
  }
}
function dedupe(results: SearchResult[], max: number): SearchResult[] {
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const r of results) {
    if (!r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    out.push(r);
    if (out.length >= max) break;
  }
  return out;
}
async function scrape(
  id: string,
  url: string,
  q: { query: string; maxResults: number },
  ctx: { timeoutMs: number; fetchFn: FetchFn },
  parse: (html: string) => SearchResult[],
): Promise<SearchResult[]> {
  const html = await fetchText(url, {
    timeoutMs: ctx.timeoutMs,
    fetchFn: ctx.fetchFn,
  });
  const res = dedupe(
    parse(html).map((r) => ({ ...r, source: id })),
    q.maxResults,
  );
  if (!res.length) throw new ProviderError("no results parsed");
  return res;
}
function anchors(
  html: string,
): { tag: string; href: string; inner: string; cls: string }[] {
  const out: { tag: string; href: string; inner: string; cls: string }[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    out.push({
      tag: m[0]!,
      href: attr(m[1]!, "href"),
      inner: m[2]!,
      cls: attr(m[1]!, "class"),
    });
  }
  return out;
}
// Live 2026-12-13: startpage (Anubis PoW), mojeek (captcha), ecosia (Cloudflare firewall) bot-wall datacenter IPs; parsers match real markup, orchestrator falls through on ProviderError.
export const duckduckgoProvider: SearchProvider = {
  id: "duckduckgo",
  keyless: true,
  configured: () => true,
  async search(q, ctx) {
    return scrape(
      "duckduckgo",
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q.query)}`,
      q,
      ctx,
      (html) => {
        const out: SearchResult[] = [];
        const blocks = html.split(/result__a/); // fallback anchor scan
        for (const a of anchors(html)) {
          if (!a.cls.includes("result__a")) continue;
          const idx = html.indexOf(a.tag);
          const after = html.slice(
            idx + a.tag.length,
            idx + a.tag.length + 2000,
          );
          const sn = after.match(/result__snippet[^>]*>([\s\S]*?)<\//i);
          out.push({
            title: cleanText(a.inner),
            url: resolve(a.href, "https://html.duckduckgo.com"),
            snippet: sn ? cleanText(sn[1]!) : "",
            source: "duckduckgo",
          });
        }
        void blocks;
        return out;
      },
    );
  },
};
export const startpageProvider: SearchProvider = {
  id: "startpage",
  keyless: true,
  configured: () => true,
  async search(q, ctx) {
    return scrape(
      "startpage",
      `https://www.startpage.com/sp/search?query=${encodeURIComponent(q.query)}`,
      q,
      ctx,
      (html) => {
        const out: SearchResult[] = [];
        for (const a of anchors(html)) {
          if (!(
            a.cls.includes("w-gl__result-title") ||
            /<h3/i.test(
              html.slice(
                Math.max(0, html.indexOf(a.tag) - 20),
                html.indexOf(a.tag) + 20,
              ),
            )
          ))
            continue;
          const idx = html.indexOf(a.tag);
          const after = html.slice(idx, idx + 2000);
          const sn = after.match(/w-gl__description[^>]*>([\s\S]*?)<\//i);
          out.push({
            title: cleanText(a.inner),
            url: resolve(a.href, "https://www.startpage.com"),
            snippet: sn ? cleanText(sn[1]!) : "",
            source: "startpage",
          });
        }
        if (!out.length) {
          for (const a of anchors(html)) {
            if (!a.href || !cleanText(a.inner)) continue;
            out.push({
              title: cleanText(a.inner),
              url: resolve(a.href, "https://www.startpage.com"),
              snippet: "",
              source: "startpage",
            });
            if (out.length >= q.maxResults) break;
          }
        }
        return out;
      },
    );
  },
};
export const mojeekProvider: SearchProvider = {
  id: "mojeek",
  keyless: true,
  configured: () => true,
  async search(q, ctx) {
    return scrape(
      "mojeek",
      `https://www.mojeek.com/search?q=${encodeURIComponent(q.query)}`,
      q,
      ctx,
      (html) => {
        const out: SearchResult[] = [];
        const lis = html
          .split(/<li\b[^>]*class="[^"]*result[^"]*"[^>]*>/i)
          .slice(1);
        for (const li of lis) {
          const a = li.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
          if (!a) continue;
          const sn =
            li.match(
              /<p\b[^>]*class="[^"]*snippet[^"]*"[^>]*>([\s\S]*?)<\/p>/i,
            ) || li.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
          out.push({
            title: cleanText(a[2]!),
            url: resolve(attr(a[1]!, "href"), "https://www.mojeek.com"),
            snippet: sn ? cleanText(sn[1]!) : "",
            source: "mojeek",
          });
        }
        return out;
      },
    );
  },
};
export const ecosiaProvider: SearchProvider = {
  id: "ecosia",
  keyless: true,
  configured: () => true,
  async search(q, ctx) {
    return scrape(
      "ecosia",
      `https://www.ecosia.org/search?q=${encodeURIComponent(q.query)}`,
      q,
      ctx,
      (html) => {
        const out: SearchResult[] = [];
        for (const a of anchors(html)) {
          if (!(a.cls.includes("result__a") || a.cls.includes("result__url")))
            continue;
          const idx = html.indexOf(a.tag);
          const after = html.slice(idx, idx + 2000);
          const sn = after.match(/result__snippet[^>]*>([\s\S]*?)<\//i);
          out.push({
            title: cleanText(a.inner),
            url: resolve(a.href, "https://www.ecosia.org"),
            snippet: sn ? cleanText(sn[1]!) : "",
            source: "ecosia",
          });
        }
        return out;
      },
    );
  },
};
export const googleProvider: SearchProvider = {
  id: "google",
  keyless: true,
  configured: (e) => !!e.WEB_GOOGLE_BROWSER_PATH,
  async search(q, ctx) {
    if (!ctx.googleBrowser)
      throw new ProviderError("google: googleBrowser disabled");
    const exe = ctx.env?.WEB_GOOGLE_BROWSER_PATH;
    if (!exe)
      throw new ProviderError("google: WEB_GOOGLE_BROWSER_PATH not set");
    const url = `https://www.google.com/search?q=${encodeURIComponent(q.query)}`;
    const html = await new Promise<string>((resolveP, rejectP) => {
      const child = spawn(exe, ["--headless", "--dump-dom", url]);
      let out = "";
      const timer = setTimeout(() => {
        child.kill();
        rejectP(new ProviderError("google: timeout"));
      }, ctx.timeoutMs);
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        rejectP(new ProviderError(`google: ${e.message}`));
      });
      child.on("close", () => {
        clearTimeout(timer);
        resolveP(out);
      });
    });
    const out: SearchResult[] = [];
    for (const a of anchors(html)) {
      if (!a.href.includes("/url?q=") && !a.href.startsWith("http")) continue;
      out.push({
        title: cleanText(a.inner),
        url: resolve(a.href, "https://www.google.com"),
        snippet: "",
        source: "google",
      });
    }
    const res = dedupe(out, q.maxResults);
    if (!res.length) throw new ProviderError("no results parsed");
    return res;
  },
};
export const tierBProviders: SearchProvider[] = [
  duckduckgoProvider,
  startpageProvider,
  mojeekProvider,
  ecosiaProvider,
  googleProvider,
];
