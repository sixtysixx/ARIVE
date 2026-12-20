import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { WorkspaceCache } from "../src/local/sh/cache.js";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

type WatchListener = (event: string, filename: string | null) => void;

function fakeWatch(): {
  watch: typeof fs.watch;
  listeners: WatchListener[];
  errorHandlers: Array<() => void>;
  closedCount: () => number;
} {
  const listeners: WatchListener[] = [];
  const errorHandlers: Array<() => void> = [];
  let closed = 0;
  const watch = ((_dir: string, _opts: unknown, listener: WatchListener) => {
    listeners.push(listener);
    return {
      close() {
        closed += 1;
      },
      on(event: string, cb: () => void) {
        if (event === "error") errorHandlers.push(cb);
      },
    };
  }) as unknown as typeof fs.watch;
  return {
    watch,
    listeners,
    errorHandlers,
    closedCount: () => closed,
  };
}

describe("sh cache coverage", () => {
  test("caches files and reports stats", () => {
    const dir = tempDir("arive-shcache-");
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "hello");
    const cache = new WorkspaceCache(1024);
    expect(cache.enabled).toBe(true);
    expect(cache.readTextVerified(file)).toBe("hello");
    expect(cache.readTextVerified(file)).toBe("hello");
    const stats = cache.stats();
    expect(stats.entries).toBe(1);
    expect(stats.maxBytes).toBe(1024);
    cache.invalidatePath(file);
    expect(cache.stats().entries).toBe(0);
    cache.invalidateAll();
    cache.closeWatchers();
  });

  test("large files bypass the cache", () => {
    const dir = tempDir("arive-shcache-");
    const file = path.join(dir, "big.bin");
    fs.writeFileSync(file, "");
    fs.truncateSync(file, 9 * 1024 * 1024);
    const cache = new WorkspaceCache(1024);
    const bytes = cache.readFileVerified(file);
    expect(bytes.byteLength).toBe(9 * 1024 * 1024);
    expect(cache.stats().entries).toBe(0);
  });

  test("respects ARIVE_SH_NO_CACHE", () => {
    const dir = tempDir("arive-shcache-");
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "hi");
    const prev = process.env.ARIVE_SH_NO_CACHE;
    process.env.ARIVE_SH_NO_CACHE = "true";
    try {
      const cache = new WorkspaceCache();
      expect(cache.enabled).toBe(false);
      expect(cache.readTextVerified(file)).toBe("hi");
      expect(cache.stats().entries).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.ARIVE_SH_NO_CACHE;
      else process.env.ARIVE_SH_NO_CACHE = prev;
    }
  });

  test("evicts oldest entries past maxBytes", () => {
    const dir = tempDir("arive-shcache-");
    const a = path.join(dir, "a.txt");
    const b = path.join(dir, "b.txt");
    fs.writeFileSync(a, "1234567890");
    fs.writeFileSync(b, "1234567890");
    const cache = new WorkspaceCache(12);
    cache.readFileVerified(a);
    cache.readFileVerified(b);
    expect(cache.stats().entries).toBe(1);
  });

  test("watcher invalidates paths and handles errors", () => {
    const dir = tempDir("arive-shcache-");
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "hello");
    const fake = fakeWatch();
    const cache = new WorkspaceCache(1024, fake.watch);
    cache.readFileVerified(file);
    expect(fake.listeners.length).toBe(1);
    const listener = fake.listeners[0] as WatchListener;
    listener("change", "a.txt");
    listener("change", null);
    cache.closeWatchers();
    expect(fake.closedCount()).toBeGreaterThan(0);

    // Watcher error handlers drop the watcher from the map.
    const fake2 = fakeWatch();
    const cache2 = new WorkspaceCache(1024, fake2.watch);
    cache2.readFileVerified(file);
    for (const handler of fake2.errorHandlers) handler();
    expect(() => cache2.closeWatchers()).not.toThrow();
  });

  test("watcher close failures and watch failures are tolerated", () => {
    const dir = tempDir("arive-shcache-");
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "hello");
    const throwingWatch = (() => {
      throw new Error("watch unavailable");
    }) as unknown as typeof fs.watch;
    const cache = new WorkspaceCache(1024, throwingWatch);
    expect(cache.readTextVerified(file)).toBe("hello");

    const closeThrows = (() => {
      return {
        close() {
          throw new Error("close failed");
        },
        on() {},
      };
    }) as unknown as typeof fs.watch;
    const cache2 = new WorkspaceCache(1024, closeThrows);
    cache2.readFileVerified(file);
    expect(() => cache2.closeWatchers()).not.toThrow();
  });
});
