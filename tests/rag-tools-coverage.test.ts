import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRagTools } from "../src/local/rag/tools.js";
import { RagStore } from "../src/local/rag/store.js";
import { defaultConfig } from "../src/core/config.js";

function tempStore(): { store: RagStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-rag-tools-"));
  const config = defaultConfig().rag;
  config.dbPath = path.join(dir, "rag.db");
  const store = new RagStore(config);
  return { store, dir };
}

describe("rag tools coverage", () => {
  test("createRagTools returns tools", () => {
    const { store, dir } = tempStore();
    const tools = createRagTools(store);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools[0].name).toBe("rag_index");
    store.close();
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
  });

  test("rag_stats handler", async () => {
    const { store, dir } = tempStore();
    const tools = createRagTools(store);
    const statsTool = tools.find((t) => t.name === "rag_stats");
    if (statsTool) {
      const result = await statsTool.handler({});
      expect(result.content).toBeDefined();
    }
    store.close();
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
  });
});

describe("rag tools coverage extras", () => {
  test("handlers surface store errors", async () => {
    const failing = {
      index: async () => {
        throw new Error("index failed");
      },
      query: async () => {
        throw new Error("query failed");
      },
      stats: () => {
        throw new Error("stats failed");
      },
      forget: () => {
        throw new Error("forget failed");
      },
    } as unknown as RagStore;
    const tools = createRagTools(failing);
    const byName = (name: string) => tools.find((t) => t.name === name)!;

    const indexOut = await byName("rag_index").handler({ path: "." });
    expect(indexOut.isError).toBe(true);

    const queryOut = await byName("rag_query").handler({ query: "x" });
    expect(queryOut.isError).toBe(true);

    const statsOut = await byName("rag_stats").handler({});
    expect(statsOut.isError).toBe(true);

    const forgetOut = await byName("rag_forget").handler({});
    expect(forgetOut.isError).toBe(true);
  });
});
