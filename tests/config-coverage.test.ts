import { describe, expect, test } from "bun:test";
import {
  defaultConfig,
  mergeConfig,
  loadConfig,
  NAMESPACES,
} from "../src/core/config.js";

describe("config coverage", () => {
  test("defaultConfig returns config object", () => {
    const cfg = defaultConfig();
    expect(cfg).toBeDefined();
  });

  test("loadConfig returns config", () => {
    const cfg = loadConfig();
    expect(cfg).toBeDefined();
  });

  test("mergeConfig returns config", () => {
    const result = mergeConfig({ name: "test" });
    expect(result).toBeDefined();
  });

  test("NAMESPACES includes expected values", () => {
    expect(NAMESPACES).toContain("rag");
    expect(NAMESPACES).toContain("mem");
    expect(NAMESPACES).toContain("verify");
  });
});
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  validate,
  defaultConfig as defaultConfigForTest,
} from "../src/core/config.js";

function writeConfigFile(obj: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-cfg-"));
  const file = path.join(dir, "arive.config.json");
  fs.writeFileSync(file, JSON.stringify(obj));
  return file;
}

function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => void,
): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(vars)) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("config coverage extras", () => {
  test("mergeConfig merges server, web, rag, and embeddings fields", () => {
    const cfg = mergeConfig({
      server: { name: "n", version: "v" },
      web: {
        googleBrowser: true,
        keyless: false,
        timeoutMs: 5000,
        chain: ["keenable"],
      },
      rag: {
        dbPath: "x.db",
        chunkChars: 500,
        chunkOverlapChars: 10,
        maxFileBytes: 1000,
        maxFiles: 5,
        defaultTopK: 3,
        maxTopK: 10,
        maxPerFile: 2,
        maxVectorScan: 100,
        embeddings: {
          provider: "ollama",
          model: "m",
          baseUrl: "http://x",
          apiKeyEnv: "K",
          batchSize: 4,
          timeoutMs: 1000,
        },
      },
    });
    expect(cfg.server.name).toBe("n");
    expect(cfg.server.version).toBe("v");
    expect(cfg.web.googleBrowser).toBe(true);
    expect(cfg.rag.maxFileBytes).toBe(1000);
    expect(cfg.rag.maxVectorScan).toBe(100);
    expect(cfg.rag.embeddings.baseUrl).toBe("http://x");
    expect(cfg.rag.embeddings.apiKeyEnv).toBe("K");
    expect(cfg.rag.embeddings.batchSize).toBe(4);
    expect(cfg.rag.embeddings.timeoutMs).toBe(1000);
  });

  test("mergeConfig rejects bad guard rule shapes", () => {
    expect(() => mergeConfig({ hooks: { guards: ["nope"] } })).toThrow(
      /expected an object/,
    );
    expect(() =>
      mergeConfig({
        hooks: {
          guards: [
            {
              id: "g",
              scope: "args",
              action: "block",
              condition: 5,
              guidance: "g",
            },
          ],
        },
      }),
    ).toThrow(/non-empty string/);
    expect(() => mergeConfig({ hooks: { guards: {} } })).toThrow(
      /expected an array/,
    );
    expect(() => mergeConfig({ hooks: { docs: {} } })).toThrow(
      /expected an array/,
    );
  });

  test("mergeConfig validates astCondition fields", () => {
    const guard = (astCondition: unknown) => ({
      hooks: {
        guards: [
          {
            id: "g",
            scope: "args",
            action: "block",
            guidance: "x",
            astCondition,
          },
        ],
      },
    });
    expect(() => mergeConfig(guard("nope"))).toThrow(
      /astCondition must be an object/,
    );
    expect(() => mergeConfig(guard({}))).toThrow(/astCondition.pattern/);
    expect(() => mergeConfig(guard({ pattern: "x" }))).toThrow(
      /astCondition.lang/,
    );
    expect(() =>
      mergeConfig(guard({ pattern: "x", lang: "ts", selector: "" })),
    ).toThrow(/astCondition.selector/);
    expect(() =>
      mergeConfig(guard({ pattern: "x", lang: "ts", strictness: "bogus" })),
    ).toThrow(/astCondition.strictness/);
    const ok = mergeConfig(
      guard({ pattern: "x", lang: "ts", strictness: "ast", selector: "foo" }),
    );
    expect(ok.hooks.guards[0].astCondition?.strictness).toBe("ast");
  });

  test("mergeConfig rejects bad doc hooks", () => {
    expect(() => mergeConfig({ hooks: { docs: ["nope"] } })).toThrow(
      /expected an object/,
    );
    expect(() =>
      mergeConfig({ hooks: { docs: [{ id: "-bad", tool: ".", text: "x" }] } }),
    ).toThrow(/docs\[0\]: id/);
    expect(() =>
      mergeConfig({ hooks: { docs: [{ id: "ok", tool: "", text: "x" }] } }),
    ).toThrow(/docs\[0\]: tool/);
    expect(() =>
      mergeConfig({ hooks: { docs: [{ id: "ok", tool: ".", text: "" }] } }),
    ).toThrow(/docs\[0\]: text/);
  });

  test("mergeConfig merges downstream entries and rejects in-process namespaces", () => {
    expect(() => mergeConfig({ downstreams: [{ namespace: "sh" }] })).toThrow(
      /served in-process/,
    );
    const cfg = mergeConfig({
      downstreams: [
        {
          namespace: "think",
          env: { a: "x", b: 1 },
          connectTimeoutMs: 1234,
          callTimeoutMs: 2345,
          cwd: "/tmp",
        },
      ],
    });
    const think = cfg.downstreams.find((d) => d.namespace === "think");
    expect(think?.env).toEqual({ a: "x" });
    expect(think?.connectTimeoutMs).toBe(1234);
    expect(think?.callTimeoutMs).toBe(2345);
    expect(think?.cwd).toBe("/tmp");
  });

  test("env overrides apply enable, compress, threshold, db paths, search max", () => {
    const file = writeConfigFile({});
    withEnv(
      {
        ARIVE_ENABLE: "think,mem",
        ARIVE_COMPRESS: "0",
        ARIVE_COMPRESS_THRESHOLD: "123",
        ARIVE_MEMORY_DB: "/tmp/mem.db",
        ARIVE_RAG_DB: "/tmp/rag.db",
        ARIVE_SEARCH_MAX_RESULTS: "77",
        WEB_KEYLESS: "false",
        WEB_SEARCH_CHAIN: "keenable,duckduckgo",
        WEB_SEARCH_TIMEOUT_MS: "4321",
      },
      () => {
        const cfg = loadConfig(file);
        expect(cfg.compression.enabled).toBe(false);
        expect(cfg.compression.thresholdTokens).toBe(123);
        expect(cfg.memory.dbPath).toBe("/tmp/mem.db");
        expect(cfg.rag.dbPath).toBe("/tmp/rag.db");
        expect(cfg.search.maxResults).toBe(77);
        expect(cfg.web.keyless).toBe(false);
        expect(cfg.web.timeoutMs).toBe(4321);
        expect(
          cfg.downstreams.find((d) => d.namespace === "think")?.enabled,
        ).toBe(true);
        expect(cfg.downstreams.find((d) => d.namespace === "lh")?.enabled).toBe(
          false,
        );
      },
    );
  });

  test("env enable and disable conflict throws", () => {
    const file = writeConfigFile({});
    withEnv({ ARIVE_ENABLE: "think", ARIVE_DISABLE: "think" }, () => {
      expect(() => loadConfig(file)).toThrow(/both allowed by ARIVE_ENABLE/);
    });
  });

  test("anchorPaths anchors compression storeDir", () => {
    const file = writeConfigFile({ compression: { storeDir: "store" } });
    const cfg = loadConfig(file);
    expect(path.isAbsolute(cfg.compression.storeDir ?? "")).toBe(true);
  });

  test("loadConfig reports invalid JSON", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-cfg-"));
    const file = path.join(dir, "arive.config.json");
    fs.writeFileSync(file, "{ not json");
    expect(() => loadConfig(file)).toThrow(/Failed to parse config/);
  });

  test("validate rejects invalid values", () => {
    const cases: Array<(cfg: ReturnType<typeof defaultConfigForTest>) => void> =
      [
        (c) => {
          c.compression.thresholdTokens = 0;
        },
        (c) => {
          c.web.timeoutMs = 0;
        },
        (c) => {
          c.rag.chunkChars = 10;
        },
        (c) => {
          c.rag.maxFileBytes = 0;
        },
        (c) => {
          c.rag.maxFiles = 0;
        },
        (c) => {
          c.rag.defaultTopK = 0;
        },
        (c) => {
          c.rag.maxVectorScan = 0;
        },
        (c) => {
          c.rag.embeddings.batchSize = 0;
        },
        (c) => {
          c.rag.embeddings.timeoutMs = 0;
        },
      ];
    for (const mutate of cases) {
      const cfg = defaultConfigForTest();
      mutate(cfg);
      expect(() => validate(cfg)).toThrow();
    }
  });

  test("validate rejects duplicate downstreams and bad timeouts", () => {
    const dup = defaultConfigForTest();
    dup.downstreams.push({ ...dup.downstreams[0] });
    expect(() => validate(dup)).toThrow(/Duplicate downstream namespace/);

    const badConnect = defaultConfigForTest();
    badConnect.downstreams[0].connectTimeoutMs = 0;
    expect(() => validate(badConnect)).toThrow(/invalid connectTimeoutMs/);

    const badCall = defaultConfigForTest();
    badCall.downstreams[0].callTimeoutMs = 0;
    expect(() => validate(badCall)).toThrow(/invalid callTimeoutMs/);
  });
});
