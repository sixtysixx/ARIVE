import * as fs from "node:fs";
import * as path from "node:path";
import type { HookHost } from "../core/hook-host.js";
import { getObjPath, MANAGED_MARKER, parseJsonOrEmptySafe } from "./files.js";
import {
  gooseConfigFor,
  resolvedHomes,
  vscodeUserDirFor,
  zedDirFor,
  type HomePaths,
} from "./paths.js";

export type JsonServerShape =
  | "standard"
  | "typedStdio"
  | "localArgv"
  | "copilot"
  | "vscodeStdio"
  | "zedCustom"
  | "cline"
  | "kimi";

export interface AgentTarget {
  id: string;
  name: string;
  configPath: string;
  detected: boolean;
  kind:
    | {
        type: "json";
        jsonPath: string[];
        shape: JsonServerShape;
        schemaVersion?: number;
      }
    | { type: "toml" }
    | { type: "dshYaml" }
    | { type: "yamlMap"; section: string }
    | { type: "gooseYaml" };
}

type RuleTarget =
  | { type: "owned"; path: string; content: string; detected: boolean }
  | { type: "marked"; path: string; content: string; detected: boolean };

type HookTarget =
  | { type: "json"; path: string; kind: HookHost; detected: boolean }
  | { type: "dshGuard"; cordisPath: string; detected: boolean }
  | {
      type: "hermesHook";
      configPath: string;
      scriptPath: string;
      detected: boolean;
    }
  | {
      type: "managed";
      path: string;
      marker: string;
      content: string;
      detected: boolean;
    };

export const ARIVE_RULE_CONTENT = `# ARIVE Semantic & Fast Shell Rules
- ALWAYS call \`arive_capabilities\` once at session start for the live job-to-tool map.
- Prefer ARIVE semantic LSP tools (\`get_symbols_overview\`, \`find_symbol\`, \`find_referencing_symbols\`, \`get_diagnostics\`, \`replace_symbol_body\`, \`insert_before_symbol\`, \`insert_after_symbol\`, \`rename_symbol\`) over \`grep\`/\`Bash\` whenever you are inspecting or refactoring code symbols.
- Use \`rag_index\` + \`rag_query\` for conceptual search and \`mem_recall\` / \`mem_remember\` for durable project decisions.
- Route shell commands, parallel checks, and web docs through \`sh_run\`, \`sh_run_batch\`, and \`sh_session\` instead of spawning PowerShell/Bash shells. Include \`# allow-shell\` only when an interactive TTY or host-only shell env is strictly required.
- If \`AGENTS.md\` still contains the ARIVE bootstrap template, inspect the codebase + \`.arive/\` context and replace \`AGENTS.md\` with a repository guide.
`;

const AGY_RULE_CONTENT = `---
trigger: always_on
description: "Prefer ARIVE semantic LSP, RAG, memory, and sh_* tools over raw grep/PowerShell/Bash."
---

${ARIVE_RULE_CONTENT}`;

export const DSH_GUARD_JS =
  "// Managed by arive (thin shim: hook enforcement lives in src/core/client-policy.ts and src/core/hook-host.ts). Remove with `arive uninstall`. Thin shim: DSH guard enforcement lives in src/core/client-policy.ts and src/core/hook-host.ts; this file is a placeholder kept for uninstall compatibility.";

const PI_GUARD_TS =
  "// Managed by arive (thin shim: hook enforcement lives in src/core/client-policy.ts and src/core/hook-host.ts). Remove with `arive uninstall`. Thin shim: DSH guard enforcement lives in src/core/client-policy.ts and src/core/hook-host.ts; this file is a placeholder kept for uninstall compatibility.\nexport default function ariveGuardPlaceholder(): void {}\n";

const OMP_RULE_CONTENT = `---
name: arive
description: "Prefer ARIVE semantic LSP, RAG, memory, and sh_* tools over raw grep/PowerShell/Bash."
alwaysApply: true
---

${ARIVE_RULE_CONTENT}`;

export function resolveAriveCommand(entryScript?: string): {
  command: string;
  args: string[];
} {
  const script = entryScript ?? path.resolve(import.meta.dir, "..", "index.ts");
  return { command: "bun", args: ["run", script] };
}

export function detectTargets(rawHomes: HomePaths): AgentTarget[] {
  const homes = resolvedHomes(rawHomes);
  const targets: AgentTarget[] = [];

  // 1. Antigravity & Gemini CLI
  const geminiDir = path.join(homes.userProfile, ".gemini");
  const agyCfgDir = path.join(geminiDir, "config");
  const agyCfgFile = path.join(agyCfgDir, "mcp_config.json");
  const agyIdeDir = path.join(geminiDir, "antigravity");
  const agyIdeFile = path.join(agyIdeDir, "mcp_config.json");

  if (
    fs.existsSync(agyCfgFile) ||
    (fs.existsSync(agyCfgDir) && !fs.existsSync(agyIdeDir))
  ) {
    targets.push({
      id: "antigravity",
      name: "Antigravity",
      configPath: agyCfgFile,
      detected: true,
      kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
    });
    if (fs.existsSync(agyIdeFile)) {
      targets.push({
        id: "antigravity",
        name: "Antigravity IDE",
        configPath: agyIdeFile,
        detected: true,
        kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
      });
    }
  } else {
    targets.push({
      id: "antigravity",
      name: "Antigravity",
      configPath: agyIdeFile,
      detected: fs.existsSync(agyIdeFile) || fs.existsSync(agyIdeDir),
      kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
    });
  }

  const geminiCliCfg = path.join(geminiDir, "settings.json");
  targets.push({
    id: "gemini-cli",
    name: "Gemini CLI",
    configPath: geminiCliCfg,
    detected:
      fs.existsSync(geminiCliCfg) ||
      fs.existsSync(path.join(geminiDir, "oauth_creds.json")),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  // 2. Claude Code & Desktop
  const claudeCode = path.join(homes.userProfile, ".claude.json");
  const claudeCodeNested = path.join(
    homes.userProfile,
    ".claude",
    ".claude.json",
  );
  const claudeCodeTarget =
    fs.existsSync(claudeCode) || !fs.existsSync(claudeCodeNested)
      ? claudeCode
      : claudeCodeNested;
  targets.push({
    id: "claude-code",
    name: "Claude Code",
    configPath: claudeCodeTarget,
    detected: fs.existsSync(claudeCodeTarget),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  const claudeDesktopDir = path.join(homes.appData, "Claude");
  const claudeDesktop = path.join(
    claudeDesktopDir,
    "claude_desktop_config.json",
  );
  targets.push({
    id: "claude-desktop",
    name: "Claude Desktop",
    configPath: claudeDesktop,
    detected: fs.existsSync(claudeDesktop) || fs.existsSync(claudeDesktopDir),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  // 3. Cursor & Windsurf
  const cursorDir = path.join(homes.userProfile, ".cursor");
  const cursorCfg = path.join(cursorDir, "mcp.json");
  targets.push({
    id: "cursor",
    name: "Cursor",
    configPath: cursorCfg,
    detected: fs.existsSync(cursorCfg) || fs.existsSync(cursorDir),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  const windsurfDir = path.join(homes.userProfile, ".codeium", "windsurf");
  const windsurfCfg = path.join(windsurfDir, "mcp_config.json");
  targets.push({
    id: "windsurf",
    name: "Windsurf",
    configPath: windsurfCfg,
    detected: fs.existsSync(windsurfCfg) || fs.existsSync(windsurfDir),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  // 4. Codex CLI & Grok
  const codexCfg = path.join(homes.codexHome, "config.toml");
  targets.push({
    id: "codex",
    name: "Codex CLI",
    configPath: codexCfg,
    detected: fs.existsSync(codexCfg) || fs.existsSync(homes.codexHome),
    kind: { type: "toml" },
  });

  const grokCfg = path.join(homes.grokHome, "config.toml");
  targets.push({
    id: "grok",
    name: "Grok CLI",
    configPath: grokCfg,
    detected: fs.existsSync(grokCfg) || fs.existsSync(homes.grokHome),
    kind: { type: "toml" },
  });

  // 5. Hermes Agent (Nous Research)
  const hermesCfg = path.join(homes.hermesHome, "config.yaml");
  targets.push({
    id: "hermes",
    name: "Hermes Agent",
    configPath: hermesCfg,
    detected: fs.existsSync(hermesCfg) || fs.existsSync(homes.hermesHome),
    kind: { type: "yamlMap", section: "mcp_servers" },
  });

  // Freebuff
  const freebuffCfg = path.join(homes.freebuffHome, "mcp.json");
  targets.push({
    id: "freebuff",
    name: "Freebuff",
    configPath: freebuffCfg,
    detected: fs.existsSync(freebuffCfg) || fs.existsSync(homes.freebuffHome),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  // 6. Oh-My-Pi (OMP) & Pi
  const ompRoot = path.dirname(homes.ompAgentHome);
  const ompCfg = path.join(homes.ompAgentHome, "mcp.json");
  targets.push({
    id: "omp",
    name: "Oh-My-Pi (OMP)",
    configPath: ompCfg,
    detected:
      fs.existsSync(ompCfg) ||
      fs.existsSync(homes.ompAgentHome) ||
      fs.existsSync(ompRoot),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  const piCfg = path.join(homes.piAgentHome, "mcp.json");
  targets.push({
    id: "pi",
    name: "Pi",
    configPath: piCfg,
    detected: fs.existsSync(piCfg) || fs.existsSync(homes.piAgentHome),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  // 7. Oh-My-OpenCode / OpenAgent (OMO) & OpenCode & Kilo Code
  const omoAgentDir = path.join(homes.omoHome, "agent");
  const omoMcpCfg = path.join(omoAgentDir, "mcp.json");
  targets.push({
    id: "omo",
    name: "Oh-My-OpenCode",
    configPath: omoMcpCfg,
    detected:
      fs.existsSync(omoMcpCfg) ||
      fs.existsSync(omoAgentDir) ||
      fs.existsSync(homes.omoHome),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "typedStdio" },
  });

  const opencodeDir = path.join(homes.xdgConfig, "opencode");
  const opencodeJsonc = path.join(opencodeDir, "opencode.jsonc");
  const opencodeJson = path.join(opencodeDir, "opencode.json");
  const opencodeCfg = fs.existsSync(opencodeJsonc)
    ? opencodeJsonc
    : opencodeJson;
  const opencodeRoot = fs.existsSync(opencodeCfg)
    ? parseJsonOrEmptySafe(opencodeCfg)
    : {};
  const opencodeMcpObj = getObjPath(opencodeRoot, ["mcp"]);
  const useOpenCodeNative =
    !opencodeMcpObj ||
    "servers" in opencodeMcpObj ||
    Object.keys(opencodeMcpObj).length === 0;
  targets.push({
    id: "opencode",
    name: "OpenCode",
    configPath: opencodeCfg,
    detected: fs.existsSync(opencodeCfg) || fs.existsSync(opencodeDir),
    kind: {
      type: "json",
      jsonPath: useOpenCodeNative ? ["mcp", "servers"] : ["mcp"],
      shape: "localArgv",
    },
  });

  const kiloDir = path.join(homes.xdgConfig, "kilo");
  const kiloJsonc = path.join(kiloDir, "kilo.jsonc");
  const kiloJson = path.join(kiloDir, "kilo.json");
  const kiloCfg = fs.existsSync(kiloJsonc) ? kiloJsonc : kiloJson;
  targets.push({
    id: "kilo-code",
    name: "Kilo Code",
    configPath: kiloCfg,
    detected: fs.existsSync(kiloCfg) || fs.existsSync(kiloDir),
    kind: { type: "json", jsonPath: ["mcp"], shape: "localArgv" },
  });

  // 8. ZCode & DSH & Muse
  const zcodeDir = path.join(homes.userProfile, ".zcode");
  const zcodeCfg = path.join(zcodeDir, "cli", "config.json");
  targets.push({
    id: "zcode",
    name: "ZCode",
    configPath: zcodeCfg,
    detected: fs.existsSync(zcodeCfg) || fs.existsSync(zcodeDir),
    kind: { type: "json", jsonPath: ["mcp", "servers"], shape: "typedStdio" },
  });

  const dshDir = path.join(homes.userProfile, ".dsh");
  const dshProfiles = path.join(dshDir, "profiles");
  const dshSpecs: Array<[string, string]> = [
    ["DSH", "web"],
    ["DSH TUI", "tui"],
    ["DSH Headless", "headless"],
  ];
  const anyDshCfg = dshSpecs.some(([, prof]) =>
    fs.existsSync(path.join(dshProfiles, prof, "cordis.patch.yml")),
  );
  for (const [label, prof] of dshSpecs) {
    const cfg = path.join(dshProfiles, prof, "cordis.patch.yml");
    const detected =
      fs.existsSync(cfg) ||
      (prof === "web" && fs.existsSync(dshDir) && !anyDshCfg);
    if (fs.existsSync(cfg) || prof === "web") {
      targets.push({
        id: "dsh",
        name: label,
        configPath: cfg,
        detected,
        kind: { type: "dshYaml" },
      });
    }
  }

  const museDir = path.join(homes.xdgConfig, "muse");
  const museCfg = path.join(museDir, "settings.json");
  targets.push({
    id: "muse",
    name: "Muse",
    configPath: museCfg,
    detected: fs.existsSync(museCfg) || fs.existsSync(museDir),
    kind: {
      type: "json",
      jsonPath: ["mcpServers"],
      shape: "typedStdio",
      schemaVersion: 1,
    },
  });

  // 9. GitHub Copilot CLI & VS Code
  const copilotCfg = path.join(homes.copilotHome, "mcp-config.json");
  targets.push({
    id: "github-copilot-cli",
    name: "Copilot CLI",
    configPath: copilotCfg,
    detected: fs.existsSync(copilotCfg) || fs.existsSync(homes.copilotHome),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "copilot" },
  });

  const vscodeUserDir = vscodeUserDirFor(process.platform, homes);
  const vscodeMcp = path.join(vscodeUserDir, "mcp.json");
  targets.push({
    id: "vscode",
    name: "VS Code",
    configPath: vscodeMcp,
    detected: fs.existsSync(vscodeMcp),
    kind: { type: "json", jsonPath: ["servers"], shape: "vscodeStdio" },
  });

  // 10. Cline CLI / VS Code Extension & Roo Code
  const clineCliCfg = path.join(
    homes.clineDir,
    "data",
    "settings",
    "cline_mcp_settings.json",
  );
  targets.push({
    id: "cline-cli",
    name: "Cline CLI",
    configPath: clineCliCfg,
    detected: fs.existsSync(clineCliCfg) || fs.existsSync(homes.clineDir),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "cline" },
  });

  const clineExtCfg = path.join(
    vscodeUserDir,
    "globalStorage",
    "saoudrizwan.claude-dev",
    "settings",
    "cline_mcp_settings.json",
  );
  targets.push({
    id: "cline",
    name: "Cline VSCode",
    configPath: clineExtCfg,
    detected:
      fs.existsSync(clineExtCfg) || fs.existsSync(path.dirname(clineExtCfg)),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "cline" },
  });

  const rooSettingsDir = path.join(
    vscodeUserDir,
    "globalStorage",
    "rooveterinaryinc.roo-cline",
    "settings",
  );
  const rooCfg = fs.existsSync(path.join(rooSettingsDir, "mcp_settings.json"))
    ? path.join(rooSettingsDir, "mcp_settings.json")
    : path.join(rooSettingsDir, "cline_mcp_settings.json");
  targets.push({
    id: "roo-code",
    name: "Roo Code",
    configPath: rooCfg,
    detected: fs.existsSync(rooCfg) || fs.existsSync(rooSettingsDir),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "cline" },
  });

  // 11. Factory Droid, Amp, Kiro, Goose, Zed, Kimi Code, Junie, Mastra Code
  const factoryDir = path.join(homes.userProfile, ".factory");
  const factoryCfg = path.join(factoryDir, "mcp.json");
  targets.push({
    id: "factory-droid",
    name: "Factory Droid",
    configPath: factoryCfg,
    detected:
      fs.existsSync(factoryCfg) ||
      fs.existsSync(path.join(factoryDir, "settings.json")),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "typedStdio" },
  });

  const ampDir = path.join(homes.xdgConfig, "amp");
  const ampJsonc = path.join(ampDir, "settings.jsonc");
  const ampJson = path.join(ampDir, "settings.json");
  const ampCfg = fs.existsSync(ampJsonc) ? ampJsonc : ampJson;
  targets.push({
    id: "amp",
    name: "Amp",
    configPath: ampCfg,
    detected: fs.existsSync(ampCfg) || fs.existsSync(ampDir),
    kind: { type: "json", jsonPath: ["amp.mcpServers"], shape: "standard" },
  });

  const kiroDir = path.join(homes.userProfile, ".kiro");
  const kiroCfg = path.join(kiroDir, "settings", "mcp.json");
  targets.push({
    id: "kiro-cli",
    name: "Kiro",
    configPath: kiroCfg,
    detected: fs.existsSync(kiroCfg) || fs.existsSync(kiroDir),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  const gooseCfg = gooseConfigFor(process.platform, homes);
  targets.push({
    id: "goose",
    name: "Goose",
    configPath: gooseCfg,
    detected: fs.existsSync(gooseCfg) || fs.existsSync(path.dirname(gooseCfg)),
    kind: { type: "gooseYaml" },
  });

  const zedDir = zedDirFor(process.platform, homes);
  const zedCfg = path.join(zedDir, "settings.json");
  targets.push({
    id: "zed",
    name: "Zed",
    configPath: zedCfg,
    detected: fs.existsSync(zedCfg) || fs.existsSync(zedDir),
    kind: { type: "json", jsonPath: ["context_servers"], shape: "zedCustom" },
  });

  const kimiCfg = path.join(homes.kimiHome, "mcp.json");
  targets.push({
    id: "kimi-code",
    name: "Kimi Code",
    configPath: kimiCfg,
    detected: fs.existsSync(kimiCfg) || fs.existsSync(homes.kimiHome),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "kimi" },
  });

  const junieCfg = path.join(homes.junieHome, "mcp", "mcp.json");
  targets.push({
    id: "junie",
    name: "Junie",
    configPath: junieCfg,
    detected: fs.existsSync(junieCfg) || fs.existsSync(homes.junieHome),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  const mastraDir = path.join(homes.userProfile, ".mastracode");
  const mastraCfg = path.join(mastraDir, "mcp.json");
  targets.push({
    id: "mastracode",
    name: "Mastra Code",
    configPath: mastraCfg,
    detected: fs.existsSync(mastraCfg) || fs.existsSync(mastraDir),
    kind: { type: "json", jsonPath: ["mcpServers"], shape: "standard" },
  });

  return targets;
}

export function detectRuleTargets(
  rawHomes: HomePaths,
  targets: AgentTarget[],
): RuleTarget[] {
  const homes = resolvedHomes(rawHomes);
  const isDetected = (id: string) =>
    targets.some((t) => t.id === id && t.detected);
  const claudeDetected =
    fs.existsSync(path.join(homes.userProfile, ".claude.json")) ||
    fs.existsSync(path.join(homes.userProfile, ".claude"));
  const geminiDir = path.join(homes.userProfile, ".gemini");
  const agyIdeDir = path.join(geminiDir, "antigravity");
  const zcodeDir = path.join(homes.userProfile, ".zcode");
  const dshDir = path.join(homes.userProfile, ".dsh");
  const opencodeDir = path.join(homes.xdgConfig, "opencode");

  return [
    {
      type: "owned",
      path: path.join(homes.userProfile, ".claude", "rules", "arive.md"),
      content: ARIVE_RULE_CONTENT,
      detected: claudeDetected,
    },
    {
      type: "owned",
      path: path.join(geminiDir, "config", "rules", "arive.md"),
      content: AGY_RULE_CONTENT,
      detected: fs.existsSync(geminiDir),
    },
    {
      type: "owned",
      path: path.join(agyIdeDir, "global_workflows", "arive.md"),
      content: ARIVE_RULE_CONTENT,
      detected: fs.existsSync(agyIdeDir),
    },
    {
      type: "marked",
      path: path.join(geminiDir, "GEMINI.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("gemini-cli"),
    },
    {
      type: "marked",
      path: path.join(homes.codexHome, "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("codex"),
    },
    {
      type: "marked",
      path: path.join(homes.grokHome, "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("grok"),
    },
    {
      type: "marked",
      path: path.join(zcodeDir, "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("zcode"),
    },
    {
      type: "marked",
      path: path.join(dshDir, "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("dsh"),
    },
    {
      type: "marked",
      path: path.join(homes.hermesHome, "SOUL.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("hermes"),
    },
    {
      type: "owned",
      path: path.join(homes.ompAgentHome, "rules", "arive.md"),
      content: OMP_RULE_CONTENT,
      detected: isDetected("omp"),
    },
    {
      type: "marked",
      path: path.join(homes.ompAgentHome, "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("omp"),
    },
    {
      type: "owned",
      path: path.join(homes.omoHome, "rules", "arive.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("omo"),
    },
    {
      type: "marked",
      path: path.join(path.join(homes.omoHome, "agent"), "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("omo"),
    },
    {
      type: "marked",
      path: path.join(opencodeDir, "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("opencode"),
    },
    {
      type: "marked",
      path: path.join(homes.piAgentHome, "AGENTS.md"),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("pi"),
    },
    {
      type: "owned",
      path: path.join(
        homes.copilotHome,
        "instructions",
        "arive.instructions.md",
      ),
      content: ARIVE_RULE_CONTENT,
      detected: isDetected("github-copilot-cli"),
    },
  ];
}

export function detectHookTargets(
  rawHomes: HomePaths,
  targets: AgentTarget[],
): HookTarget[] {
  const homes = resolvedHomes(rawHomes);
  const isDetected = (id: string) =>
    targets.some((t) => t.id === id && t.detected);
  const claudeDetected =
    fs.existsSync(path.join(homes.userProfile, ".claude.json")) ||
    fs.existsSync(path.join(homes.userProfile, ".claude"));
  const geminiDir = path.join(homes.userProfile, ".gemini");
  const zcodeDir = path.join(homes.userProfile, ".zcode");
  const zcodeCfg = path.join(zcodeDir, "cli", "config.json");
  const dshProfiles = path.join(homes.userProfile, ".dsh", "profiles");
  const opencodeDir = path.join(homes.xdgConfig, "opencode");
  const omoAgentDir = path.join(homes.omoHome, "agent");
  const kiloDir = path.join(homes.xdgConfig, "kilo");
  const vscodeUserDir = vscodeUserDirFor(process.platform, homes);
  const zedDir = zedDirFor(process.platform, homes);

  const hooks: HookTarget[] = [];

  // JSON-config hosts driven from CLIENT_HOOK_SUPPORT.
  const jsonHosts: Array<
    [HookHost, string, (homes: ReturnType<typeof resolvedHomes>) => boolean]
  > = [
    [
      "antigravity",
      path.join(geminiDir, "config", "hooks.json"),
      () => fs.existsSync(geminiDir),
    ],
    [
      "gemini-cli",
      path.join(geminiDir, "settings.json"),
      () => isDetected("gemini-cli"),
    ],
    [
      "claude-code",
      path.join(homes.userProfile, ".claude", "settings.json"),
      () => claudeDetected,
    ],
    [
      "zcode",
      zcodeCfg,
      () => fs.existsSync(zcodeCfg) || fs.existsSync(zcodeDir),
    ],
    [
      "freebuff",
      path.join(homes.freebuffHome, "hooks.json"),
      () => isDetected("freebuff"),
    ],
    [
      "cursor",
      path.join(homes.userProfile, ".cursor", "hooks.json"),
      () => isDetected("cursor"),
    ],
    [
      "windsurf",
      path.join(homes.userProfile, ".codeium", "windsurf", "hooks.json"),
      () => isDetected("windsurf"),
    ],
    [
      "cline",
      path.join(homes.clineDir, "data", "settings", "hooks.json"),
      () => isDetected("cline-cli"),
    ],
    [
      "cline",
      path.join(
        vscodeUserDir,
        "globalStorage",
        "saoudrizwan.claude-dev",
        "settings",
        "hooks.json",
      ),
      () => isDetected("cline"),
    ],
    [
      "roo-code",
      path.join(
        vscodeUserDir,
        "globalStorage",
        "rooveterinaryinc.roo-cline",
        "settings",
        "hooks.json",
      ),
      () => isDetected("roo-code"),
    ],
    [
      "github-copilot-cli",
      path.join(homes.copilotHome, "hooks.json"),
      () => isDetected("github-copilot-cli"),
    ],
    ["amp", path.join(homes.xdgConfig, "amp", "hooks.json"), () => isDetected("amp")],
    [
      "kiro-cli",
      path.join(homes.userProfile, ".kiro", "settings", "hooks.json"),
      () => isDetected("kiro-cli"),
    ],
    [
      "muse",
      path.join(homes.xdgConfig, "muse", "hooks.json"),
      () => isDetected("muse"),
    ],
    [
      "zed",
      path.join(zedDir, "hooks.json"),
      () => isDetected("zed"),
    ],
  ];
  for (const [kind, pathStr, detected] of jsonHosts) {
    hooks.push({
      type: "json",
      path: pathStr,
      kind,
      detected: detected(homes),
    });
  }

  // Hermes (yaml pre_tool_call).
  hooks.push({
    type: "hermesHook",
    configPath: path.join(homes.hermesHome, "config.yaml"),
    scriptPath: path.join(homes.hermesHome, "agent-hooks", "arive-guard.mjs"),
    detected: isDetected("hermes"),
  });

  // Managed-TS hosts driven from CLIENT_HOOK_SUPPORT.
  const managedHosts: Array<[HookHost, string]> = [
    ["pi", path.join(homes.piAgentHome, "extensions", "arive-guard.ts")],
    [
      "omp",
      path.join(homes.ompAgentHome ?? "", "extensions", "arive-guard.ts"),
    ],
    ["omo", path.join(omoAgentDir, "extensions", "arive-guard.ts")],
    ["opencode", path.join(opencodeDir, "plugins", "arive-guard.ts")],
    ["kilo-code", path.join(kiloDir, "plugins", "arive-guard.ts")],
  ];
  for (const [kind, pathStr] of managedHosts) {
    const detectedIds: Record<string, string> = {
      pi: "pi",
      omp: "omp",
      omo: "omo",
      opencode: "opencode",
      "kilo-code": "kilo-code",
    };
    const detected = isDetected(detectedIds[kind] ?? kind);
    hooks.push({
      type: "managed",
      path: pathStr,
      marker: MANAGED_MARKER,
      content: PI_GUARD_TS,
      detected,
    });
  }

  for (const prof of ["web", "tui", "headless"]) {
    const cordisPath = path.join(dshProfiles, prof, "cordis.patch.yml");
    hooks.push({
      type: "dshGuard",
      cordisPath,
      detected: targets.some((t) => t.detected && t.configPath === cordisPath),
    });
  }
  return hooks;
}
