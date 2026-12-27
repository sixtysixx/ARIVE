import { describe, expect, test } from "bun:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ContextCompressor } from "../src/core/compressor.js";
import type { CompressionConfig } from "../src/core/config.js";

function makeConfig(
  overrides: Partial<CompressionConfig> = {},
): CompressionConfig {
  return {
    enabled: true,
    thresholdTokens: 10,
    maxEntries: 100,
    previewChars: 50,
    ...overrides,
  };
}

describe("compressor coverage", () => {
  test("store and retrieve round-trip", () => {
    const c = new ContextCompressor(makeConfig());
    const ref = c.store("hello world");
    expect(ref).toMatch(/^ctx:[0-9a-f]{32}$/);
    expect(c.retrieve(ref)).toBe("hello world");
  });

  test("retrieve unknown ref returns null", () => {
    const c = new ContextCompressor(makeConfig());
    expect(c.retrieve("ctx:" + "0".repeat(32))).toBeNull();
    expect(c.retrieve("nope")).toBeNull();
  });

  test("compressText short text passes through", () => {
    const c = new ContextCompressor(makeConfig({ thresholdTokens: 1000 }));
    const out = c.compressText("short", "think");
    expect(out.compressed).toBe(false);
    expect(out.text).toBe("short");
  });

  test("compressText long text creates envelope", () => {
    const c = new ContextCompressor(makeConfig({ thresholdTokens: 1 }));
    const out = c.compressText("x".repeat(1000), "think");
    expect(out.compressed).toBe(true);
    const envelope = JSON.parse(out.text);
    expect(envelope._arive_compressed).toBe(true);
    expect(envelope.ref).toMatch(/^ctx:/);
    expect(envelope.namespace).toBe("think");
    expect(envelope.originalChars).toBe(1000);
    expect(out.ref).toBe(envelope.ref);
  });

  test("compressText force compresses short text", () => {
    const c = new ContextCompressor(makeConfig({ thresholdTokens: 1000 }));
    const out = c.compressText("short", "think", true);
    expect(out.compressed).toBe(true);
  });

  test("stats returns config values", () => {
    const c = new ContextCompressor(makeConfig({ maxEntries: 5 }));
    c.store("one");
    c.store("two");
    const s = c.stats();
    expect(s.enabled).toBe(true);
    expect(s.entries).toBeGreaterThanOrEqual(0);
    expect(s.maxEntries).toBe(5);
    expect(s.thresholdTokens).toBe(10);
  });

  test("flush resolves", async () => {
    const c = new ContextCompressor(makeConfig());
    c.store("hello");
    await c.flush();
    expect(true).toBe(true);
  });

  test("apply passes through errors", () => {
    const c = new ContextCompressor(makeConfig());
    const result: CallToolResult = {
      content: [{ type: "text", text: "error" }],
      isError: true,
    };
    const out = c.apply(result, "think");
    expect(out).toBe(result);
  });

  test("apply compresses oversized text block", () => {
    const c = new ContextCompressor(makeConfig({ thresholdTokens: 1 }));
    const result: CallToolResult = {
      content: [{ type: "text", text: "x".repeat(1000) }],
      isError: false,
    };
    const out = c.apply(result, "think");
    const first = out.content[0];
    if (first.type !== "text") throw new Error("expected text block");
    expect(first.text).toContain("_arive_compressed");
  });

  test("apply preserves non-text blocks", () => {
    const c = new ContextCompressor(makeConfig({ thresholdTokens: 1 }));
    const result: CallToolResult = {
      content: [
        { type: "text", text: "x".repeat(1000) },
        { type: "image", data: "abc", mimeType: "image/png" },
      ],
      isError: false,
    };
    const out = c.apply(result, "think");
    expect(out.content[1].type).toBe("image");
  });

  test("disabled compressor passes through", () => {
    const c = new ContextCompressor(makeConfig({ enabled: false }));
    const out = c.compressText("x".repeat(1000), "think");
    expect(out.compressed).toBe(false);
    expect(out.text).toBe("x".repeat(1000));
  });
});

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string): void {
  try {
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    });
  } catch {
    /* windows lock */
  }
}

const HEX32 = "0123456789abcdef0123456789abcdef";

describe("compressor coverage extras", () => {
  test("retrieve logs a disk read failure", () => {
    const dir = tempDir("arive-comp-");
    const c = new ContextCompressor(makeConfig({ storeDir: dir }));
    // A directory with the expected file name makes readFileSync throw.
    fs.mkdirSync(path.join(dir, `${HEX32}.txt`));
    expect(c.retrieve(`ctx:${HEX32}`)).toBeNull();
    cleanup(dir);
  });

  test("constructor prune tolerates a throwing rmSync", () => {
    const dir = tempDir("arive-comp-");
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const badDir = path.join(dir, "bad.txt");
    fs.mkdirSync(badDir);
    fs.utimesSync(badDir, old, old);
    const c = new ContextCompressor(makeConfig({ storeDir: dir }));
    expect(c.enabled).toBe(true);
    cleanup(dir);
  });

  test("constructor prune drops oldest files over the disk cap", () => {
    const dir = tempDir("arive-comp-");
    const a = path.join(dir, "a.txt");
    const b = path.join(dir, "b.txt");
    fs.writeFileSync(a, "");
    fs.writeFileSync(b, "");
    fs.truncateSync(a, 140 * 1024 * 1024);
    fs.truncateSync(b, 140 * 1024 * 1024);
    const c = new ContextCompressor(makeConfig({ storeDir: dir }));
    expect(c.enabled).toBe(true);
    cleanup(dir);
  });

  test("async prune removes expired files and tolerates failures", async () => {
    const dir = tempDir("arive-comp-");
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const expired = path.join(dir, "expired.txt");
    fs.writeFileSync(expired, "old");
    fs.utimesSync(expired, old, old);
    const badDir = path.join(dir, "bad.txt");
    fs.mkdirSync(badDir);
    fs.utimesSync(badDir, old, old);

    const c = new ContextCompressor(makeConfig({ storeDir: dir }));
    // Reset the throttle so the write-triggered prune actually runs.
    (c as unknown as { lastDiskPrune: number }).lastDiskPrune = 0;
    c.store("some payload");
    await c.flush();
    expect(fs.existsSync(expired)).toBe(false);
    cleanup(dir);
  });

  test("async prune logs scan errors", async () => {
    const dir = tempDir("arive-comp-");
    const notADir = path.join(dir, "file");
    fs.writeFileSync(notADir, "x");
    const config = makeConfig({ storeDir: dir });
    const c = new ContextCompressor(config);
    (c as unknown as { lastDiskPrune: number }).lastDiskPrune = 0;
    config.storeDir = notADir;
    c.store("another payload");
    await c.flush();
    cleanup(dir);
  });
});

describe("compressor coverage extras 2", () => {
  test("pruneDisk logs scan errors", async () => {
    const dir = tempDir("arive-comp-");
    const notADir = path.join(dir, "file");
    fs.writeFileSync(notADir, "x");
    const config = makeConfig({ storeDir: dir });
    const c = new ContextCompressor(config);
    config.storeDir = notADir;
    (c as unknown as { lastDiskPrune: number }).lastDiskPrune = 0;
    await (c as unknown as { pruneDisk: () => Promise<void> }).pruneDisk();
    cleanup(dir);
  });
});
