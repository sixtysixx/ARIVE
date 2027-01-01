import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { evaluatePreToolUseHook, parseHookOutput } from "../src/cli/hook-eval.js";
import { runDoctor, runInstall, runUninstall } from "../src/cli/install.js";
import {
  defaultHermesRoot,
  defaultHomePaths,
  gooseConfigFor,
  vscodeUserDirFor,
  zedDirFor,
  type HomePaths,
} from "../src/cli/paths.js";
import { detectTargets } from "../src/cli/targets.js";
import {
  resolveRemoteCommit,
  resolveRemoteVersion,
  runUpdate,
} from "../src/cli/update.js";
import { VERSION } from "../src/core/version.js";
import {
  compareChangelog,
  formatChangelogDiff,
  readStoredUpdateVersion,
  writeStoredUpdateVersion,
} from "../src/cli/changelog.js";

function tempDir(prefix = "arive-installcov-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function homesFor(root: string): Required<HomePaths> {
  return {
    userProfile: root,
    appData: path.join(root, "AppData", "Roaming"),
    localAppData: path.join(root, "AppData", "Local"),
    xdgConfig: path.join(root, ".config"),
    piAgentHome: path.join(root, ".pi", "agent"),
    ompAgentHome: path.join(root, ".omp", "agent"),
    omoHome: path.join(root, ".omo"),
    hermesHome: path.join(root, ".hermes"),
    codexHome: path.join(root, ".codex"),
    copilotHome: path.join(root, ".copilot"),
    grokHome: path.join(root, ".grok"),
    clineDir: path.join(root, ".cline"),
    kimiHome: path.join(root, ".kimi-code"),
    junieHome: path.join(root, ".junie"),
    freebuffHome: path.join(root, ".freebuff"),
  };
}

function writeText(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function writeJson(file: string, value: unknown): void {
  writeText(file, JSON.stringify(value, null, 2));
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

function richHome(): string {
  const root = tempDir();
  const h = homesFor(root);
  writeJson(path.join(root, ".claude.json"), { mcpServers: {} });
  writeJson(path.join(root, ".claude", "settings.json"), {});
  writeJson(path.join(root, ".gemini", "settings.json"), {});
  writeJson(path.join(root, ".gemini", "config", "mcp_config.json"), {});
  writeJson(path.join(root, ".gemini", "antigravity", "mcp_config.json"), {});
  writeText(path.join(root, ".codex", "config.toml"), "");
  writeText(path.join(root, ".grok", "config.toml"), "");
  writeText(path.join(root, ".hermes", "config.yaml"), "model: x\n");
  writeJson(path.join(h.ompAgentHome!, "mcp.json"), {});
  writeJson(path.join(h.piAgentHome, "mcp.json"), {});
  writeJson(path.join(h.omoHome!, "agent", "mcp.json"), {});
  writeJson(path.join(root, ".config", "opencode", "opencode.jsonc"), {
    mcp: {},
  });
  writeText(path.join(root, ".config", "kilo", "kilo.jsonc"), "{}\n");
  writeJson(path.join(root, ".zcode", "cli", "config.json"), {});
  writeText(
    path.join(root, ".dsh", "profiles", "web", "cordis.patch.yml"),
    "plugins: []\n",
  );
  writeText(
    path.join(root, ".dsh", "profiles", "tui", "cordis.patch.yml"),
    "x: 1\n",
  );
  writeText(
    path.join(root, ".dsh", "profiles", "headless", "cordis.patch.yml"),
    "x: 1\n",
  );
  writeJson(path.join(root, ".config", "muse", "settings.json"), {});
  writeJson(path.join(h.copilotHome, "mcp-config.json"), {});
  const vscodeUserDir = vscodeUserDirFor(process.platform, h);
  writeJson(path.join(vscodeUserDir, "mcp.json"), {});
  writeJson(
    path.join(
      vscodeUserDir,
      "globalStorage",
      "rooveterinaryinc.roo-cline",
      "settings",
      "mcp_settings.json",
    ),
    {},
  );
  writeJson(
    path.join(h.clineDir!, "data", "settings", "cline_mcp_settings.json"),
    {},
  );
  writeJson(path.join(h.appData, "Claude", "claude_desktop_config.json"), {});
  writeJson(path.join(root, ".cursor", "mcp.json"), {});
  writeJson(path.join(root, ".codeium", "windsurf", "mcp_config.json"), {});
  writeJson(path.join(root, ".config", "amp", "settings.jsonc"), {});
  writeJson(path.join(root, ".kiro", "settings", "mcp.json"), {});
  writeText(gooseConfigFor(process.platform, h), "extensions: {}\n");
  writeJson(path.join(zedDirFor(process.platform, h), "settings.json"), {});
  writeJson(path.join(h.kimiHome!, "mcp.json"), {});
  writeJson(path.join(h.junieHome!, "mcp", "mcp.json"), {});
  writeJson(path.join(h.freebuffHome!, "mcp.json"), {});
  writeJson(path.join(root, ".mastracode", "mcp.json"), {});
  writeJson(path.join(root, ".factory", "mcp.json"), {});
  return root;
}

describe("cli install coverage: path helpers", () => {
  test("platform helpers cover win32, darwin, and linux", () => {
    const h = homesFor("/home/u");
    const required = {
      ...h,
      ompAgentHome: h.ompAgentHome!,
      omoHome: h.omoHome!,
      hermesHome: h.hermesHome!,
      codexHome: h.codexHome!,
      copilotHome: h.copilotHome!,
      grokHome: h.grokHome!,
      clineDir: h.clineDir!,
      kimiHome: h.kimiHome!,
      junieHome: h.junieHome!,
    };
    expect(defaultHermesRoot("win32", "/home/u", "/local")).toBe(
      path.join("/local", "hermes"),
    );
    expect(defaultHermesRoot("linux", "/home/u", "/local")).toBe(
      path.join("/home/u", ".hermes"),
    );
    expect(vscodeUserDirFor("win32", required)).toContain("Code");
    expect(vscodeUserDirFor("darwin", required)).toContain(
      "Application Support",
    );
    expect(vscodeUserDirFor("linux", required)).toContain(".config");
    expect(gooseConfigFor("win32", required)).toContain("Block");
    expect(gooseConfigFor("darwin", required)).toContain(".config");
    expect(gooseConfigFor("linux", required)).toContain(".config");
    expect(zedDirFor("win32", required)).toContain("Zed");
    expect(zedDirFor("darwin", required)).toContain("Application Support");
    expect(zedDirFor("linux", required)).toContain("zed");
  });

  test("defaultHomePaths honors env overrides and hermes profiles", () => {
    const root = tempDir();
    const hermesRoot = path.join(root, "hermes-root");
    writeText(path.join(hermesRoot, "active_profile"), "work\n");
    const ompAgentDir = path.join(root, "custom", ".omp", "agent");
    withEnv(
      {
        USERPROFILE: root,
        HOME: root,
        APPDATA: path.join(root, "Roaming"),
        LOCALAPPDATA: path.join(root, "Local"),
        XDG_CONFIG_HOME: "~/xdg",
        HERMES_HOME: hermesRoot,
        PI_CODING_AGENT_DIR: ompAgentDir,
        CODEX_HOME: "~/codex-home",
        COPILOT_HOME: "~/copilot-home",
        GROK_HOME: "~/grok-home",
        CLINE_DIR: "~/cline-home",
        KIMI_CODE_HOME: "~/kimi-home",
        JUNIE_HOME: "~/junie-home",
        FREEBUFF_HOME: "~/freebuff-home",
        OMP_PROFILE: "work",
      },
      () => {
        const paths = defaultHomePaths();
        expect(paths.xdgConfig).toBe(path.join(root, "xdg"));
        expect(paths.hermesHome).toBe(
          path.join(hermesRoot, "profiles", "work"),
        );
        expect(paths.piAgentHome).toBe(ompAgentDir);
        expect(paths.codexHome).toBe(path.join(root, "codex-home"));
        expect(paths.copilotHome).toBe(path.join(root, "copilot-home"));
        expect(paths.grokHome).toBe(path.join(root, "grok-home"));
        expect(paths.clineDir).toBe(path.join(root, "cline-home"));
        expect(paths.kimiHome).toBe(path.join(root, "kimi-home"));
        expect(paths.junieHome).toBe(path.join(root, "junie-home"));
        expect(paths.freebuffHome).toBe(path.join(root, "freebuff-home"));
      },
    );

    // active_profile default returns the root itself
    writeText(path.join(hermesRoot, "active_profile"), "default\n");
    withEnv(
      {
        USERPROFILE: root,
        HOME: root,
        APPDATA: path.join(root, "Roaming"),
        LOCALAPPDATA: path.join(root, "Local"),
        XDG_CONFIG_HOME: undefined,
        HERMES_HOME: hermesRoot,
        OMP_PROFILE: "default",
      },
      () => {
        const paths = defaultHomePaths();
        expect(paths.hermesHome).toBe(hermesRoot);
        expect(paths.ompAgentHome).toBe(path.join(root, ".omp", "agent"));
        expect(paths.xdgConfig).toBe(path.join(root, ".config"));
      },
    );
  });
});

describe("cli install coverage: install and uninstall across all clients", () => {
  test("installs and uninstalls every detected client, rule, hook, and command", () => {
    const root = richHome();
    const homes = homesFor(root);
    const installOut = runInstall({
      withRules: true,
      homes,
      entryScript: "C:/arive/src/index.ts",
    });
    expect(installOut).toContain("Claude Code");
    expect(installOut).toContain("Cline VSCode");
    expect(installOut).toContain("Roo Code");
    expect(installOut).toContain("Zed");
    expect(installOut).toContain("Freebuff");
    expect(installOut).toContain("Kimi Code");
    expect(installOut).toContain("Junie");
    expect(installOut).toContain("Mastra Code");
    expect(installOut).toContain("DSH");
    expect(installOut).toContain("Enforcement Hooks:");
    expect(installOut).not.toContain("✗");

    // Re-install over existing entries (existing object + backup path).
    const again = runInstall({
      withRules: true,
      homes,
      entryScript: "C:/arive/src/index.ts",
    });
    expect(again).not.toContain("✗");

    const claude = JSON.parse(
      fs.readFileSync(path.join(root, ".claude.json"), "utf8"),
    ) as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(claude.mcpServers.arive.command).toBe("bun");

    const muse = JSON.parse(
      fs.readFileSync(
        path.join(root, ".config", "muse", "settings.json"),
        "utf8",
      ),
    ) as { schema_version?: number; mcpServers: { arive: { type: string } } };
    expect(muse.schema_version).toBe(1);
    expect(muse.mcpServers.arive.type).toBe("stdio");

    const vscode = JSON.parse(
      fs.readFileSync(
        path.join(vscodeUserDirFor(process.platform, homes), "mcp.json"),
        "utf8",
      ),
    ) as { servers: { arive: { type: string } } };
    expect(vscode.servers.arive.type).toBe("stdio");

    const zed = JSON.parse(
      fs.readFileSync(
        path.join(zedDirFor(process.platform, homes), "settings.json"),
        "utf8",
      ),
    ) as { context_servers: { arive: { source: string } } };
    expect(zed.context_servers.arive.source).toBe("custom");

    const kimi = JSON.parse(
      fs.readFileSync(path.join(homes.kimiHome!, "mcp.json"), "utf8"),
    ) as { mcpServers: { arive: { transport: string } } };
    expect(kimi.mcpServers.arive.transport).toBe("stdio");

    const freebuffCfg = JSON.parse(
      fs.readFileSync(path.join(homes.freebuffHome!, "mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, unknown> };
    expect(freebuffCfg.mcpServers.arive).toBeDefined();
    const freebuffHooks = JSON.parse(
      fs.readFileSync(path.join(homes.freebuffHome!, "hooks.json"), "utf8"),
    ) as {
      hooks: {
        PreToolUse: Array<{
          matcher: string;
          hooks: Array<{ command: string }>;
        }>;
      };
    };
    expect(freebuffHooks.hooks.PreToolUse.length).toBe(1);
    expect(freebuffHooks.hooks.PreToolUse[0]!.matcher).toBe("Bash|Grep");
    expect(freebuffHooks.hooks.PreToolUse[0]!.hooks[0]!.command).toContain(
      "hook freebuff",
    );
    const cursorHooks = JSON.parse(
      fs.readFileSync(path.join(root, ".cursor", "hooks.json"), "utf8"),
    ) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } };
    expect(cursorHooks.hooks.PreToolUse[0]!.hooks[0]!.command).toContain(
      "hook cursor",
    );

    const cline = JSON.parse(
      fs.readFileSync(
        path.join(
          homes.clineDir!,
          "data",
          "settings",
          "cline_mcp_settings.json",
        ),
        "utf8",
      ),
    ) as { mcpServers: { arive: { disabled: boolean } } };
    expect(cline.mcpServers.arive.disabled).toBe(false);

    const hermes = fs.readFileSync(
      path.join(homes.hermesHome!, "config.yaml"),
      "utf8",
    );
    expect(hermes).toContain("mcp_servers:");
    expect(hermes).toContain("arive:");
    expect(
      fs.existsSync(
        path.join(homes.hermesHome!, "agent-hooks", "arive-guard.mjs"),
      ),
    ).toBe(true);
    const hermes2 = fs.readFileSync(
      path.join(homes.hermesHome!, "config.yaml"),
      "utf8",
    );
    expect(hermes2).toContain("hooks:");

    const dshWeb = path.join(
      root,
      ".dsh",
      "profiles",
      "web",
      "cordis.patch.yml",
    );
    expect(fs.readFileSync(dshWeb, "utf8")).toContain("# arive:start");
    expect(
      fs.existsSync(
        path.join(root, ".dsh", "profiles", "web", "arive-guard.mjs"),
      ),
    ).toBe(true);

    // Uninstall cleans everything back out.
    const uninstallOut = runUninstall({ homes });
    expect(uninstallOut).toContain("arive uninstall");
    expect(uninstallOut).not.toContain("✗");
    const claudeAfter = JSON.parse(
      fs.readFileSync(path.join(root, ".claude.json"), "utf8"),
    ) as { mcpServers: Record<string, unknown> };
    expect(claudeAfter.mcpServers.arive).toBeUndefined();
    expect(
      fs.existsSync(
        path.join(root, ".dsh", "profiles", "web", "arive-guard.mjs"),
      ),
    ).toBe(false);
    expect(
      fs.readFileSync(path.join(homes.hermesHome!, "config.yaml"), "utf8"),
    ).not.toContain("arive");
    expect(
      fs.existsSync(
        path.join(homes.userProfile, ".claude", "rules", "arive.md"),
      ),
    ).toBe(false);
    const freebuffAfter = JSON.parse(
      fs.readFileSync(path.join(homes.freebuffHome!, "mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, unknown> };
    expect(freebuffAfter.mcpServers.arive).toBeUndefined();
    const freebuffHooksAfter = JSON.parse(
      fs.readFileSync(path.join(homes.freebuffHome!, "hooks.json"), "utf8"),
    ) as { hooks: { PreToolUse: unknown[] } };
    expect(freebuffHooksAfter.hooks.PreToolUse.length).toBe(0);
    const cursorHooksAfter = JSON.parse(
      fs.readFileSync(path.join(root, ".cursor", "hooks.json"), "utf8"),
    ) as { hooks: { PreToolUse: unknown[] } };
    expect(cursorHooksAfter.hooks.PreToolUse.length).toBe(0);

    // Second uninstall reports absent/not found.
    const secondUninstall = runUninstall({ homes });
    expect(secondUninstall).toContain("absent");
    expect(secondUninstall).toContain("not found");
  });

  test("dry-run install and uninstall touch nothing", () => {
    const root = richHome();
    const homes = homesFor(root);
    const dryInstall = runInstall({
      dryRun: true,
      withRules: true,
      homes,
      entryScript: "C:/arive/src/index.ts",
    });
    expect(dryInstall).toContain("dry-run");
    expect(dryInstall).toContain("would update");
    expect(
      JSON.parse(fs.readFileSync(path.join(root, ".claude.json"), "utf8")),
    ).toEqual({ mcpServers: {} });

    const dryUninstall = runUninstall({ dryRun: true, homes });
    expect(dryUninstall).toContain("would remove");
    expect(dryUninstall).toContain("would clean");
  });

  test("no-hooks install skips rules hooks and commands", () => {
    const root = richHome();
    const homes = homesFor(root);
    const out = runInstall({ withRules: true, noHooks: true, homes });
    expect(out).not.toContain("Enforcement Hooks:");
    expect(out).toContain("Agent Rules:");
  });

  test("root fence is reported and validated", () => {
    const root = richHome();
    const homes = homesFor(root);
    const fence = tempDir("arive-fence-");
    const out = runInstall({ dryRun: true, homes, root: fence });
    expect(out).toContain("Root fence:");
  });
});

describe("cli install coverage: install edge cases", () => {
  test("invalid JSON configs are reported without crashing", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeText(path.join(root, ".claude.json"), "[]");
    writeText(path.join(root, ".cursor", "mcp.json"), '{"mcpServers": "nope"}');
    const out = runInstall({ homes });
    expect(out).toContain("failed");
  });

  test("non-object arive entries are replaced and weird opencode configs tolerated", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeJson(path.join(root, ".claude.json"), {
      mcpServers: { arive: "legacy" },
    });
    writeText(path.join(root, ".config", "opencode", "opencode.json"), "{bad");
    writeJson(path.join(root, ".cursor", "mcp.json"), {
      mcpServers: { arive: ["array"] },
    });
    const out = runInstall({ homes });
    expect(out).toContain("Claude Code");
    const claude = JSON.parse(
      fs.readFileSync(path.join(root, ".claude.json"), "utf8"),
    ) as { mcpServers: { arive: { command: string } } };
    expect(claude.mcpServers.arive.command).toBe("bun");
  });

  test("inline non-empty yaml mappings are rejected", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeText(
      path.join(root, ".hermes", "config.yaml"),
      "mcp_servers: { existing: yes }\n",
    );
    const out = runInstall({ homes });
    expect(out).toContain("Unsupported inline YAML mapping");
  });

  test("yaml sections with existing entries are merged and removed correctly", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeText(
      path.join(root, ".hermes", "config.yaml"),
      [
        "model: gpt-5",
        "mcp_servers:",
        "  other:",
        "    command: x",
        "  arive:",
        "    command: old",
        "hooks:",
        "  pre_tool_call:",
        "    - matcher: x",
        "      command: y",
      ].join("\n"),
    );
    const out = runInstall({ withRules: true, homes });
    expect(out).not.toContain("✗");
    const text = fs.readFileSync(
      path.join(root, ".hermes", "config.yaml"),
      "utf8",
    );
    expect(text).toContain("other:");
    expect(text).toContain("arive:");
    expect(text).toContain("arive-guard");

    const un = runUninstall({ homes });
    expect(un).not.toContain("✗");
    const after = fs.readFileSync(
      path.join(root, ".hermes", "config.yaml"),
      "utf8",
    );
    expect(after).not.toContain("arive");
    expect(after).toContain("other:");
  });

  test("existing user hook entries are preserved alongside arive hooks", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeJson(path.join(root, ".claude.json"), { mcpServers: {} });
    writeJson(path.join(root, ".claude", "settings.json"), {
      hooks: {
        PreToolUse: [
          {
            matcher: "Custom",
            hooks: [{ type: "command", command: "user-hook" }],
          },
          {
            matcher: "AriveOld",
            hooks: [{ type: "command", command: "arive old" }],
          },
        ],
      },
    });
    writeJson(path.join(root, ".gemini", "settings.json"), {
      hooks: { BeforeTool: [{ matcher: "x", hooks: [{ command: "arive" }] }] },
    });
    writeJson(path.join(root, ".zcode", "cli", "config.json"), {
      hooks: { events: { PreToolUse: [{ hooks: [{ command: "arive" }] }] } },
    });
    writeJson(path.join(root, ".gemini", "config", "hooks.json"), {
      "arive-enforce": { PreToolUse: [] },
    });
    const out = runInstall({ withRules: true, homes });
    expect(out).not.toContain("✗");

    const claudeSettings = JSON.parse(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
    ) as { hooks: { PreToolUse: unknown[] } };
    expect(claudeSettings.hooks.PreToolUse.length).toBe(2);
    const zcode = JSON.parse(
      fs.readFileSync(path.join(root, ".zcode", "cli", "config.json"), "utf8"),
    ) as { hooks: { enabled: boolean; events: { PreToolUse: unknown[] } } };
    expect(zcode.hooks.enabled).toBe(true);

    const un = runUninstall({ homes });
    expect(un).not.toContain("✗");
    const claudeAfter = JSON.parse(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
    ) as { hooks: { PreToolUse: unknown[] } };
    expect(claudeAfter.hooks.PreToolUse.length).toBe(1);
    const geminiAfter = JSON.parse(
      fs.readFileSync(path.join(root, ".gemini", "settings.json"), "utf8"),
    ) as { hooks: { BeforeTool: unknown[] } };
    expect(geminiAfter.hooks.BeforeTool.length).toBe(0);
    const zcodeAfter = JSON.parse(
      fs.readFileSync(path.join(root, ".zcode", "cli", "config.json"), "utf8"),
    ) as { hooks: { events: { PreToolUse: unknown[] } } };
    expect(zcodeAfter.hooks.events.PreToolUse.length).toBe(0);
  });

  test("managed hooks and command files respect user-owned files", () => {
    const root = tempDir();
    const homes = homesFor(root);
    const piHook = path.join(homes.piAgentHome, "extensions", "arive-guard.ts");
    writeText(piHook, "// user owned file\n");
    writeText(path.join(root, ".pi", "agent", "mcp.json"), "{}");
    writeJson(path.join(root, ".claude.json"), { mcpServers: {} });

    const out = runInstall({ withRules: true, homes });
    expect(out).toContain("skipped");
    expect(fs.readFileSync(piHook, "utf8")).toBe("// user owned file\n");
    const un = runUninstall({ homes });
    expect(fs.existsSync(piHook)).toBe(true);
  });

  test("marked rule blocks are removed and empty files deleted on uninstall", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeJson(path.join(root, ".claude.json"), { mcpServers: {} });
    const geminiMd = path.join(root, ".gemini", "GEMINI.md");
    writeText(
      geminiMd,
      "user intro\n<!-- arive:start -->\nold\n<!-- arive:end -->\n",
    );
    runInstall({ withRules: true, homes });
    const afterInstall = fs.readFileSync(geminiMd, "utf8");
    expect(afterInstall).toContain("user intro");
    expect(afterInstall).toContain("<!-- arive:start -->");

    runUninstall({ homes });
    const afterUninstall = fs.readFileSync(geminiMd, "utf8");
    expect(afterUninstall).toContain("user intro");
    expect(afterUninstall).not.toContain("arive:start");

    // A file containing only the marked block is deleted entirely.
    const codexAgents = path.join(homes.codexHome!, "AGENTS.md");
    writeText(codexAgents, "<!-- arive:start -->\nx\n<!-- arive:end -->\n");
    writeText(path.join(homes.codexHome!, "config.toml"), "");
    runUninstall({ homes });
    expect(fs.existsSync(codexAgents)).toBe(false);
  });
});

describe("cli install coverage: doctor, update, and hook decisions", () => {
  test("runDoctor reports platform, timings, config, LSP, client, and hook status", async () => {
    const out = await runDoctor();
    expect(out).toContain("arive doctor");
    expect(out).toContain("Platform:");
    expect(out).toContain("Config:");
    expect(out).toContain("arive lsp doctor");
    expect(out).toContain("Client targets:");
    expect(out).toContain("Hook targets:");

    const dir = tempDir();
    writeText(path.join(dir, "arive.config.json"), "{}");
    const withConfig = await runDoctor({ cwd: dir });
    expect(withConfig).toContain("(found)");
  });

  test("runUpdate returns branch-specific message when already up to date", async () => {
    const same = async () => ({
      ok: true,
      json: async () => ({ version: VERSION }),
    });
    const older = async () => ({
      ok: true,
      json: async () => ({ version: "1.0.0" }),
    });
    const noFetch = async () => {
      throw new Error("offline");
    };
    const notOk = async () => ({
      ok: false,
      json: async () => ({}),
    });
    const failRunner = async () => {
      throw new Error("runner should not be called when already latest");
    };

    expect(
      await runUpdate({ fetcher: same, runner: failRunner }),
    ).toBe("No update available, maybe switch branches?");
    expect(
      await runUpdate({ channel: "master", fetcher: same, runner: failRunner }),
    ).toBe("No update available, maybe switch branches?");
    expect(
      await runUpdate({ branch: "main", fetcher: older, runner: failRunner }),
    ).toBe("No update available, maybe switch branches?");
    expect(
      await runUpdate({ channel: "beta", fetcher: same, runner: failRunner }),
    ).toBe("No update is available.");

    expect(await resolveRemoteVersion(undefined, notOk)).toBeUndefined();
    expect(await resolveRemoteVersion("beta", noFetch)).toBeUndefined();
    expect(
      await resolveRemoteVersion("beta", async () => ({
        ok: true,
        json: async () => ({}),
      })),
    ).toBeUndefined();
  });

  test("runUpdate and resolveRemoteCommit handle success and failures", async () => {
    const newer = async () => ({ ok: true, json: async () => ({ version: "9.9.9" }) });
    const dry = await runUpdate({ dryRun: true, fetcher: newer });
    expect(dry).toContain("dry-run");

    const ok = await runUpdate({
      fetcher: newer,
      runner: async (cmd) => {
        if (cmd[0] === "git") {
          return {
            exitCode: 0,
            stdout: "abc1234\trefs/heads/main\n",
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: "installed", stderr: "" };
      },
    });
    expect(ok).toContain("installed");

    const badSha = await resolveRemoteCommit("main", async () => ({
      exitCode: 0,
      stdout: "not-a-sha\n",
      stderr: "",
    }));
    expect(badSha).toBeUndefined();

    const gitFail = await resolveRemoteCommit(undefined, async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "fail",
    }));
    expect(gitFail).toBeUndefined();

    await expect(
      runUpdate({
        fetcher: newer,
        runner: async () => ({ exitCode: 1, stdout: "", stderr: "boom" }),
      }),
    ).rejects.toThrow(/arive update failed: boom/);
  });

  test("evaluatePreToolUseHook handles malformed input and host shapes", () => {
    expect(evaluatePreToolUseHook("claude-code", "")).toBe("{}");
    expect(evaluatePreToolUseHook("claude-code", "{bad json")).toBe("{}");

    const antigravityDeny = evaluatePreToolUseHook(
      "antigravity",
      JSON.stringify({
        toolCall: { name: "run_command", args: { CommandLine: "ls" } },
      }),
    );
    expect(antigravityDeny).toContain("deny");

    const daemonAllow = evaluatePreToolUseHook(
      "antigravity",
      JSON.stringify({
        toolCall: {
          name: "run_command",
          args: { CommandLine: "ls", IsDaemon: true },
        },
      }),
    );
    expect(daemonAllow).toBe('{"decision":"ask"}');

    const grepDeny = evaluatePreToolUseHook(
      "claude-code",
      JSON.stringify({
        tool_name: "Grep",
        tool_input: { pattern: "needle" },
      }),
    );
    expect(grepDeny).toContain("deny");

    const grepAllow = evaluatePreToolUseHook(
      "claude-code",
      JSON.stringify({
        tool_name: "Grep",
        tool_input: { pattern: "needle # allow-grep" },
      }),
    );
    expect(grepAllow).toBe("{}");

    const backgroundAllow = evaluatePreToolUseHook(
      "claude-code",
      JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: "ls", run_in_background: true },
      }),
    );
    expect(backgroundAllow).toBe("{}");

    const altShape = evaluatePreToolUseHook(
      "gemini-cli",
      JSON.stringify({
        toolName: "run_shell_command",
        toolInput: { cmd: "rm -rf /" },
      }),
    );
    expect(altShape).toContain("deny");
  });

  test("detectTargets prefers a nested .claude/.claude.json when root config is absent", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeJson(path.join(root, ".claude", ".claude.json"), { mcpServers: {} });
    const target = detectTargets(homes).find((t) => t.id === "claude-code");
    expect(target?.configPath).toBe(path.join(root, ".claude", ".claude.json"));
    expect(target?.detected).toBe(true);
  });

  test("detectTargets tolerates missing optional homes", () => {
    const root = tempDir();
    const homes: HomePaths = {
      userProfile: root,
      appData: path.join(root, "AppData", "Roaming"),
      localAppData: path.join(root, "AppData", "Local"),
      xdgConfig: path.join(root, ".config"),
      piAgentHome: path.join(root, ".pi", "agent"),
    };
    const targets = detectTargets(homes);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.some((t) => t.id === "hermes")).toBe(true);
  });
});

import { atomicWriteText } from "../src/cli/files.js";
import { upsertHermesHook } from "../src/cli/upserts.js";
import { upsertYamlMapEntry } from "../src/cli/yaml.js";

describe("cli install coverage extras", () => {
  test("atomicWriteText cleans up and rethrows on failure", () => {
    const dir = tempDir();
    const file = path.join(dir, "out.txt");
    const ops = {
      mkdirSync: fs.mkdirSync,
      writeFileSync: fs.writeFileSync,
      renameSync: (() => {
        throw new Error("rename boom");
      }) as unknown as typeof fs.renameSync,
      rmSync: (() => {
        throw new Error("rm boom");
      }) as unknown as typeof fs.rmSync,
    };
    expect(() => atomicWriteText(file, "x", ops)).toThrow(/rename boom/);
  });

  test("defaultHomePaths handles omp profiles and odd hermes active_profile", () => {
    const root = tempDir();
    const hermesRoot = path.join(root, "hermes");
    writeText(path.join(hermesRoot, "active_profile"), "!!!bad name\n");
    withEnv(
      {
        USERPROFILE: root,
        HOME: root,
        HERMES_HOME: hermesRoot,
        OMP_PROFILE: "work",
        PI_CODING_AGENT_DIR: undefined,
      },
      () => {
        const paths = defaultHomePaths();
        expect(paths.hermesHome).toBe(hermesRoot);
        expect(paths.ompAgentHome).toBe(
          path.join(root, ".omp", "profiles", "work", "agent"),
        );
      },
    );

    // active_profile as a directory makes readFileSync throw (EISDIR).
    fs.rmSync(path.join(hermesRoot, "active_profile"), { force: true });
    fs.mkdirSync(path.join(hermesRoot, "active_profile"));
    withEnv(
      {
        USERPROFILE: root,
        HOME: root,
        HERMES_HOME: hermesRoot,
        PI_CODING_AGENT_DIR: undefined,
      },
      () => {
        expect(defaultHomePaths().hermesHome).toBe(hermesRoot);
      },
    );
  });

  test("hermes hook installs when hooks section lacks pre_tool_call", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeText(
      path.join(root, ".hermes", "config.yaml"),
      "hooks:\n  other: x\n",
    );
    const out = runInstall({ withRules: true, homes });
    expect(out).not.toContain("✗");
    const text = fs.readFileSync(
      path.join(root, ".hermes", "config.yaml"),
      "utf8",
    );
    expect(text).toContain("pre_tool_call");
    expect(text).toContain("arive-guard");
  });

  test("hermes hook re-adds a hooks section when the header was arive-owned", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeText(
      path.join(root, ".hermes", "config.yaml"),
      "hooks: # arive-guard\n",
    );
    const out = runInstall({ withRules: true, homes });
    expect(out).not.toContain("✗");
    const text = fs.readFileSync(
      path.join(root, ".hermes", "config.yaml"),
      "utf8",
    );
    expect(text).toContain("hooks:");
    expect(text).toContain("pre_tool_call");
  });

  test("rule, hook, and command write failures are reported", () => {
    const root = tempDir();
    const homes = homesFor(root);
    writeJson(path.join(root, ".claude.json"), { mcpServers: {} });
    // Rule path is a directory -> atomic write fails.
    fs.mkdirSync(path.join(root, ".claude", "rules", "arive.md"), {
      recursive: true,
    });
    // Managed hook path is a directory -> readFileSync fails.
    fs.mkdirSync(path.join(homes.piAgentHome, "extensions", "arive-guard.ts"), {
      recursive: true,
    });
    writeJson(path.join(homes.piAgentHome, "mcp.json"), {});
    const out = runInstall({ withRules: true, homes });
    expect(out).toContain("failed");
    expect(out).toContain("failed hook");
  });

  test("uninstall reports config, rule dry-run, and command failures", () => {
    const root = tempDir();
    const homes = homesFor(root);
    // Invalid JSON config -> removeJsonServer throws during uninstall.
    writeText(path.join(root, ".cursor", "mcp.json"), "[]");
    // Rule file present for dry-run "would clean".
    writeText(path.join(root, ".claude", "rules", "arive.md"), "# rules\n");
    writeJson(path.join(root, ".claude.json"), { mcpServers: {} });
    const dry = runUninstall({ dryRun: true, homes });
    expect(dry).toContain("would clean");

    const out = runUninstall({ homes });
    expect(out).toContain("failed");
  });

  test("runUpdate reports stdout-only and empty failure details", async () => {
    const newer = async () => ({ ok: true, json: async () => ({ version: "9.9.9" }) });
    await expect(
      runUpdate({
        fetcher: newer,
        runner: async (cmd) =>
          cmd[0] === "git"
            ? { exitCode: 0, stdout: "abc1234 HEAD\n", stderr: "" }
            : { exitCode: 1, stdout: "stdout detail", stderr: "" },
      }),
    ).rejects.toThrow(/stdout detail/);

    await expect(
      runUpdate({
        fetcher: newer,
        runner: async (cmd) =>
          cmd[0] === "git"
            ? { exitCode: 0, stdout: "abc1234 HEAD\n", stderr: "" }
            : { exitCode: 3, stdout: "", stderr: "" },
      }),
    ).rejects.toThrow(/exit code 3/);
  });

  test("compareChangelog extracts the latest changelog section and handles missing files", () => {
    const diff = compareChangelog(
      "/fake/root",
      (root) =>
        root === "/fake/root"
          ? "# Changelog\n\n## 1.0.0 - 2024-01-01\n\n### Added\n\n- A new feature\n"
          : undefined,
      (root) => (root === "/fake/root" ? '{"version":"1.0.0"}' : undefined),
    );
    expect(diff.hasChanges).toBe(true);
    expect(diff.toVersion).toBe("1.0.0");
    expect(diff.text).toContain("# Changelog for version 1.0.0");
    expect(diff.text).toContain("- A new feature");

    const noneDiff = compareChangelog(
      "/fake/root",
      () => undefined,
      () => undefined,
    );
    expect(noneDiff.hasChanges).toBe(false);
    expect(noneDiff.text).toBe("");

    const lines = formatChangelogDiff(diff);
    expect(lines[0]).toBe("─── Changelog ───");
    expect(lines[1]).toBe("Version 1.0.0");
    expect(lines[2]).toContain("# Changelog for version 1.0.0");

    const withFrom = formatChangelogDiff({ ...diff, fromVersion: "0.9.0" });
    expect(withFrom[1]).toBe("Version 0.9.0 → 1.0.0");

    writeStoredUpdateVersion("1.0.0", process.cwd());
    expect(readStoredUpdateVersion(process.cwd())).toBe("1.0.0");

    const brokenDir = tempDir("arive-changelog-broken-");
    fs.writeFileSync(
      path.join(brokenDir, "package.json"),
      JSON.stringify({ name: "arive-mcp", version: "1.0.0" }),
    );
    expect(compareChangelog(brokenDir).hasChanges).toBe(false);

    writeStoredUpdateVersion(undefined, process.cwd());
    expect(readStoredUpdateVersion(process.cwd())).toBeUndefined();
  });

  test("compareChangelog tolerates malformed package json in the try block", () => {
    const diff = compareChangelog(
      "/fake/root",
      () => "# Changelog\n\n## 1.0.0\n\n### Added\n\n- A feature\n",
      () => "{ not valid json",
    );
    expect(diff.hasChanges).toBe(false);
    expect(diff.text).toBe("");
  });

  test("compareChangelog reports the stored version as fromVersion", () => {
    const dir = tempDir();
    writeText(
      path.join(dir, "CHANGELOG.md"),
      "# Changelog\n\n## 1.0.0 - 2024-01-01\n\n- New\n",
    );
    writeJson(path.join(dir, "package.json"), {
      name: "arive-mcp",
      version: "1.0.0",
    });
    expect(compareChangelog(dir).fromVersion).toBeUndefined();
    writeText(path.join(dir, ".arive", "update-version"), "0.9.0\n");
    const diff = compareChangelog(dir);
    expect(diff.fromVersion).toBe("0.9.0");
    expect(formatChangelogDiff(diff)[1]).toBe("Version 0.9.0 → 1.0.0");
    writeText(path.join(dir, ".arive", "update-version"), "1.0.0\n");
    expect(compareChangelog(dir).fromVersion).toBeUndefined();
  });

  test("writeStoredUpdateVersion tolerates a write failure", () => {
    const dir = tempDir("arive-writefail-");
    const filePath = path.join(dir, "not-a-directory");
    fs.writeFileSync(filePath, "x");
    writeStoredUpdateVersion("1.0.0", filePath);
    expect(readStoredUpdateVersion(filePath)).toBeUndefined();
  });

  test("evaluatePreToolUseHook tolerates antigravity payloads without toolCall", () => {
    expect(evaluatePreToolUseHook("antigravity", "{}")).toBe(
      '{"decision":"ask"}',
    );
    expect(evaluatePreToolUseHook("antigravity", "null")).toBe(
      '{"decision":"ask"}',
    );
  });

  test("parseHookOutput tolerates non-JSON and non-object hook results", () => {
    expect(parseHookOutput('{"decision":"deny","reason":"no"}')).toEqual({
      decision: "deny",
      reason: "no",
    });
    expect(
      parseHookOutput(
        '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"no"}}',
      ),
    ).toEqual({
      hookSpecificOutput: {
        permissionDecision: "deny",
        permissionDecisionReason: "no",
      },
    });
    expect(parseHookOutput("not json")).toBeUndefined();
    expect(parseHookOutput("null")).toBeUndefined();
    expect(parseHookOutput('"text"')).toBeUndefined();
  });
});

describe("cli install coverage extras 3", () => {
  test("yaml upsert handles sibling entries after arive and trailing comments", () => {
    const dir = tempDir();
    const file = path.join(dir, "config.yaml");
    writeText(
      file,
      "extensions:\n  arive:\n    command: old\n  other:\n    command: keep\n",
    );
    expect(
      upsertYamlMapEntry(file, "extensions", "arive", ["command: new"]),
    ).toBe(true);
    const replaced = fs.readFileSync(file, "utf8");
    expect(replaced).toContain("command: new");
    expect(replaced).toContain("command: keep");

    const file2 = path.join(dir, "config2.yaml");
    writeText(
      file2,
      "extensions:\n  other:\n    command: keep\n  # trailing note\n",
    );
    expect(
      upsertYamlMapEntry(file2, "extensions", "arive", ["command: new"]),
    ).toBe(true);
    const appended = fs.readFileSync(file2, "utf8");
    expect(appended).toContain("arive:");
    expect(appended.indexOf("arive:")).toBeLessThan(
      appended.indexOf("# trailing note"),
    );
  });

  test("hermes hook installs when config.yaml does not exist", () => {
    const root = tempDir();
    const homes = homesFor(root);
    fs.mkdirSync(path.join(root, ".hermes"), { recursive: true });
    const out = runInstall({ withRules: true, homes });
    expect(out).not.toContain("✗");
    const text = fs.readFileSync(
      path.join(root, ".hermes", "config.yaml"),
      "utf8",
    );
    expect(text).toContain("hooks:");
    expect(text).toContain("pre_tool_call");
  });

  test("evaluatePreToolUseHook tolerates missing tool_input", () => {
    expect(evaluatePreToolUseHook("claude-code", '{"tool_name":"Bash"}')).toBe(
      "{}",
    );
  });
});

describe("cli install coverage extras 4", () => {
  test("upsertHermesHook creates config.yaml from scratch", () => {
    const dir = tempDir();
    const cfg = path.join(dir, "hermes", "config.yaml");
    const script = path.join(dir, "hermes", "agent-hooks", "arive-guard.mjs");
    upsertHermesHook(cfg, script, "arive", "index.ts");
    const text = fs.readFileSync(cfg, "utf8");
    expect(text).toContain("hooks:");
    expect(text).toContain("pre_tool_call");
  });
});

describe("cli install coverage extras 5", () => {
  test("atomicWriteText retries over an existing file when rename is refused", () => {
    const dir = tempDir();
    const file = path.join(dir, "existing.txt");
    fs.writeFileSync(file, "old");
    let attempts = 0;
    const ops = {
      mkdirSync: fs.mkdirSync,
      writeFileSync: fs.writeFileSync,
      renameSync: ((from: fs.PathLike, to: fs.PathLike) => {
        attempts += 1;
        if (attempts === 1) throw new Error("EPERM");
        return fs.renameSync(from, to);
      }) as typeof fs.renameSync,
      rmSync: fs.rmSync,
    };
    atomicWriteText(file, "new", ops);
    expect(attempts).toBe(2);
    expect(fs.readFileSync(file, "utf8")).toBe("new");
  });
});
