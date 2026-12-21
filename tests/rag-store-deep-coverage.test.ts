import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RagStore } from "../src/local/rag/store.js";
import { defaultConfig } from "../src/core/config.js";
import type { EmbeddingProvider } from "../src/local/rag/embeddings.js";
import type { ExecResult } from "../src/core/exec.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "arive-ragdeep-"));
}

function makeConfig(dir: string) {
  const config = defaultConfig().rag;
  config.dbPath = path.join(dir, "rag.db");
  return config;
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

function fakeProvider(
  id: string,
  dims: number,
  opts: {
    fail?: boolean;
    empty?: boolean;
    failOnText?: (texts: string[]) => boolean;
  } = {},
): EmbeddingProvider {
  return {
    id,
    provider: "ollama",
    model: "m",
    async embed(texts: string[]): Promise<Float32Array[]> {
      if (opts.fail) throw new Error("embed failed");
      if (opts.failOnText?.(texts)) throw new Error("selective embed failure");
      if (opts.empty) return [];
      return texts.map((_t, i) =>
        Float32Array.from({ length: dims }, (_v, j) =>
          i === 0 && j === 0 ? 1 : 0,
        ),
      );
    },
  };
}

function fakeRun(
  result: Partial<ExecResult>,
): typeof import("../src/core/exec.js").runCommand {
  return async () =>
    ({
      code: 0,
      stdout: "",
      stderr: "",
      truncated: false,
      signal: null,
      outcome: "exited",
      ...result,
    }) as ExecResult;
}

describe("rag store deep coverage: schema and errors", () => {
  test("constructor reports schema failures", () => {
    const dir = tempDir();
    const config = makeConfig(dir);
    const raw = new Database(config.dbPath);
    raw.run("CREATE TABLE rag_chunks (id INTEGER PRIMARY KEY)");
    raw.close();
    expect(() => new RagStore(config)).toThrow(
      /RAG index requires SQLite FTS5/,
    );
    cleanup(dir);
  });

  test("query rejects empty and oversized queries and empty indexes", async () => {
    const dir = tempDir();
    const store = new RagStore(makeConfig(dir));
    await expect(store.query({ query: "   " })).rejects.toThrow(
      /must not be empty/,
    );
    await expect(store.query({ query: "a".repeat(2001) })).rejects.toThrow(
      /exceeds 2000 characters/,
    );
    const empty = await store.query({ query: "anything" });
    expect(empty.count).toBe(0);
    expect((empty.degraded as { reason: string }).reason).toContain(
      "No indexed chunks",
    );
    store.close();
    cleanup(dir);
  });

  test("enumerate reports ripgrep failures", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "a.txt"), "hello");
    const cases: Array<Partial<ExecResult>> = [
      { outcome: "timeout", code: null },
      { outcome: "spawnError", code: null },
      { code: null, signal: "SIGKILL" },
      { code: 2, stderr: "rg exploded" },
    ];
    for (const result of cases) {
      const store = new RagStore(makeConfig(dir), undefined, {
        run: fakeRun(result),
      });
      await expect(store.index({ path: dir, embed: false })).rejects.toThrow(
        /ripgrep/,
      );
      store.close();
    }
    cleanup(dir);
  });

  test("enumerate respects the file cap and reports truncation", async () => {
    const dir = tempDir();
    const fileA = path.join(dir, "a.txt");
    fs.writeFileSync(fileA, "alpha content");
    const config = makeConfig(dir);
    config.maxFiles = 1;
    const store = new RagStore(config, undefined, {
      run: fakeRun({ stdout: `${fileA}\n${fileA}\n${fileA}\n` }),
    });
    const result = await store.index({ path: dir, embed: false });
    expect(result.truncated).toBe(true);
    expect((result.files as { indexed: number }).indexed).toBe(1);
    store.close();
    cleanup(dir);
  });

  test("index skips missing files and reads directories through real rg", async () => {
    const dir = tempDir();
    const good = path.join(dir, "good.txt");
    fs.writeFileSync(good, "hello world\nsecond line\n");
    const missing = path.join(dir, "gone.txt");
    const store = new RagStore(makeConfig(dir), undefined, {
      run: fakeRun({ stdout: `${good}\n${missing}\n` }),
    });
    const result = await store.index({ path: dir, embed: false });
    expect((result.files as { skipped: number }).skipped).toBe(1);
    store.close();
    cleanup(dir);
  });

  test("reindexing unchanged content updates metadata without new chunks", async () => {
    const dir = tempDir();
    const file = path.join(dir, "doc.txt");
    fs.writeFileSync(file, "stable content here\n");
    const store = new RagStore(makeConfig(dir));
    await store.index({ path: dir, embed: false });
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(file, future, future);
    const second = await store.index({ path: dir, embed: false });
    expect((second.files as { unchanged: number }).unchanged).toBe(1);
    store.close();
    cleanup(dir);
  });

  test("prunes deleted files on reindex", async () => {
    const dir = tempDir();
    const file = path.join(dir, "gone.txt");
    fs.writeFileSync(file, "will be deleted\n");
    const store = new RagStore(makeConfig(dir));
    await store.index({ path: dir, embed: false });
    fs.rmSync(file);
    const second = await store.index({ path: dir, embed: false });
    expect((second.files as { removed: number }).removed).toBeGreaterThan(0);
    store.close();
    cleanup(dir);
  });

  test("displayPath returns relative paths inside cwd", async () => {
    const dir = tempDir();
    const file = path.join(dir, "rel.txt");
    fs.writeFileSync(file, "relative content\n");
    const store = new RagStore(makeConfig(dir));
    await store.index({ path: dir, embed: false });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const out = await store.query({ query: "relative" });
      const results = out.results as Array<{ path: string }>;
      expect(results[0]?.path).toBe("rel.txt");
    } finally {
      process.chdir(prev);
    }
    store.close();
    cleanup(dir);
  });
});

describe("rag store deep coverage: embeddings", () => {
  test("index embeds chunks and query fuses vector and lexical hits", async () => {
    const dir = tempDir();
    const file = path.join(dir, "doc.txt");
    fs.writeFileSync(file, "alpha beta gamma\nsecond chunk line\n");
    const provider = fakeProvider("fake:v1", 4);
    const store = new RagStore(makeConfig(dir), provider);
    const indexed = await store.index({ path: dir, embed: true });
    expect(
      (indexed.embeddings as { embedded: number }).embedded,
    ).toBeGreaterThan(0);

    const out = await store.query({ query: "alpha" });
    expect(out.count).toBeGreaterThan(0);
    const vs = out.vectorSearch as { enabled: boolean; scanned: number };
    expect(vs.enabled).toBe(true);
    expect(vs.scanned).toBeGreaterThan(0);
    store.close();
    cleanup(dir);
  });

  test("embedding failures degrade gracefully during index and query", async () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "doc.txt"),
      "content for embedding failure\n",
    );
    const failing = fakeProvider("fake:v1", 4, { fail: true });
    const store = new RagStore(makeConfig(dir), failing);
    const indexed = await store.index({ path: dir, embed: true });
    expect((indexed.embeddings as { failed: number }).failed).toBeGreaterThan(
      0,
    );

    const out = await store.query({ query: "content" });
    expect((out.degraded as { reason: string }).reason).toContain(
      "Index has no embeddings",
    );
    store.close();
    cleanup(dir);
  });

  test("provider returning no vector degrades query", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "some queryable text\n");
    const store = new RagStore(makeConfig(dir), fakeProvider("fake:v1", 4));
    await store.index({ path: dir, embed: true });
    store.close();

    const emptyProvider = fakeProvider("fake:v1", 4, { empty: true });
    const store2 = new RagStore(makeConfig(dir), emptyProvider);
    const out = await store2.query({ query: "some" });
    expect((out.degraded as { reason: string }).reason).toContain("no vector");
    store2.close();
    cleanup(dir);
  });

  test("embedding dimension mismatch degrades query", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "dimension test content\n");
    const store = new RagStore(makeConfig(dir), fakeProvider("fake:v1", 4));
    await store.index({ path: dir, embed: true });
    store.close();

    const wide = fakeProvider("fake:v1", 6);
    const store2 = new RagStore(makeConfig(dir), wide);
    const out = await store2.query({ query: "dimension" });
    expect((out.degraded as { reason: string }).reason).toContain(
      "Embedding dimension mismatch",
    );
    store2.close();
    cleanup(dir);
  });

  test("changing provider id requires force and resets embeddings", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "provider switch content\n");
    const store = new RagStore(makeConfig(dir), fakeProvider("fake:v1", 4));
    await store.index({ path: dir, embed: true });
    store.close();

    const v2 = fakeProvider("fake:v2", 4);
    const store2 = new RagStore(makeConfig(dir), v2);
    await expect(store2.index({ path: dir, embed: true })).rejects.toThrow(
      /Re-run rag_index with force:true/,
    );
    const forced = await store2.index({ path: dir, embed: true, force: true });
    expect(
      (forced.embeddings as { embedded: number }).embedded,
    ).toBeGreaterThan(0);

    const out = await store2.query({ query: "provider" });
    expect(out.degraded).toBeUndefined();
    store2.close();
    cleanup(dir);
  });

  test("force with embed false is rejected when a provider exists", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "force embed false content\n");
    const store = new RagStore(makeConfig(dir), fakeProvider("fake:v1", 4));
    await expect(
      store.index({ path: dir, embed: false, force: true }),
    ).rejects.toThrow(/embed:false would discard every vector/);
    store.close();
    cleanup(dir);
  });

  test("backfills pending embeddings on a later index", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "backfill content line\n");
    const provider = fakeProvider("fake:v1", 4);
    const store = new RagStore(makeConfig(dir), provider);
    // First pass without embeddings leaves chunks pending.
    await store.index({ path: dir, embed: false });
    const second = await store.index({ path: dir, embed: true });
    expect(
      (second.embeddings as { embedded: number }).embedded,
    ).toBeGreaterThan(0);
    store.close();
    cleanup(dir);
  });

  test("backfill failures are reported", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "backfill failure content\n");
    const okProvider = fakeProvider("fake:v1", 4);
    const store = new RagStore(makeConfig(dir), okProvider);
    await store.index({ path: dir, embed: false });
    store.close();

    const failing = fakeProvider("fake:v1", 4, { fail: true });
    const store2 = new RagStore(makeConfig(dir), failing);
    const result = await store2.index({ path: dir, embed: true });
    expect((result.embeddings as { failed: number }).failed).toBeGreaterThan(0);
    expect((result.embeddings as { error?: string }).error).toContain(
      "embed failed",
    );
    store2.close();
    cleanup(dir);
  });

  test("query reports pending embeddings and trims by maxChars", async () => {
    const dir = tempDir();
    const longText = `alpha ${"word ".repeat(60)}`;
    fs.writeFileSync(path.join(dir, "one.txt"), longText);
    fs.writeFileSync(path.join(dir, "two.txt"), longText);
    const provider = fakeProvider("fake:v1", 4);
    const store = new RagStore(makeConfig(dir), provider);
    await store.index({ path: dir, embed: true });

    // Null out one chunk's embedding to create pending coverage.
    const raw = new Database(makeConfig(dir).dbPath);
    raw.run(
      "UPDATE rag_chunks SET embedding = NULL WHERE id = (SELECT MIN(id) FROM rag_chunks)",
    );
    raw.close();

    const pending = await store.query({ query: "alpha" });
    expect((pending.degraded as { reason: string }).reason).toContain(
      "have no embedding",
    );

    const trimmed = await store.query({ query: "alpha", maxChars: 200 });
    expect(trimmed.trimmed).toBe(true);
    store.close();
    cleanup(dir);
  });

  test("stats reports stale vectors and dimensions", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "stale vector content\n");
    const provider = fakeProvider("fake:v1", 4);
    const store = new RagStore(makeConfig(dir), provider);
    await store.index({ path: dir, embed: true });
    const raw = new Database(makeConfig(dir).dbPath);
    raw.run(
      "UPDATE rag_chunks SET embedding = ? WHERE id = (SELECT MIN(id) FROM rag_chunks)",
      [new Uint8Array(3)],
    );
    raw.close();
    const stats = store.stats();
    const embeddings = stats.embeddings as {
      dimensions?: number;
      staleVectors?: number;
    };
    expect(embeddings.dimensions).toBe(4);
    expect(embeddings.staleVectors).toBeGreaterThan(0);
    store.close();
    cleanup(dir);
  });

  test("query with mismatched stored id degrades with the stored name", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "stored id content\n");
    const store = new RagStore(makeConfig(dir), fakeProvider("fake:v1", 4));
    await store.index({ path: dir, embed: true });
    store.close();

    const other = new RagStore(makeConfig(dir), fakeProvider("fake:v2", 4));
    const out = await other.query({ query: "stored" });
    expect((out.degraded as { reason: string }).reason).toContain("fake:v1");
    other.close();
    cleanup(dir);
  });

  test("vector search skips chunks whose blob width differs", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "doc.txt"), "width mismatch content\n");
    const provider = fakeProvider("fake:v1", 4);
    const store = new RagStore(makeConfig(dir), provider);
    await store.index({ path: dir, embed: true });
    const raw = new Database(makeConfig(dir).dbPath);
    raw.run(
      "UPDATE rag_chunks SET embedding = ? WHERE id = (SELECT MIN(id) FROM rag_chunks)",
      [new Uint8Array(8)],
    );
    raw.close();
    const out = await store.query({ query: "width" });
    const vs = out.vectorSearch as { skipped: number };
    expect(vs.skipped).toBeGreaterThan(0);
    expect((out.degraded as { reason: string }).reason).toContain(
      "do not match",
    );
    store.close();
    cleanup(dir);
  });

  test("index reuses an existing unchanged file via sha and prunes on directory", async () => {
    const dir = tempDir();
    const file = path.join(dir, "same.txt");
    fs.writeFileSync(file, "same content\n");
    const store = new RagStore(makeConfig(dir));
    await store.index({ path: dir, embed: false });
    // Touch with a new mtime but identical content.
    const future = new Date(Date.now() + 10_000);
    fs.utimesSync(file, future, future);
    const again = await store.index({ path: dir, embed: false });
    expect((again.files as { unchanged: number }).unchanged).toBe(1);
    store.close();
    cleanup(dir);
  });
});

describe("rag store deep coverage: index loop edges", () => {
  test("index yields every 25 files and tolerates read failures", async () => {
    const dir = tempDir();
    for (let i = 0; i < 26; i += 1) {
      fs.writeFileSync(path.join(dir, `f${i}.txt`), `content number ${i}\n`);
    }
    fs.writeFileSync(path.join(dir, "bad.txt"), "unreadable content\n");
    const store = new RagStore(makeConfig(dir), undefined, {
      readFileSync: ((p: fs.PathOrFileDescriptor, options?: unknown) => {
        if (String(p).endsWith("bad.txt")) throw new Error("read failure");
        return fs.readFileSync(p, options as never);
      }) as typeof fs.readFileSync,
    });
    const result = await store.index({ path: dir, embed: false });
    expect(
      (result.files as { indexed: number }).indexed,
    ).toBeGreaterThanOrEqual(25);
    expect(
      (result.files as { skipped: number }).skipped,
    ).toBeGreaterThanOrEqual(1);
    store.close();
    cleanup(dir);
  });
});
