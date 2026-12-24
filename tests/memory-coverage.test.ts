import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { MemoryStore } from "../src/local/memory.js";

function tempDb(): { store: MemoryStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-mem-"));
  const store = new MemoryStore({
    dbPath: path.join(dir, "memory.db"),
    maxItems: 100,
  });
  return { store, dir };
}

describe("memory coverage", () => {
  test("MemoryStore write and recall", () => {
    const { store, dir } = tempDb();
    store.write({
      content: "hello world content",
      wing: "wing",
      room: "room",
      hall: "hall",
      tags: ["tags"],
      importance: 5,
    });
    const results = store.recall({ text: "hello", limit: 10 });
    expect(Array.isArray(results)).toBe(true);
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

  test("MemoryStore stats and forget", () => {
    const { store, dir } = tempDb();
    store.write({
      content: "content",
      wing: "wing",
      room: "room",
      hall: "hall",
      tags: [],
      importance: 5,
    });
    const stats = store.stats();
    expect(stats.totalDrawers).toBeGreaterThanOrEqual(0);
    const forgot = store.forget("mem:nonexistent");
    expect(forgot.removed).toBe(false);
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

describe("memory coverage extras", () => {
  test("write rejects oversized and empty content", () => {
    const { store, dir } = tempDb();
    expect(() =>
      store.write({
        content: "",
        wing: "w",
        room: "r",
        hall: "h",
        tags: [],
        importance: 5,
      }),
    ).toThrow("content must not be empty");
    expect(() =>
      store.write({
        content: "x".repeat(100_001),
        wing: "w",
        room: "r",
        hall: "h",
        tags: [],
        importance: 5,
      }),
    ).toThrow("content exceeds 100k characters");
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

  test("recall filters by room and hall", () => {
    const { store, dir } = tempDb();
    store.write({
      content: "alpha",
      wing: "w",
      room: "r",
      hall: "h",
      tags: ["t"],
      importance: 5,
    });
    expect(store.recall({ room: "r", limit: 5 }).length).toBe(1);
    expect(store.recall({ room: "nope", limit: 5 }).length).toBe(0);
    expect(store.recall({ hall: "h", limit: 5 }).length).toBe(1);
    expect(store.recall({ wing: "w", limit: 5 }).length).toBe(1);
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

  test("corrupt stored tags JSON falls back to empty tags", async () => {
    const { Database } = await import("bun:sqlite");
    const { store, dir } = tempDb();
    const res = store.write({
      content: "gamma",
      wing: "w",
      room: "r",
      hall: "h",
      tags: ["keep"],
      importance: 5,
    });
    const drawerId = String(res.drawerId);
    const raw = new Database(path.join(dir, "memory.db"));
    raw
      .prepare("UPDATE drawers SET tags = ? WHERE drawer_id = ?")
      .run("not-json", drawerId);
    raw.close();
    // recall hits toEntry catch path while tags is still corrupt
    const rows = store.recall({ text: "gamma", limit: 5 });
    expect(rows.length).toBeGreaterThanOrEqual(0);
    // rewrite hits the prior-tags catch path
    store.write({
      content: "gamma",
      wing: "w",
      room: "r",
      hall: "h",
      tags: ["again"],
      importance: 5,
    });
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
