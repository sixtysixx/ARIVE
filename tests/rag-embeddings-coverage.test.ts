import { describe, expect, test } from "bun:test";
import {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OPENAI_URL,
  createEmbeddingProvider,
} from "../src/local/rag/embeddings.js";

describe("rag embeddings coverage", () => {
  test("default URLs", () => {
    expect(DEFAULT_OLLAMA_URL).toBe("http://127.0.0.1:11434");
    expect(DEFAULT_OPENAI_URL).toBe("https://api.openai.com/v1");
  });

  test("createEmbeddingProvider returns undefined for provider none", () => {
    const result = createEmbeddingProvider({
      provider: "none",
      apiKeyEnv: "OPENAI_API_KEY",
      batchSize: 32,
      timeoutMs: 30_000,
    });
    expect(result).toBeUndefined();
  });

  test("createEmbeddingProvider builds ollama provider", () => {
    const result = createEmbeddingProvider({
      provider: "ollama",
      apiKeyEnv: "OPENAI_API_KEY",
      batchSize: 32,
      timeoutMs: 30_000,
    });
    expect(result?.id).toBe("ollama:nomic-embed-text");
    expect(result?.provider).toBe("ollama");
  });
});

function withFetch(
  impl: (url: string | URL | Request, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> {
  const orig = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = orig;
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const ollamaConfig = {
  provider: "ollama" as const,
  model: "nomic-embed-text",
  apiKeyEnv: "OPENAI_API_KEY",
  batchSize: 32,
  timeoutMs: 5_000,
};

describe("rag embeddings coverage extras", () => {
  test("ollama embed normalizes vectors", async () => {
    const provider = createEmbeddingProvider(ollamaConfig)!;
    await withFetch(
      async () =>
        jsonResponse({
          embeddings: [
            [3, 4],
            [0, 2],
          ],
        }),
      async () => {
        const vectors = await provider.embed(["a", "b"]);
        expect(vectors.length).toBe(2);
        expect(vectors[0][0]).toBeCloseTo(0.6);
        expect(vectors[1][1]).toBeCloseTo(1);
      },
    );
  });

  test("rejects empty, zero-norm, and malformed vectors", async () => {
    const provider = createEmbeddingProvider(ollamaConfig)!;
    const run = (embeddings: unknown) =>
      withFetch(
        async () => jsonResponse({ embeddings }),
        async () => {
          await expect(provider.embed(["a"])).rejects.toThrow();
        },
      );
    await run([[]]);
    await run([[0, 0]]);
    await run(["not-a-vector"]);
    await run([]);
    await run("not-an-array");
  });

  test("rejects mixed vector dimensions", async () => {
    const provider = createEmbeddingProvider(ollamaConfig)!;
    await withFetch(
      async () =>
        jsonResponse({
          embeddings: [
            [1, 0],
            [1, 0, 0],
          ],
        }),
      async () => {
        await expect(provider.embed(["a", "b"])).rejects.toThrow(
          /mixed vector dimensions/,
        );
      },
    );
  });

  test("reports HTTP errors and non-JSON responses", async () => {
    const provider = createEmbeddingProvider(ollamaConfig)!;
    await withFetch(
      async () => new Response("server exploded", { status: 500 }),
      async () => {
        await expect(provider.embed(["a"])).rejects.toThrow(
          /Embeddings request failed \(500\)/,
        );
      },
    );
    await withFetch(
      async () => new Response("not json at all", { status: 200 }),
      async () => {
        await expect(provider.embed(["a"])).rejects.toThrow(
          /non-JSON response/,
        );
      },
    );
  });

  test("openai provider requires an API key", async () => {
    const provider = createEmbeddingProvider({
      provider: "openai",
      apiKeyEnv: "ARIVE_TEST_MISSING_KEY",
      batchSize: 32,
      timeoutMs: 5_000,
    })!;
    delete process.env.ARIVE_TEST_MISSING_KEY;
    await expect(provider.embed(["a"])).rejects.toThrow(
      /requires ARIVE_TEST_MISSING_KEY/,
    );
  });

  test("openai provider orders data by index and rejects non-array data", async () => {
    const provider = createEmbeddingProvider({
      provider: "openai",
      apiKeyEnv: "ARIVE_TEST_KEY",
      batchSize: 32,
      timeoutMs: 5_000,
    })!;
    process.env.ARIVE_TEST_KEY = "test-key";
    try {
      await withFetch(
        async () =>
          jsonResponse({
            data: [
              { index: 1, embedding: [0, 2] },
              { index: 0, embedding: [3, 4] },
            ],
          }),
        async () => {
          const vectors = await provider.embed(["a", "b"]);
          expect(vectors[0][0]).toBeCloseTo(0.6);
          expect(vectors[1][1]).toBeCloseTo(1);
        },
      );
      await withFetch(
        async () => jsonResponse({ data: "nope" }),
        async () => {
          await expect(provider.embed(["a"])).rejects.toThrow(
            /vector\(s\) for 1 input/,
          );
        },
      );
    } finally {
      delete process.env.ARIVE_TEST_KEY;
    }
  });
});
