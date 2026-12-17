import * as fs from "node:fs";
import * as path from "node:path";

const DEFAULT_MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 8 * 1024 * 1024;

interface CachedFile {
  bytes: Buffer;
  size: number;
  mtimeMs: number;
  lastUsed: number;
}

export class WorkspaceCache {
  private readonly files = new Map<string, CachedFile>();
  private readonly dirEntries = new Map<string, string[]>();
  private readonly maxBytes: number;
  private totalBytes = 0;
  private tick = 0;
  private watchers = new Map<string, fs.FSWatcher>();
  private readonly watch: typeof fs.watch;

  constructor(
    maxBytes = DEFAULT_MAX_CACHE_BYTES,
    watch: typeof fs.watch = fs.watch,
  ) {
    this.maxBytes = maxBytes;
    this.watch = watch;
  }

  get enabled(): boolean {
    const raw =
      process.env.ARIVE_SH_NO_CACHE ?? process.env.FASTSH_NO_CACHE ?? "";
    return raw !== "1" && raw.toLowerCase() !== "true";
  }

  readFileVerified(absPath: string): Buffer {
    const resolved = path.resolve(absPath);
    if (!this.enabled) return fs.readFileSync(resolved);

    const stat = fs.statSync(resolved);
    if (stat.size > MAX_SINGLE_FILE_BYTES) {
      return fs.readFileSync(resolved);
    }

    const key = resolved.toLowerCase();
    const cached = this.files.get(key);
    if (
      cached &&
      cached.size === stat.size &&
      Math.abs(cached.mtimeMs - stat.mtimeMs) < 0.01
    ) {
      cached.lastUsed = ++this.tick;
      return cached.bytes;
    }

    const bytes = fs.readFileSync(resolved);
    this.putFile(key, {
      bytes,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      lastUsed: ++this.tick,
    });
    this.ensureWatcher(path.dirname(resolved));
    return bytes;
  }

  readTextVerified(absPath: string): string {
    return this.readFileVerified(absPath).toString("utf8");
  }

  invalidatePath(absPath: string): void {
    const resolved = path.resolve(absPath);
    const key = resolved.toLowerCase();
    const existing = this.files.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes.byteLength;
      this.files.delete(key);
    }
    this.dirEntries.delete(path.dirname(resolved).toLowerCase());
    this.dirEntries.delete(key);
  }

  invalidateAll(): void {
    this.files.clear();
    this.dirEntries.clear();
    this.totalBytes = 0;
  }

  closeWatchers(): void {
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
  }

  stats(): { entries: number; bytes: number; maxBytes: number } {
    return {
      entries: this.files.size,
      bytes: this.totalBytes,
      maxBytes: this.maxBytes,
    };
  }

  private putFile(key: string, entry: CachedFile): void {
    const prev = this.files.get(key);
    if (prev) this.totalBytes -= prev.bytes.byteLength;
    this.files.set(key, entry);
    this.totalBytes += entry.bytes.byteLength;
    this.evict();
  }

  private evict(): void {
    if (this.totalBytes <= this.maxBytes) return;
    const entries = [...this.files.entries()].sort(
      (a, b) => a[1].lastUsed - b[1].lastUsed,
    );
    for (const [key, entry] of entries) {
      if (this.totalBytes <= this.maxBytes) break;
      this.files.delete(key);
      this.totalBytes -= entry.bytes.byteLength;
    }
  }

  private ensureWatcher(dir: string): void {
    if (this.watchers.size >= 32) return;
    const key = dir.toLowerCase();
    if (this.watchers.has(key)) return;
    try {
      const watcher = this.watch(
        dir,
        { persistent: false },
        (_event, filename) => {
          if (typeof filename === "string" && filename) {
            this.invalidatePath(path.join(dir, filename));
          } else {
            this.dirEntries.delete(key);
          }
        },
      );
      watcher.on("error", () => {
        this.watchers.delete(key);
      });
      this.watchers.set(key, watcher);
    } catch {
      // Directory watching unavailable on some paths/platforms; mtime+size check remains authoritative.
    }
  }
}

export const workspaceCache = new WorkspaceCache();
