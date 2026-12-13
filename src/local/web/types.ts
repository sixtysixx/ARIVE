export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
  publishedDate?: string;
}
export type Recency = "day" | "week" | "month" | "year";
export interface SearchQuery {
  query: string;
  maxResults: number;
  recency?: Recency;
}
export type FetchFn = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;
export interface ProviderContext {
  timeoutMs: number;
  fetchFn: FetchFn;
  env?: Record<string, string | undefined>;
  googleBrowser?: boolean;
}
export interface SearchProvider {
  id: string;
  keyless: boolean;
  configured(env: Record<string, string | undefined>): boolean;
  search(q: SearchQuery, ctx: ProviderContext): Promise<SearchResult[]>;
}
export const KNOWN_PROVIDER_IDS: readonly string[] = [
  "keenable",
  "parallel",
  "hackernews",
  "exa",
  "firecrawl",
  "perplexity",
  "duckduckgo",
  "startpage",
  "mojeek",
  "ecosia",
  "google",
];
export class ProviderError extends Error {
  status?: number;
  constructor(msg: string, status?: number) {
    super(msg);
    this.name = "ProviderError";
    this.status = status;
  }
}
export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
export function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null
    ? (v as Record<string, unknown>)
    : {};
}
export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
