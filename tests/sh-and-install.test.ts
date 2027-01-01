import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { evaluatePreToolUseHook } from "../src/cli/hook-eval.js";
import { runInstall, runUninstall } from "../src/cli/install.js";
import { gooseConfigFor, zedDirFor, type HomePaths } from "../src/cli/paths.js";
import { runUpdate } from "../src/cli/update.js";
import { buildInstructions } from "../src/core/catalog.js";
import { defaultConfig } from "../src/core/config.js";
import { SuggestionIndex } from "../src/core/suggestions.js";
import { createLspTools, shutdownLspTools } from "../src/local/lsp/tools.js";
import { workspaceCache } from "../src/local/sh/cache.js";
import { createShTools, shutdownShTools } from "../src/local/sh/tools.js";
import {
  clearWebCacheForTest,
  fetchUrl,
  validateUrlSsrf,
} from "../src/local/sh/web.js";

function textOf(res: CallToolResult): string {
  return res.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

describe("sh tools (fastsh equivalent)", () => {
  let tmpDir = "";
  const shMap = new Map(createShTools().map((t) => [t.name, t]));
  const callSh = async (name: string, args: Record<string, unknown>) =>
    (await shMap.get(name)!.handler(args)) as CallToolResult;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arive-sh-test-"));
    fs.writeFileSync(
      path.join(tmpDir, "app.ts"),
      [
        "export function alpha(n: number): number {",
        "  return n + 1;",
        "}",
        "export function beta(): string {",
        '  return "needle-in-code";',
        "}",
      ].join("\n") + "\n",
    );
    fs.writeFileSync(
      path.join(tmpDir, "data.json"),
      JSON.stringify({ items: [{ name: "a" }, { name: "b" }] }),
    );
  });

  afterAll(async () => {
    shutdownShTools();
    workspaceCache.invalidateAll();
    await new Promise((r) => setTimeout(r, 150));
    try {
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    } catch {
      // Windows may hold a handle briefly on a freshly killed child
    }
  });
  test("executes in-process built-in pipelines (rg, jq, outline, slice, awk) with zero spawn", async () => {
    const rgRes = await callSh("sh_run", {
      cmd: "rg --counts needle-in-code app.ts",
      cwd: tmpDir,
    });
    expect(rgRes.isError).toBeUndefined();
    expect(textOf(rgRes)).toContain("app.ts:1");
    expect(textOf(rgRes)).toContain("built-in");

    const jqRes = await callSh("sh_run", {
      cmd: "jq -r '.items[1].name' data.json",
      cwd: tmpDir,
    });
    expect(jqRes.isError).toBeUndefined();
    expect(textOf(jqRes)).toContain("b");

    const sliceRes = await callSh("sh_run", {
      cmd: "slice app.ts:1-2",
      cwd: tmpDir,
    });
    expect(sliceRes.isError).toBeUndefined();
    expect(textOf(sliceRes)).toContain("L1: export function alpha");
  });

  test("runs parallel and DAG-ordered sh_run_batch with $OUT_<id> wiring", async () => {
    const res = await callSh("sh_run_batch", {
      cwd: tmpDir,
      jobs: [
        { id: "first", cmd: "jq -r '.items[0].name' data.json" },
        { id: "second", cmd: "echo got-$OUT_first", after: ["first"] },
      ],
    });
    expect(res.isError).toBeUndefined();
    const out = textOf(res);
    expect(out).toContain("got-a");
    expect(out).toContain("2 jobs");
  });

  test("releases orphaned child pipe after 150ms instead of hanging", async () => {
    const t0 = Date.now();
    // Spawn a child via node/bun that launches a detached grandchild holding stdout/stderr open via stdio: 'inherit'.
    const script = [
      "const cp=require('child_process');",
      "cp.spawn(process.execPath,['-e','setTimeout(()=>{},4000)'],{detached:true,stdio:['ignore',1,2]}).unref();",
      "console.log('fast-exit');",
    ].join("");
    const cmd = `${process.execPath} -e "${script}"`;
    const res = await callSh("sh_run", { cmd, cwd: tmpDir, timeout_ms: 5000 });
    const elapsed = Date.now() - t0;
    expect(res.isError).toBeUndefined();
    const out = textOf(res);
    expect(out).toContain("fast-exit");
    expect(out).toContain("closed 1 background helper");
    expect(elapsed).toBeLessThan(2000);
  });

  test("manages background sh_session start/write/read/kill", async () => {
    const startRes = await callSh("sh_session", {
      action: "start",
      cmd: `${process.execPath} -e "process.stdin.on('data', d => console.log('ECHO:' + d.toString().trim())); console.log('READY')"`,
      cwd: tmpDir,
      wait_for: "READY",
    });
    const startText = textOf(startRes);
    const idMatch = /session (sh-\d+) started/.exec(startText);
    expect(idMatch).not.toBeNull();
    const id = idMatch![1]!;

    const writeRes = await callSh("sh_session", {
      action: "write",
      id,
      input: "hello\n",
      wait_for: "ECHO:hello",
    });
    expect(textOf(writeRes)).toContain("ECHO:hello");

    const killRes = await callSh("sh_session", { action: "kill", id });
    expect(textOf(killRes)).toContain("terminated");
  });

  test("blocks private/loopback URLs via SSRF guard and distills/caches live HTML", async () => {
    clearWebCacheForTest();
    await validateUrlSsrf("http://127.0.0.1:8080/secret").then(
      () => {
        throw new Error("expected SSRF rejection");
      },
      (err: Error) => expect(err.message).toMatch(/SSRF guard/),
    );
    await validateUrlSsrf("http://169.254.169.254/latest/meta-data").then(
      () => {
        throw new Error("expected SSRF rejection");
      },
      (err: Error) => expect(err.message).toMatch(/SSRF guard/),
    );

    const htmlSections = [
      "<html><body>",
      "<h1>Main Title</h1><p>Intro paragraph</p>",
      ...Array.from(
        { length: 40 },
        (_, i) =>
          `<h2>Section ${i + 1}</h2><p>Detail line ${i + 1} with facts.</p>`,
      ),
      "<h2>Target Chapter</h2><p>Buried answer token: ZEBRA_42.</p>",
      "</body></html>",
    ].join("\n");

    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        ETag: '"v1"',
      });
      res.end(htmlSections);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/doc`;

    try {
      const first = await fetchUrl({ url, allowLocalForTest: true });
      expect(first.exitCode).toBe(0);
      expect(first.stdout).toContain("[digest:");
      expect(first.stdout).toContain("Target Chapter");

      const drill = await fetchUrl({
        url,
        section: "Target Chapter",
        allowLocalForTest: true,
      });
      expect(drill.exitCode).toBe(0);
      expect(drill.fromCache).toBe(true);
      expect(drill.stdout).toContain("ZEBRA_42");
    } finally {
      server.close();
    }
  });
});

describe("installer, PreToolUse hooks, and server-side steering", () => {
  test("install --with-rules writes configs, rules, hooks and uninstall removes them cleanly", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arive-install-"));
    try {
      const homes: HomePaths = {
        userProfile: tmp,
        appData: path.join(tmp, "AppData", "Roaming"),
        localAppData: path.join(tmp, "AppData", "Local"),
        xdgConfig: path.join(tmp, ".config"),
        piAgentHome: path.join(tmp, ".pi", "agent"),
        ompAgentHome: path.join(tmp, ".omp", "agent"),
        omoHome: path.join(tmp, ".omo"),
        hermesHome: path.join(tmp, ".hermes"),
        codexHome: path.join(tmp, ".codex"),
        copilotHome: path.join(tmp, ".copilot"),
        grokHome: path.join(tmp, ".grok"),
      };
      fs.writeFileSync(
        path.join(tmp, ".claude.json"),
        JSON.stringify({ mcpServers: { existing: { command: "x" } } }),
      );
      fs.mkdirSync(path.join(tmp, ".claude"), { recursive: true });
      fs.mkdirSync(path.join(tmp, ".codex"), { recursive: true });
      fs.mkdirSync(path.join(tmp, ".omp", "agent"), { recursive: true });
      fs.mkdirSync(path.join(tmp, ".omo", "agent"), { recursive: true });
      fs.mkdirSync(path.join(tmp, ".hermes"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, ".hermes", "config.yaml"),
        "model: gpt-5\nmcp_servers: {}\n",
      );
      fs.mkdirSync(path.join(tmp, ".config", "opencode"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, ".config", "opencode", "opencode.json"),
        JSON.stringify({ mcp: { other: { type: "local", command: ["x"] } } }),
      );
      fs.mkdirSync(path.join(tmp, ".config", "kilo"), { recursive: true });
      fs.writeFileSync(path.join(tmp, ".config", "kilo", "kilo.jsonc"), "{}\n");
      fs.mkdirSync(path.join(tmp, ".gemini"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, ".gemini", "settings.json"),
        JSON.stringify({ theme: "Default" }),
      );
      fs.mkdirSync(path.join(tmp, ".copilot"), { recursive: true });
      const requiredHomes = homes as Required<HomePaths>;
      const gooseCfgPath = gooseConfigFor(process.platform, requiredHomes);
      const zedCfgPath = path.join(
        zedDirFor(process.platform, requiredHomes),
        "settings.json",
      );
      fs.mkdirSync(path.dirname(gooseCfgPath), { recursive: true });
      fs.mkdirSync(path.dirname(zedCfgPath), { recursive: true });

      const installOut = runInstall({
        withRules: true,
        homes,
        entryScript: "C:/arive/src/index.ts",
      });
      expect(installOut).toContain("Claude Code");
      expect(installOut).toContain("Codex CLI");
      expect(installOut).toContain("Hermes Agent");
      expect(installOut).toContain("Oh-My-Pi (OMP)");
      expect(installOut).toContain("Oh-My-OpenCode");
      expect(installOut).toContain("OpenCode");
      expect(installOut).toContain("Kilo Code");
      expect(installOut).toContain("Gemini CLI");
      expect(installOut).toContain("Copilot CLI");
      expect(installOut).toContain("Goose");
      expect(installOut).toContain("Zed");

      const claudeCfg = JSON.parse(
        fs.readFileSync(path.join(tmp, ".claude.json"), "utf8"),
      ) as {
        mcpServers: Record<string, unknown>;
      };
      expect(claudeCfg.mcpServers.existing).toBeDefined();
      expect(claudeCfg.mcpServers.arive).toBeDefined();
      expect(
        fs.existsSync(path.join(tmp, ".claude", "rules", "arive.md")),
      ).toBe(true);
      const claudeSettings = JSON.parse(
        fs.readFileSync(path.join(tmp, ".claude", "settings.json"), "utf8"),
      ) as {
        hooks: { PreToolUse: unknown[] };
      };
      expect(claudeSettings.hooks.PreToolUse.length).toBeGreaterThan(0);

      const codexToml = fs.readFileSync(
        path.join(tmp, ".codex", "config.toml"),
        "utf8",
      );
      expect(codexToml).toContain("[mcp_servers.arive]");

      const hermesYaml = fs.readFileSync(
        path.join(tmp, ".hermes", "config.yaml"),
        "utf8",
      );
      expect(hermesYaml).toContain("mcp_servers:");
      expect(hermesYaml).toContain("  arive:");
      expect(hermesYaml).toContain("pre_tool_call:");
      expect(fs.existsSync(path.join(tmp, ".hermes", "SOUL.md"))).toBe(true);
      expect(
        fs.existsSync(
          path.join(tmp, ".hermes", "agent-hooks", "arive-guard.mjs"),
        ),
      ).toBe(true);

      const ompCfg = JSON.parse(
        fs.readFileSync(path.join(tmp, ".omp", "agent", "mcp.json"), "utf8"),
      ) as {
        mcpServers: Record<string, unknown>;
      };
      expect(ompCfg.mcpServers.arive).toBeDefined();
      expect(
        fs.existsSync(path.join(tmp, ".omp", "agent", "rules", "arive.md")),
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(tmp, ".omp", "agent", "extensions", "arive-guard.ts"),
        ),
      ).toBe(true);

      const omoCfg = JSON.parse(
        fs.readFileSync(path.join(tmp, ".omo", "agent", "mcp.json"), "utf8"),
      ) as {
        mcpServers: Record<string, { type?: string }>;
      };
      expect(omoCfg.mcpServers.arive?.type).toBe("stdio");
      expect(fs.existsSync(path.join(tmp, ".omo", "rules", "arive.md"))).toBe(
        true,
      );
      expect(
        fs.existsSync(
          path.join(tmp, ".omo", "agent", "extensions", "arive-guard.ts"),
        ),
      ).toBe(true);

      // OpenCode V1 preservation when existing mcp.<other> is present
      const opencodeCfg = JSON.parse(
        fs.readFileSync(
          path.join(tmp, ".config", "opencode", "opencode.json"),
          "utf8",
        ),
      ) as {
        mcp: Record<string, { type?: string; command?: string[] }>;
      };
      expect(opencodeCfg.mcp.other).toBeDefined();
      expect(opencodeCfg.mcp.arive?.type).toBe("local");
      expect(
        fs.existsSync(
          path.join(tmp, ".config", "opencode", "plugins", "arive-guard.ts"),
        ),
      ).toBe(true);

      const kiloCfg = JSON.parse(
        fs.readFileSync(
          path.join(tmp, ".config", "kilo", "kilo.jsonc"),
          "utf8",
        ),
      ) as {
        mcp: Record<string, { type?: string }>;
      };
      expect(kiloCfg.mcp.arive?.type).toBe("local");

      const copilotCfg = JSON.parse(
        fs.readFileSync(path.join(tmp, ".copilot", "mcp-config.json"), "utf8"),
      ) as {
        mcpServers: Record<string, { tools?: string[] }>;
      };
      expect(copilotCfg.mcpServers.arive?.tools).toEqual(["*"]);
      expect(
        fs.existsSync(
          path.join(tmp, ".copilot", "instructions", "arive.instructions.md"),
        ),
      ).toBe(true);

      const geminiSettings = JSON.parse(
        fs.readFileSync(path.join(tmp, ".gemini", "settings.json"), "utf8"),
      ) as {
        mcpServers: Record<string, unknown>;
        hooks: { BeforeTool: unknown[] };
      };
      expect(geminiSettings.mcpServers.arive).toBeDefined();
      expect(geminiSettings.hooks.BeforeTool.length).toBeGreaterThan(0);

      const gooseYaml = fs.readFileSync(gooseCfgPath, "utf8");
      expect(gooseYaml).toContain("extensions:");
      expect(gooseYaml).toContain("  arive:");

      const zedCfg = JSON.parse(fs.readFileSync(zedCfgPath, "utf8")) as {
        context_servers: Record<string, { source?: string }>;
      };
      expect(zedCfg.context_servers.arive?.source).toBe("custom");

      const uninstallOut = runUninstall({ homes });
      expect(uninstallOut).toContain("removed");
      const claudeAfter = JSON.parse(
        fs.readFileSync(path.join(tmp, ".claude.json"), "utf8"),
      ) as {
        mcpServers: Record<string, unknown>;
      };
      expect(claudeAfter.mcpServers.arive).toBeUndefined();
      expect(claudeAfter.mcpServers.existing).toBeDefined();
      expect(
        fs.existsSync(path.join(tmp, ".claude", "rules", "arive.md")),
      ).toBe(false);
      expect(
        fs.existsSync(path.join(tmp, ".omp", "agent", "rules", "arive.md")),
      ).toBe(false);
      expect(
        fs.existsSync(
          path.join(tmp, ".omp", "agent", "extensions", "arive-guard.ts"),
        ),
      ).toBe(false);
      expect(fs.existsSync(path.join(tmp, ".omo", "rules", "arive.md"))).toBe(
        false,
      );
      expect(
        fs.existsSync(
          path.join(tmp, ".config", "opencode", "plugins", "arive-guard.ts"),
        ),
      ).toBe(false);
      expect(
        fs.existsSync(
          path.join(tmp, ".hermes", "agent-hooks", "arive-guard.mjs"),
        ),
      ).toBe(false);
      const hermesAfter = fs.readFileSync(
        path.join(tmp, ".hermes", "config.yaml"),
        "utf8",
      );
      expect(hermesAfter).not.toContain("  arive:");
      expect(hermesAfter).not.toContain("arive-guard");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("evaluatePreToolUseHook blocks raw Bash and Grep unless bypass token present", () => {
    const deniedBash = JSON.parse(
      evaluatePreToolUseHook(
        "claude-code",
        JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: "rg foo src" },
        }),
      ),
    ) as { hookSpecificOutput?: { permissionDecision?: string } };
    expect(deniedBash.hookSpecificOutput?.permissionDecision).toBe("deny");

    const allowedBypass = evaluatePreToolUseHook(
      "claude-code",
      JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: "git status # allow-shell" },
      }),
    );
    expect(allowedBypass).toBe("{}");

    const deniedGrep = JSON.parse(
      evaluatePreToolUseHook(
        "claude-code",
        JSON.stringify({
          tool_name: "Grep",
          tool_input: { pattern: "findSymbol" },
        }),
      ),
    ) as { hookSpecificOutput?: { permissionDecision?: string } };
    expect(deniedGrep.hookSpecificOutput?.permissionDecision).toBe("deny");

    const deniedHermes = JSON.parse(
      evaluatePreToolUseHook(
        "hermes",
        JSON.stringify({
          tool_name: "terminal",
          tool_input: { command: "grep -rn foo" },
        }),
      ),
    ) as { action?: string };
    expect(deniedHermes.action).toBe("block");

    const deniedGemini = JSON.parse(
      evaluatePreToolUseHook(
        "gemini-cli",
        JSON.stringify({
          tool_name: "run_shell_command",
          tool_input: { command: "ls" },
        }),
      ),
    ) as { decision?: string };
  });
  test("arive_capabilities and buildInstructions surface LSP symbol tools and sh_* tools", () => {
    const index = new SuggestionIndex();
    index.add([
      {
        role: "get_symbols_overview",
        tool: "get_symbols_overview",
        useWhen: "symbols",
      },
      { role: "find_symbol", tool: "find_symbol", useWhen: "find symbol" },
      { role: "sh_run", tool: "sh_run", useWhen: "run shell" },
    ]);
    const runtime = {
      resolveDynamic: () => undefined,
      isAvailable: () => true,
    };
    const instructions = buildInstructions(
      defaultConfig().hooks,
      [],
      index,
      runtime,
    );
    expect(instructions).toContain("find_symbol");
    expect(instructions).toContain("sh_run");
  });
  test("get_diagnostics handles a directory path cleanly", async () => {
    const tools = new Map(createLspTools().map((t) => [t.name, t]));
    const dir = path.resolve(import.meta.dir, "..", "src", "local", "sh");
    try {
      const res = (await tools
        .get("get_diagnostics")!
        .handler({ path: dir })) as CallToolResult;
      expect(res.isError).toBeUndefined();
      const parsed = JSON.parse(textOf(res)) as {
        root: string;
        files: unknown[];
      };
      expect(path.resolve(parsed.root)).toBe(dir);
    } finally {
      await shutdownLspTools();
    }
  }, 120_000);

  test("runUpdate supports dry-run, branch selection, and error propagation", async () => {
    const fakeRunner = async (cmd: string[]) => {
      if (cmd[0] === "git" && cmd[1] === "ls-remote") {
        return {
          exitCode: 0,
          stdout: "deadbeef1234567\trefs/heads/beta\n",
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: "installed arive-mcp@3.4.0", stderr: "" };
    };

    const dry = await runUpdate({
      dryRun: true,
      channel: "beta",
      fetcher: async () => ({ ok: true, json: async () => ({ version: "9.9.9" }) }),
      runner: fakeRunner,
    });
    expect(dry).toContain("dry-run");
    expect(dry).toContain(
      "bun add -g --no-cache github:sixtysixx/ARIVE#deadbeef1234567",
    );

    const dryMaster = await runUpdate({
      dryRun: true,
      channel: "master",
      fetcher: async () => ({ ok: true, json: async () => ({ version: "9.9.9" }) }),
      runner: fakeRunner,
    });
    expect(dryMaster).toContain(
      "bun add -g --no-cache github:sixtysixx/ARIVE#deadbeef1234567",
    );

    const calls: string[][] = [];
    const ok = await runUpdate({
      fetcher: async () => ({ ok: true, json: async () => ({ version: "9.9.9" }) }),
      runner: async (cmd) => {
        calls.push(cmd);
        if (cmd[0] === "git") return { exitCode: 1, stdout: "", stderr: "" };
        return { exitCode: 0, stdout: "installed arive-mcp@3.4.0", stderr: "" };
      },
    });
    expect(calls).toEqual([
      ["git", "ls-remote", "https://github.com/sixtysixx/ARIVE.git", "HEAD"],
      ["bun", "add", "-g", "--no-cache", "github:sixtysixx/ARIVE"],
    ]);
    expect(ok).toContain("arive update");
    expect(ok).toContain("─── Changelog ───");
    expect(ok).toContain("installed arive-mcp@3.4.0");

    await expect(
      runUpdate({
        fetcher: async () => ({ ok: true, json: async () => ({ version: "9.9.9" }) }),
        runner: async (cmd) => {
          if (cmd[0] === "git") return { exitCode: 1, stdout: "", stderr: "" };
          return {
            exitCode: 1,
            stdout: "",
            stderr: "network error",
          };
        },
      }),
    ).rejects.toThrow("arive update failed: network error");
  });
});
