import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RagStore } from "../src/local/rag/store.js";
import { defaultConfig } from "../src/core/config.js";

function tempStore(): { store: RagStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-rag-"));
  const config = defaultConfig().rag;
  config.dbPath = path.join(dir, "rag.db");
  const store = new RagStore(config);
  return { store, dir };
}

describe("rag store coverage", () => {
  test("RagStore construct and stats", () => {
    const { store, dir } = tempStore();
    const stats = store.stats();
    expect(stats).toBeDefined();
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

  test("RagStore index and query", async () => {
    const { store, dir } = tempStore();
    const file = path.join(dir, "doc.txt");
    fs.writeFileSync(file, "hello world\nsecond line\n");
    await store.index({ path: dir, embed: false });
    const results = await store.query({ query: "hello", topK: 5 });
    expect(results).toBeDefined();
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
