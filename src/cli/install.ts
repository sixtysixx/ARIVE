import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveRootDir } from "../local/sh/builtins.js";
import { runShellCommand } from "../local/sh/shell.js";

export type HookHost =
  "antigravity" | "claude-code" | "zcode" | "gemini-cli" | "hermes";

export interface HomePaths {
  userProfile: string;
  appData: string;
  localAppData: string;
  xdgConfig: string;
  piAgentHome: string;
  ompAgentHome?: string;
  omoHome?: string;
  hermesHome?: string;
  codexHome?: string;
  copilotHome?: string;
  grokHome?: string;
  clineDir?: string;
  kimiHome?: string;
  junieHome?: string;
}

type JsonServerShape =
  | "standard"
  | "typedStdio"
  | "localArgv"
  | "copilot"
  | "vscodeStdio"
  | "zedCustom"
  | "cline"
  | "kimi";

interface AgentTarget {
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

const RULE_START = "<!-- arive:start -->";
const RULE_END = "<!-- arive:end -->";
const DSH_MCP_START = "# arive:start";
const DSH_MCP_END = "# arive:end";
const DSH_HOOK_START = "# arive-hook:start";
const DSH_HOOK_END = "# arive-hook:end";
const MANAGED_MARKER = "// Managed by arive";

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

const DSH_GUARD_JS = `// Managed by arive (\`arive install --with-rules\`). Remove with \`arive uninstall\`.
export const name = 'arive-guard';
export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.guard((exec) => {
    const disabled = (process.env.ARIVE_DISABLE_HOOK ?? '').trim();
    if (disabled && disabled !== '0') return undefined;
    const toolName = exec?.name;
    if (toolName !== 'bash' && toolName !== 'pwsh' && toolName !== 'grep') return undefined;
    const hasSh = ctx.tools.get('mcp__arive__sh_run', exec?.agent) || ctx.tools.get('sh_run', exec?.agent);
    if (!hasSh) return undefined;
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
    if (args.run_in_background) return undefined;
    if (toolName === 'grep') {
      const pat = String(args.pattern ?? '');
      if (pat.includes('# allow-grep')) return undefined;
      return 'Blocked by arive guard: prefer find_symbol / find_referencing_symbols for symbols, rag_query for concepts, or mcp__arive__search_query (or add # allow-grep if raw grep is strictly required).';
    }
    const cmd = String(args.command ?? args.cmd ?? '').trim();
    if (!cmd) return undefined;
    const low = cmd.toLowerCase();
    if (low.includes('# allow-shell') || low.includes('arive install') || low.includes('arive uninstall')) return undefined;
    return 'Blocked by arive guard: use ARIVE MCP (sh_run, sh_run_batch, sh_session, or LSP symbol tools) instead of built-in bash/pwsh. Include # allow-shell only when strictly required.';
  });
}
`;

const PI_GUARD_TS = `// Managed by arive (\`arive install --with-rules\`). Remove with \`arive uninstall\`.
type PiApi = {
  on(event: "tool_call", handler: (event: { toolName?: string; input?: Record<string, unknown> }) => unknown): void;
  getActiveTools?: () => string[];
  getAllTools?: () => Array<{ name: string }>;
};

const SHELL_TOOLS = new Set(["bash", "powershell", "pwsh"]);
const ALLOW_TOKENS = ["# allow-shell", "arive install", "arive uninstall"];

function ariveActive(pi: PiApi): boolean {
  try {
    const list = typeof pi.getActiveTools === "function"
      ? pi.getActiveTools()
      : typeof pi.getAllTools === "function"
        ? pi.getAllTools().map((t) => t.name)
        : [];
    return list.some((name) => name.includes("arive") || name === "sh_run" || name === "find_symbol");
  } catch {
    return false;
  }
}

export default function ariveGuard(pi: PiApi) {
  pi.on("tool_call", (event) => {
    const tool = (event.toolName ?? "").toLowerCase();
    const disabled = (process.env.ARIVE_DISABLE_HOOK ?? "").trim();
    if (disabled && disabled !== "0") return;
    if (!ariveActive(pi)) return;
    const input = event.input ?? {};
    if (tool === "grep") {
      const pat = String(input.pattern ?? "");
      if (pat.includes("# allow-grep")) return;
      return {
        block: true,
        reason: "Blocked by arive guard: prefer find_symbol / find_referencing_symbols for symbols, rag_query for concepts, or search_query. Include # allow-grep only if raw grep is required.",
      };
    }
    if (!SHELL_TOOLS.has(tool)) return;
    if (input.run_in_background || input.runInBackground) return;
    const cmd = String(input.command ?? input.cmd ?? "").trim();
    if (!cmd) return;
    const low = cmd.toLowerCase();
    if (ALLOW_TOKENS.some((t) => low.includes(t))) return;
    return {
      block: true,
      reason: "Blocked by arive guard: use ARIVE sh_run / sh_run_batch / sh_session (or LSP symbol tools) instead of built-in shell. Include # allow-shell only when strictly required.",
    };
  });
}
`;

const OPENCODE_GUARD_TS = `// Managed by arive (\`arive install --with-rules\`). Remove with \`arive uninstall\`.
export const AriveGuardPlugin = async () => ({
  "tool.execute.before": async (input: { tool?: string }, output: { args?: Record<string, unknown> }) => {
    const disabled = (process.env.ARIVE_DISABLE_HOOK ?? "").trim();
    if (disabled && disabled !== "0") return;
    const tool = (input?.tool ?? "").toLowerCase();
    const args = output?.args ?? {};
    if (tool === "grep") {
      const pat = String(args.pattern ?? "");
      if (!pat.includes("# allow-grep")) {
        throw new Error(
          "Blocked by arive plugin: prefer find_symbol / find_referencing_symbols for symbols, rag_query for concepts, or search_query (or add # allow-grep).",
        );
      }
    }
    if (tool === "bash" || tool === "powershell" || tool === "pwsh") {
      const cmd = String(args.command ?? args.cmd ?? "").trim();
      const low = cmd.toLowerCase();
      if (cmd && !low.includes("# allow-shell") && !low.includes("arive install") && !low.includes("arive uninstall")) {
        throw new Error(
          "Blocked by arive plugin: use ARIVE sh_run / sh_run_batch / sh_session (or LSP symbol tools) instead of built-in shell (or add # allow-shell).",
        );
      }
    }
  },
});
export default AriveGuardPlugin;
`;

const OMP_RULE_CONTENT = `---
name: arive
description: "Prefer ARIVE semantic LSP, RAG, memory, and sh_* tools over raw grep/PowerShell/Bash."
alwaysApply: true
---

${ARIVE_RULE_CONTENT}`;

function expandTildePath(
  raw: string | undefined,
  userProfile: string,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed === "~") return userProfile;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(userProfile, trimmed.slice(2));
  }
  return trimmed;
}

function resolveHermesRoot(userProfile: string, localAppData: string): string {
  const envHome = expandTildePath(process.env.HERMES_HOME, userProfile);
  const root =
    envHome ??
    (process.platform === "win32"
      ? path.join(localAppData, "hermes")
      : path.join(userProfile, ".hermes"));
  const activeProfileFile = path.join(root, "active_profile");
  if (
    path.basename(path.dirname(root)) === "profiles" ||
    !fs.existsSync(activeProfileFile)
  ) {
    return root;
  }
  try {
    const profile = fs
      .readFileSync(activeProfileFile, "utf8")
      .trim()
      .toLowerCase();
    if (!profile || profile === "default") return root;
    if (/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile))
      return path.join(root, "profiles", profile);
  } catch {
    // fall back to root if unreadable
  }
  return root;
}

function resolveOmpAgentHome(userProfile: string): string {
  const piCodingDir = expandTildePath(
    process.env.PI_CODING_AGENT_DIR,
    userProfile,
  );
  if (
    piCodingDir &&
    path.basename(path.dirname(piCodingDir)).toLowerCase() === ".omp"
  ) {
    return piCodingDir;
  }
  const ompProfile = (
    process.env.OMP_PROFILE ??
    process.env.PI_PROFILE ??
    ""
  ).trim();
  if (ompProfile && ompProfile !== "default") {
    return path.join(userProfile, ".omp", "profiles", ompProfile, "agent");
  }
  return path.join(userProfile, ".omp", "agent");
}

function resolveOmoHome(userProfile: string): string {
  return (
    expandTildePath(process.env.OMO_HOME, userProfile) ??
    path.join(userProfile, ".omo")
  );
}

export function defaultHomePaths(): HomePaths {
  const userProfile =
    process.env.USERPROFILE || process.env.HOME || os.homedir();
  const appData =
    process.env.APPDATA || path.join(userProfile, "AppData", "Roaming");
  const localAppData =
    process.env.LOCALAPPDATA || path.join(userProfile, "AppData", "Local");
  const xdgConfig =
    expandTildePath(process.env.XDG_CONFIG_HOME, userProfile) ||
    path.join(userProfile, ".config");
  const piAgentHome =
    expandTildePath(process.env.PI_CODING_AGENT_DIR, userProfile) ||
    path.join(userProfile, ".pi", "agent");
  return {
    userProfile,
    appData,
    localAppData,
    xdgConfig,
    piAgentHome,
    ompAgentHome: resolveOmpAgentHome(userProfile),
    omoHome: resolveOmoHome(userProfile),
    hermesHome: resolveHermesRoot(userProfile, localAppData),
    codexHome:
      expandTildePath(process.env.CODEX_HOME, userProfile) ||
      path.join(userProfile, ".codex"),
    copilotHome:
      expandTildePath(process.env.COPILOT_HOME, userProfile) ||
      path.join(userProfile, ".copilot"),
    grokHome:
      expandTildePath(process.env.GROK_HOME, userProfile) ||
      path.join(userProfile, ".grok"),
    clineDir:
      expandTildePath(process.env.CLINE_DIR, userProfile) ||
      path.join(userProfile, ".cline"),
    kimiHome:
      expandTildePath(process.env.KIMI_CODE_HOME, userProfile) ||
      path.join(userProfile, ".kimi-code"),
    junieHome:
      expandTildePath(process.env.JUNIE_HOME, userProfile) ||
      path.join(userProfile, ".junie"),
  };
}

function resolvedHomes(homes: HomePaths): Required<HomePaths> {
  return {
    ...homes,
    ompAgentHome:
      homes.ompAgentHome ?? path.join(homes.userProfile, ".omp", "agent"),
    omoHome: homes.omoHome ?? path.join(homes.userProfile, ".omo"),
    hermesHome:
      homes.hermesHome ??
      (process.platform === "win32"
        ? path.join(homes.localAppData, "hermes")
        : path.join(homes.userProfile, ".hermes")),
    codexHome: homes.codexHome ?? path.join(homes.userProfile, ".codex"),
    copilotHome: homes.copilotHome ?? path.join(homes.userProfile, ".copilot"),
    grokHome: homes.grokHome ?? path.join(homes.userProfile, ".grok"),
    clineDir: homes.clineDir ?? path.join(homes.userProfile, ".cline"),
    kimiHome: homes.kimiHome ?? path.join(homes.userProfile, ".kimi-code"),
    junieHome: homes.junieHome ?? path.join(homes.userProfile, ".junie"),
  };
}

function stripBom(s: string): string {
  return s.startsWith("\uFEFF") ? s.slice(1) : s;
}

function stripJsonc(raw: string): string {
  const clean = stripBom(raw)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  return clean.replace(/,\s*([}\]])/g, "$1");
}

function parseJsonOrEmpty(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  const raw = stripJsonc(fs.readFileSync(filePath, "utf8")).trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected top-level JSON object in ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

function ensureBackup(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const bak = `${filePath}.arive.bak`;
  if (fs.existsSync(bak)) return false;
  fs.copyFileSync(filePath, bak);
  return true;
}

function atomicWriteText(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.arive-tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

function ensureObjPath(
  root: Record<string, unknown>,
  segments: string[],
): Record<string, unknown> {
  let cur = root;
  for (const seg of segments) {
    const next = cur[seg];
    if (next === undefined) {
      const fresh: Record<string, unknown> = {};
      cur[seg] = fresh;
      cur = fresh;
    } else if (next && typeof next === "object" && !Array.isArray(next)) {
      cur = next as Record<string, unknown>;
    } else {
      throw new Error(`Expected JSON object at ${segments.join(".")}`);
    }
  }
  return cur;
}

function getObjPath(
  root: Record<string, unknown>,
  segments: string[],
): Record<string, unknown> | undefined {
  let cur: unknown = root;
  for (const seg of segments) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur && typeof cur === "object" && !Array.isArray(cur)
    ? (cur as Record<string, unknown>)
    : undefined;
}

function resolveAriveCommand(entryScript?: string): {
  command: string;
  args: string[];
} {
  const script = entryScript ?? path.resolve(import.meta.dir, "..", "index.ts");
  return { command: "bun", args: ["run", script] };
}

function detectTargets(rawHomes: HomePaths): AgentTarget[] {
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

  const vscodeUserDir =
    process.platform === "win32"
      ? path.join(homes.appData, "Code", "User")
      : process.platform === "darwin"
        ? path.join(
            homes.userProfile,
            "Library",
            "Application Support",
            "Code",
            "User",
          )
        : path.join(homes.xdgConfig, "Code", "User");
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

  const gooseCfg =
    process.platform === "win32"
      ? path.join(homes.appData, "Block", "goose", "config", "config.yaml")
      : process.platform === "darwin"
        ? path.join(homes.userProfile, ".config", "goose", "config.yaml")
        : path.join(homes.xdgConfig, "goose", "config.yaml");
  targets.push({
    id: "goose",
    name: "Goose",
    configPath: gooseCfg,
    detected: fs.existsSync(gooseCfg) || fs.existsSync(path.dirname(gooseCfg)),
    kind: { type: "gooseYaml" },
  });

  const zedDir =
    process.platform === "win32"
      ? path.join(homes.appData, "Zed")
      : process.platform === "darwin"
        ? path.join(homes.userProfile, "Library", "Application Support", "Zed")
        : path.join(homes.xdgConfig, "zed");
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

function parseJsonOrEmptySafe(filePath: string): Record<string, unknown> {
  try {
    return parseJsonOrEmpty(filePath);
  } catch {
    return {};
  }
}

function detectRuleTargets(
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

function detectHookTargets(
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

  const hooks: HookTarget[] = [
    {
      type: "json",
      path: path.join(geminiDir, "config", "hooks.json"),
      kind: "antigravity",
      detected: fs.existsSync(geminiDir),
    },
    {
      type: "json",
      path: path.join(geminiDir, "settings.json"),
      kind: "gemini-cli",
      detected: isDetected("gemini-cli"),
    },
    {
      type: "json",
      path: path.join(homes.userProfile, ".claude", "settings.json"),
      kind: "claude-code",
      detected: claudeDetected,
    },
    {
      type: "json",
      path: zcodeCfg,
      kind: "zcode",
      detected: fs.existsSync(zcodeCfg) || fs.existsSync(zcodeDir),
    },
    {
      type: "hermesHook",
      configPath: path.join(homes.hermesHome, "config.yaml"),
      scriptPath: path.join(homes.hermesHome, "agent-hooks", "arive-guard.mjs"),
      detected: isDetected("hermes"),
    },
    {
      type: "managed",
      path: path.join(homes.piAgentHome, "extensions", "arive-guard.ts"),
      marker: MANAGED_MARKER,
      content: PI_GUARD_TS,
      detected: isDetected("pi"),
    },
    {
      type: "managed",
      path: path.join(homes.ompAgentHome, "extensions", "arive-guard.ts"),
      marker: MANAGED_MARKER,
      content: PI_GUARD_TS,
      detected: isDetected("omp"),
    },
    {
      type: "managed",
      path: path.join(omoAgentDir, "extensions", "arive-guard.ts"),
      marker: MANAGED_MARKER,
      content: PI_GUARD_TS,
      detected: isDetected("omo"),
    },
    {
      type: "managed",
      path: path.join(opencodeDir, "plugins", "arive-guard.ts"),
      marker: MANAGED_MARKER,
      content: OPENCODE_GUARD_TS,
      detected: isDetected("opencode"),
    },
  ];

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

function upsertJsonServer(
  filePath: string,
  jsonPath: string[],
  shape: JsonServerShape,
  command: string,
  args: string[],
  envVars: Record<string, string>,
  schemaVersion?: number,
): boolean {
  const root = parseJsonOrEmpty(filePath);
  if (schemaVersion !== undefined && root.schema_version === undefined) {
    root.schema_version = schemaVersion;
  }
  const servers = ensureObjPath(root, jsonPath);
  const existing =
    servers.arive &&
    typeof servers.arive === "object" &&
    !Array.isArray(servers.arive)
      ? { ...(servers.arive as Record<string, unknown>) }
      : {};
  if (shape === "standard") {
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else if (shape === "typedStdio") {
    existing.type = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
    existing.enabled = true;
  } else if (shape === "copilot") {
    existing.type = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
    existing.tools = ["*"];
  } else if (shape === "vscodeStdio") {
    existing.type = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else if (shape === "zedCustom") {
    existing.source = "custom";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else if (shape === "cline") {
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
    existing.disabled = false;
  } else if (shape === "kimi") {
    existing.transport = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else {
    existing.type = "local";
    existing.command = [command, ...args];
    existing.environment = envVars;
    delete existing.args;
    delete existing.disabled;
  }
  servers.arive = existing;
  const backedUp = ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return backedUp;
}

function yamlSingleQuote(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

function findTopLevelYamlSection(
  lines: string[],
  section: string,
): {
  headerIdx: number;
  endIdx: number;
  childIndent: number;
  inlineEmpty: boolean;
  inlineNonEmpty: boolean;
} | null {
  let headerIdx = -1;
  let inlineEmpty = false;
  let inlineNonEmpty = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) continue;
    const m = /^(['"]?)([A-Za-z0-9_.-]+)\1\s*:(.*)$/.exec(line.trim());
    if (!m || m[2] !== section) continue;
    headerIdx = i;
    const rest = m[3]!.replace(/\s+#.*$/, "").trim();
    if (rest === "" || rest === "{}" || rest === "null" || rest === "~") {
      inlineEmpty = rest === "{}" || rest === "null" || rest === "~";
    } else {
      inlineNonEmpty = true;
    }
    break;
  }
  if (headerIdx === -1) return null;
  let endIdx = lines.length;
  let childIndent = 2;
  let sawChild = false;
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      endIdx = i;
      break;
    }
    if (!sawChild) {
      childIndent = indent;
      sawChild = true;
    }
  }
  return { headerIdx, endIdx, childIndent, inlineEmpty, inlineNonEmpty };
}

function upsertYamlMapEntry(
  filePath: string,
  section: string,
  entry: string,
  blockLines: string[],
): boolean {
  const existing = fs.existsSync(filePath)
    ? stripBom(fs.readFileSync(filePath, "utf8"))
    : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();
  const sec = findTopLevelYamlSection(lines, section);
  const indent = sec?.childIndent ?? 2;
  const pad = " ".repeat(indent);
  const subPad = " ".repeat(indent + 2);
  const rendered = [
    `${pad}${entry}:`,
    ...blockLines.map((l) => `${subPad}${l}`),
  ];

  if (!sec) {
    if (lines.length > 0) lines.push("");
    lines.push(`${section}:`, ...rendered);
  } else {
    if (sec.inlineNonEmpty) {
      throw new Error(
        `Unsupported inline YAML mapping under '${section}:' in ${filePath}`,
      );
    }
    if (sec.inlineEmpty) {
      lines[sec.headerIdx] = `${section}:`;
    }
    let entryStart = -1;
    let entryEnd = -1;
    for (let i = sec.headerIdx + 1; i < sec.endIdx; i++) {
      const line = lines[i]!;
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const curIndent = line.length - line.trimStart().length;
      if (entryStart !== -1) {
        if (curIndent > indent) {
          entryEnd = i + 1;
          continue;
        }
        break;
      }
      const m = /^(['"]?)([A-Za-z0-9_.-]+)\1\s*:/.exec(line.trim());
      if (curIndent === indent && m && m[2] === entry) {
        entryStart = i;
        entryEnd = i + 1;
      }
    }
    if (entryStart !== -1) {
      lines.splice(entryStart, entryEnd - entryStart, ...rendered);
    } else {
      let insertAt = sec.headerIdx + 1;
      for (let i = sec.endIdx - 1; i > sec.headerIdx; i--) {
        if (lines[i]!.trim() && !lines[i]!.trim().startsWith("#")) {
          insertAt = i + 1;
          break;
        }
      }
      lines.splice(insertAt, 0, ...rendered);
    }
  }
  const backedUp = ensureBackup(filePath);
  atomicWriteText(filePath, `${lines.join("\n")}\n`);
  return backedUp;
}

function removeYamlMapEntry(
  filePath: string,
  section: string,
  entry: string,
): boolean {
  if (!fs.existsSync(filePath)) return false;
  const raw = stripBom(fs.readFileSync(filePath, "utf8"));
  const lines = raw.split(/\r?\n/);
  const sec = findTopLevelYamlSection(lines, section);
  if (!sec) return false;
  let entryStart = -1;
  let entryEnd = -1;
  let otherEntries = 0;
  for (let i = sec.headerIdx + 1; i < sec.endIdx; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const curIndent = line.length - line.trimStart().length;
    if (entryStart !== -1 && curIndent > sec.childIndent) {
      entryEnd = i + 1;
      continue;
    }
    if (curIndent === sec.childIndent) {
      const m = /^(['"]?)([A-Za-z0-9_.-]+)\1\s*:/.exec(line.trim());
      if (m && m[2] === entry && entryStart === -1) {
        entryStart = i;
        entryEnd = i + 1;
      } else if (m) {
        otherEntries += 1;
      }
    }
  }
  if (entryStart === -1) return false;
  lines.splice(entryStart, entryEnd - entryStart);
  if (otherEntries === 0) {
    lines[sec.headerIdx] = `${section}: {}`;
  }
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();
  ensureBackup(filePath);
  atomicWriteText(filePath, lines.length ? `${lines.join("\n")}\n` : "");
  return true;
}

function upsertYamlServersBlock(
  filePath: string,
  section: string,
  command: string,
  args: string[],
  envVars: Record<string, string>,
): boolean {
  const argsYaml = args.map(yamlSingleQuote).join(", ");
  const envEntries = Object.entries(envVars)
    .map(([k, v]) => `${k}: ${yamlSingleQuote(v)}`)
    .join(", ");
  const body = [
    `command: ${yamlSingleQuote(command)}`,
    `args: [${argsYaml}]`,
    ...(envEntries ? [`env: { ${envEntries} }`] : []),
  ];
  return upsertYamlMapEntry(filePath, section, "arive", body);
}

function upsertGooseExtension(
  filePath: string,
  command: string,
  args: string[],
  envVars: Record<string, string>,
): boolean {
  const argsYaml = args.map(yamlSingleQuote).join(", ");
  const envEntries = Object.entries(envVars)
    .map(([k, v]) => `${k}: ${yamlSingleQuote(v)}`)
    .join(", ");
  const body = [
    "name: 'arive'",
    "description: 'ARIVE semantic LSP, RAG, memory, and fast shell MCP gateway'",
    "type: 'stdio'",
    `cmd: ${yamlSingleQuote(command)}`,
    `args: [${argsYaml}]`,
    "enabled: true",
    "timeout: 300",
    ...(envEntries ? [`envs: { ${envEntries} }`] : []),
  ];
  return upsertYamlMapEntry(filePath, "extensions", "arive", body);
}

function upsertHermesHook(
  configPath: string,
  scriptPath: string,
  command: string,
  entryScript: string,
): boolean {
  const fwdEntry = entryScript.replace(/\\/g, "/");
  const fwdScript = scriptPath.replace(/\\/g, "/");
  const wrapper = `#!/usr/bin/env bun
// Managed by arive (\`arive install --with-rules\`). Remove with \`arive uninstall\`.
import { spawnSync } from "node:child_process";
const raw = await new Response(Bun.stdin.stream()).text();
const res = spawnSync(${JSON.stringify(command)}, ["run", ${JSON.stringify(fwdEntry)}, "hook", "hermes"], {
  input: raw,
  encoding: "utf8",
});
process.stdout.write(res.stdout || "{}");
`;
  atomicWriteText(scriptPath, wrapper);
  const hookCmdLine = `${command} ${JSON.stringify(fwdScript)}`;
  const existing = fs.existsSync(configPath)
    ? stripBom(fs.readFileSync(configPath, "utf8"))
    : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();

  const sec = findTopLevelYamlSection(lines, "hooks");
  const cleaned = lines.filter((l) => !l.includes("arive-guard"));
  const block = [
    "  pre_tool_call:",
    "    - matcher: 'terminal|bash|grep'",
    `      command: ${yamlSingleQuote(hookCmdLine)}`,
    "      timeout: 5",
  ];

  let resultLines = cleaned;
  if (!sec) {
    if (resultLines.length > 0) resultLines.push("");
    resultLines.push("hooks:", ...block);
  } else {
    const nextSec = findTopLevelYamlSection(resultLines, "hooks");
    if (nextSec) {
      if (nextSec.inlineEmpty) resultLines[nextSec.headerIdx] = "hooks:";
      const preIdx = resultLines.findIndex(
        (l, idx) =>
          idx > nextSec.headerIdx &&
          idx < nextSec.endIdx &&
          /^\s+pre_tool_call\s*:/.test(l),
      );
      if (preIdx !== -1) {
        resultLines.splice(
          preIdx + 1,
          0,
          "    - matcher: 'terminal|bash|grep'",
          `      command: ${yamlSingleQuote(hookCmdLine)}`,
          "      timeout: 5",
        );
      } else {
        resultLines.splice(nextSec.endIdx, 0, ...block);
      }
    } else {
      resultLines.push("hooks:", ...block);
    }
  }
  const backedUp = ensureBackup(configPath);
  atomicWriteText(configPath, `${resultLines.join("\n")}\n`);
  return backedUp;
}

function removeHermesHook(configPath: string, scriptPath: string): boolean {
  let removed = false;
  if (fs.existsSync(scriptPath)) {
    fs.rmSync(scriptPath, { force: true });
    removed = true;
  }
  if (!fs.existsSync(configPath)) return removed;
  const raw = stripBom(fs.readFileSync(configPath, "utf8"));
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.includes("arive-guard")) {
      // Remove preceding "- matcher:" line if part of same list item, and trailing "timeout:" line
      if (out.length > 0 && /^\s*-\s+matcher\s*:/.test(out[out.length - 1]!)) {
        out.pop();
      }
      if (i + 1 < lines.length && /^\s+timeout\s*:/.test(lines[i + 1]!)) {
        i += 1;
      }
      removed = true;
      continue;
    }
    out.push(line);
  }
  if (!removed) return false;
  while (out.length > 0 && !out[out.length - 1]!.trim()) out.pop();
  ensureBackup(configPath);
  atomicWriteText(configPath, out.length ? `${out.join("\n")}\n` : "");
  return true;
}

function removeJsonServer(filePath: string, jsonPath: string[]): boolean {
  if (!fs.existsSync(filePath)) return false;
  const root = parseJsonOrEmpty(filePath);
  const servers = getObjPath(root, jsonPath);
  if (!servers || !("arive" in servers)) return false;
  delete servers.arive;
  ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return true;
}

function stripMarkedBlock(
  content: string,
  start: string,
  end: string,
): { text: string; removed: boolean } {
  const lines = stripBom(content).split(/\r?\n/);
  const out: string[] = [];
  let inside = false;
  let removed = false;
  for (const line of lines) {
    if (!inside && line.trim() === start) {
      inside = true;
      removed = true;
      continue;
    }
    if (inside) {
      if (line.trim() === end) inside = false;
      continue;
    }
    out.push(line);
  }
  while (out.length > 0 && !out[out.length - 1]!.trim()) out.pop();
  return { text: out.length ? `${out.join("\n")}\n` : "", removed };
}

function upsertMarkedBlock(
  filePath: string,
  start: string,
  end: string,
  body: string,
): boolean {
  const existing = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, "utf8")
    : "";
  const backedUp = ensureBackup(filePath);
  const { text: base } = stripMarkedBlock(existing, start, end);
  const next = `${base ? `${base}\n` : ""}${start}\n${body.trimEnd()}\n${end}\n`;
  atomicWriteText(filePath, next);
  return backedUp;
}

function removeMarkedBlock(
  filePath: string,
  start: string,
  end: string,
): boolean {
  if (!fs.existsSync(filePath)) return false;
  const existing = fs.readFileSync(filePath, "utf8");
  const { text, removed } = stripMarkedBlock(existing, start, end);
  if (!removed) return false;
  if (!text.trim()) {
    fs.rmSync(filePath, { force: true });
    return true;
  }
  ensureBackup(filePath);
  atomicWriteText(filePath, text);
  return true;
}

function upsertCodexToml(
  filePath: string,
  command: string,
  args: string[],
  envVars: Record<string, string>,
): boolean {
  const existing = fs.existsSync(filePath)
    ? stripBom(fs.readFileSync(filePath, "utf8"))
    : "";
  const backedUp = ensureBackup(filePath);
  const lines = existing.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const tr = line.trim();
    if (/^\[/.test(tr)) {
      skipping = /^\[mcp_servers\.arive(?:\]|\.)/.test(tr);
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length > 0 && !kept[kept.length - 1]!.trim()) kept.pop();
  const argsToml = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(", ");
  const envToml = Object.entries(envVars)
    .map(([k, v]) => `${k} = '${v.replace(/'/g, "''")}'`)
    .join(", ");
  const block = [
    "[mcp_servers.arive]",
    `command = '${command.replace(/'/g, "''")}'`,
    `args = [${argsToml}]`,
    ...(envToml ? [`env = { ${envToml} }`] : []),
  ].join("\n");
  const next = `${kept.length ? `${kept.join("\n")}\n\n` : ""}${block}\n`;
  atomicWriteText(filePath, next);
  return backedUp;
}

function removeCodexToml(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const existing = stripBom(fs.readFileSync(filePath, "utf8"));
  const lines = existing.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  let removed = false;
  for (const line of lines) {
    const tr = line.trim();
    if (/^\[/.test(tr)) {
      skipping = /^\[mcp_servers\.arive(?:\]|\.)/.test(tr);
      if (skipping) removed = true;
    }
    if (!skipping) kept.push(line);
  }
  if (!removed) return false;
  while (kept.length > 0 && !kept[kept.length - 1]!.trim()) kept.pop();
  ensureBackup(filePath);
  atomicWriteText(filePath, kept.length ? `${kept.join("\n")}\n` : "");
  return true;
}

function hookCmd(kind: HookHost, command: string, scriptPath: string): string {
  const fwdScript = scriptPath.replace(/\\/g, "/");
  if (kind === "antigravity") {
    return `${command} run "${fwdScript}" hook antigravity`;
  }
  return `${command} run "${fwdScript}" hook ${kind}`;
}

function isAriveHookItem(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const obj = item as Record<string, unknown>;
  const cmd = String(obj.command ?? "").toLowerCase();
  const args = Array.isArray(obj.args)
    ? obj.args.map(String).join(" ").toLowerCase()
    : "";
  return cmd.includes("arive") || args.includes("arive");
}

function upsertJsonHook(
  filePath: string,
  kind: HookHost,
  command: string,
  scriptPath: string,
): boolean {
  const root = parseJsonOrEmpty(filePath);
  if (kind === "antigravity") {
    root["arive-enforce"] = {
      PreToolUse: [
        {
          matcher: "run_command|grep_search",
          hooks: [
            {
              type: "command",
              command: hookCmd(kind, command, scriptPath),
              timeout: 5,
            },
          ],
        },
      ],
    };
    const backedUp = ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return backedUp;
  }

  if (kind === "gemini-cli") {
    const parent = ensureObjPath(root, ["hooks"]);
    const preArr = Array.isArray(parent.BeforeTool)
      ? (parent.BeforeTool as unknown[])
      : [];
    const filtered = preArr.filter((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const hooks = (entry as Record<string, unknown>).hooks;
      return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
    });
    filtered.push({
      matcher: "run_shell_command|grep_search",
      hooks: [
        {
          name: "arive-enforce",
          type: "command",
          command: hookCmd(kind, command, scriptPath),
          timeout: 5000,
        },
      ],
    });
    parent.BeforeTool = filtered;
    const backedUp = ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return backedUp;
  }

  const parentPath = kind === "claude-code" ? ["hooks"] : ["hooks", "events"];
  if (kind === "zcode") {
    const hooksObj = ensureObjPath(root, ["hooks"]);
    hooksObj.enabled = true;
  }
  const parent = ensureObjPath(root, parentPath);
  const preArr = Array.isArray(parent.PreToolUse)
    ? (parent.PreToolUse as unknown[])
    : [];
  const filtered = preArr.filter((entry) => {
    if (!entry || typeof entry !== "object") return true;
    const hooks = (entry as Record<string, unknown>).hooks;
    return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
  });
  filtered.push({
    matcher: "Bash|Grep",
    hooks: [
      kind === "claude-code"
        ? {
            type: "command",
            command: hookCmd(kind, command, scriptPath),
            timeout: 5,
          }
        : {
            type: "process",
            command,
            args: ["run", scriptPath, "hook", "zcode"],
            timeoutMs: 5000,
            onError: "allow",
          },
    ],
  });
  parent.PreToolUse = filtered;
  const backedUp = ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return backedUp;
}

function removeJsonHook(filePath: string, kind: HookHost): boolean {
  if (!fs.existsSync(filePath)) return false;
  const root = parseJsonOrEmpty(filePath);
  if (kind === "antigravity") {
    if (!("arive-enforce" in root)) return false;
    delete root["arive-enforce"];
    ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return true;
  }
  if (kind === "gemini-cli") {
    const parent = getObjPath(root, ["hooks"]);
    if (!parent || !Array.isArray(parent.BeforeTool)) return false;
    const preArr = parent.BeforeTool as unknown[];
    const nextArr = preArr.filter((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const hooks = (entry as Record<string, unknown>).hooks;
      return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
    });
    if (nextArr.length === preArr.length) return false;
    parent.BeforeTool = nextArr;
    ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return true;
  }
  const parent = getObjPath(
    root,
    kind === "claude-code" ? ["hooks"] : ["hooks", "events"],
  );
  if (!parent || !Array.isArray(parent.PreToolUse)) return false;
  const preArr = Array.isArray(parent.PreToolUse)
    ? (parent.PreToolUse as unknown[])
    : [];
  const before = preArr.length;
  const nextArr = preArr.filter((entry) => {
    if (!entry || typeof entry !== "object") return true;
    const hooks = (entry as Record<string, unknown>).hooks;
    return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
  });
  if (nextArr.length === before) return false;
  parent.PreToolUse = nextArr;
  ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return true;
}

export function evaluatePreToolUseHook(
  host: HookHost,
  stdinJson: string,
): string {
  const disabled = (process.env.ARIVE_DISABLE_HOOK ?? "").trim();
  const allow = host === "antigravity" ? '{"decision":"ask"}' : "{}";
  if (disabled && disabled !== "0") return allow;
  if (!stdinJson.trim()) return allow;

  let val: Record<string, unknown>;
  try {
    val = JSON.parse(stdinJson) as Record<string, unknown>;
  } catch {
    return allow;
  }

  let toolName = "";
  let cmd = "";
  let pattern = "";
  let isDaemon = false;

  if (host === "antigravity") {
    const tc = (val.toolCall as Record<string, unknown> | undefined) ?? {};
    toolName = String(tc.name ?? "");
    const args = (tc.args as Record<string, unknown> | undefined) ?? {};
    cmd = String(args.CommandLine ?? args.command ?? "");
    pattern = String(args.Query ?? args.pattern ?? "");
    isDaemon = args.IsDaemon === true;
  } else {
    toolName = String(val.tool_name ?? val.toolName ?? "");
    const args =
      ((val.tool_input ?? val.toolInput) as
        Record<string, unknown> | undefined) ?? {};
    cmd = String(args.command ?? args.cmd ?? "");
    pattern = String(args.pattern ?? args.query ?? "");
    isDaemon =
      args.run_in_background === true ||
      args.runInBackground === true ||
      args.background === true;
  }

  const lowTool = toolName.toLowerCase();
  let denyReason: string | undefined;
  if (
    lowTool === "bash" ||
    lowTool === "run_command" ||
    lowTool === "run_shell_command" ||
    lowTool === "terminal" ||
    lowTool === "powershell" ||
    lowTool === "pwsh"
  ) {
    const trimmed = cmd.trim();
    const low = trimmed.toLowerCase();
    if (
      trimmed &&
      !isDaemon &&
      !low.includes("# allow-shell") &&
      !low.includes("arive_allow_shell") &&
      !low.includes("arive install") &&
      !low.includes("arive uninstall")
    ) {
      denyReason =
        "Blocked by arive hook: use ARIVE MCP (`sh_run`, `sh_run_batch`, `sh_session`, or semantic LSP tools) instead of built-in shell. Include `# allow-shell` only if an interactive TTY or host env is strictly required.";
    }
  } else if (lowTool === "grep" || lowTool === "grep_search") {
    const low = pattern.toLowerCase();
    if (pattern.trim() && !low.includes("# allow-grep")) {
      denyReason =
        "Blocked by arive hook: prefer `find_symbol` / `find_referencing_symbols` for symbols, `rag_query` for concepts, or `search_query` for literal text. Include `# allow-grep` only if native grep is strictly required.";
    }
  }

  if (!denyReason) return allow;
  if (host === "antigravity" || host === "gemini-cli") {
    return JSON.stringify({ decision: "deny", reason: denyReason });
  }
  if (host === "hermes") {
    return JSON.stringify({ action: "block", message: denyReason });
  }
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: denyReason,
    },
  });
}

export function runInstall(opts: {
  dryRun?: boolean;
  root?: string;
  withRules?: boolean;
  noHooks?: boolean;
  homes?: HomePaths;
  entryScript?: string;
}): string {
  const homes = opts.homes ?? defaultHomePaths();
  const dryRun = opts.dryRun === true;
  const resolvedRoot = opts.root ? resolveRootDir(opts.root) : undefined;
  const { command, args } = resolveAriveCommand(opts.entryScript);
  const envVars: Record<string, string> = { ARIVE_LOG: "info" };
  if (resolvedRoot) envVars.ARIVE_SH_ROOT = resolvedRoot;

  const lines: string[] = [
    dryRun ? "arive install (dry-run — no files modified)" : "arive install",
    "=============",
    `Command: ${command} ${args.join(" ")}`,
    ...(resolvedRoot ? [`Root fence: ${resolvedRoot}`] : []),
    "",
    "Agents:",
  ];

  const targets = detectTargets(homes);
  let configuredCount = 0;
  for (const t of targets) {
    if (!t.detected) {
      lines.push(`  - ${t.name.padEnd(15)} not detected (${t.configPath})`);
      continue;
    }
    configuredCount += 1;
    if (dryRun) {
      lines.push(`  ✔ ${t.name.padEnd(15)} would update ${t.configPath}`);
      continue;
    }
    try {
      let backedUp = false;
      if (t.kind.type === "json") {
        backedUp = upsertJsonServer(
          t.configPath,
          t.kind.jsonPath,
          t.kind.shape,
          command,
          args,
          envVars,
          t.kind.schemaVersion,
        );
      } else if (t.kind.type === "toml") {
        backedUp = upsertCodexToml(t.configPath, command, args, envVars);
      } else if (t.kind.type === "dshYaml") {
        const inner = `- insert:\n    - id: mcp-arive\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: arive\n        transport: stdio\n        command: '${command}'\n        args:\n${args.map((a) => `          - '${a.replace(/'/g, "''")}'`).join("\n")}`;
        backedUp = upsertMarkedBlock(
          t.configPath,
          DSH_MCP_START,
          DSH_MCP_END,
          inner,
        );
      } else if (t.kind.type === "yamlMap") {
        backedUp = upsertYamlServersBlock(
          t.configPath,
          t.kind.section,
          command,
          args,
          envVars,
        );
      } else if (t.kind.type === "gooseYaml") {
        backedUp = upsertGooseExtension(t.configPath, command, args, envVars);
      }
      lines.push(
        `  ✔ ${t.name.padEnd(15)} updated ${t.configPath}${backedUp ? " (backup saved)" : ""}`,
      );
    } catch (err) {
      lines.push(
        `  ✗ ${t.name.padEnd(15)} failed ${t.configPath}: ${(err as Error).message}`,
      );
    }
  }

  if (opts.withRules) {
    lines.push("", "Agent Rules:");
    for (const r of detectRuleTargets(homes, targets)) {
      if (!r.detected) continue;
      if (dryRun) {
        lines.push(`  ✔ would update ${r.path}`);
        continue;
      }
      try {
        if (r.type === "owned") {
          ensureBackup(r.path);
          atomicWriteText(r.path, r.content);
        } else {
          upsertMarkedBlock(r.path, RULE_START, RULE_END, r.content);
        }
        lines.push(`  ✔ updated ${r.path}`);
      } catch (err) {
        lines.push(`  ✗ failed ${r.path}: ${(err as Error).message}`);
      }
    }

    if (!opts.noHooks) {
      const scriptPath =
        opts.entryScript ?? path.resolve(import.meta.dir, "..", "index.ts");
      lines.push("", "Enforcement Hooks:");
      for (const h of detectHookTargets(homes, targets)) {
        if (!h.detected) continue;
        if (dryRun) {
          const label =
            h.type === "dshGuard"
              ? h.cordisPath
              : h.type === "hermesHook"
                ? `${h.scriptPath} + ${h.configPath}`
                : h.path;
          lines.push(`  ✔ would update ${label}`);
          continue;
        }
        try {
          if (h.type === "json") {
            const bak = upsertJsonHook(h.path, h.kind, command, scriptPath);
            lines.push(`  ✔ updated ${h.path}${bak ? " (backup saved)" : ""}`);
          } else if (h.type === "dshGuard") {
            const guardPath = path.join(
              path.dirname(h.cordisPath),
              "arive-guard.mjs",
            );
            atomicWriteText(guardPath, DSH_GUARD_JS);
            upsertMarkedBlock(
              h.cordisPath,
              DSH_HOOK_START,
              DSH_HOOK_END,
              "- insert:\n    - id: arive-guard\n      name: './arive-guard.mjs'",
            );
            lines.push(`  ✔ wrote ${guardPath} and updated ${h.cordisPath}`);
          } else if (h.type === "hermesHook") {
            const bak = upsertHermesHook(
              h.configPath,
              h.scriptPath,
              command,
              scriptPath,
            );
            lines.push(
              `  ✔ wrote ${h.scriptPath} and updated ${h.configPath}${bak ? " (backup saved)" : ""}`,
            );
          } else if (h.type === "managed") {
            if (
              !fs.existsSync(h.path) ||
              fs.readFileSync(h.path, "utf8").startsWith(h.marker)
            ) {
              atomicWriteText(h.path, h.content);
              lines.push(`  ✔ wrote ${h.path}`);
            } else {
              lines.push(`  - skipped ${h.path} (user-owned file)`);
            }
          }
        } catch (err) {
          lines.push(`  ✗ failed hook: ${(err as Error).message}`);
        }
      }
    }
  }

  lines.push(
    "",
    configuredCount > 0
      ? "Restart your AI client (or reload MCP servers) to activate ARIVE."
      : "No supported AI client config directories detected.",
  );
  return lines.join("\n");
}

export function runUninstall(
  opts: { dryRun?: boolean; homes?: HomePaths } = {},
): string {
  const homes = opts.homes ?? defaultHomePaths();
  const dryRun = opts.dryRun === true;
  const targets = detectTargets(homes);
  const lines: string[] = [
    dryRun
      ? "arive uninstall (dry-run — no files modified)"
      : "arive uninstall",
    "===============",
    "",
    "Agents:",
  ];

  for (const t of targets) {
    if (!fs.existsSync(t.configPath)) {
      lines.push(`  - ${t.name.padEnd(15)} not found`);
      continue;
    }
    if (dryRun) {
      lines.push(
        `  ✔ ${t.name.padEnd(15)} would remove arive from ${t.configPath}`,
      );
      continue;
    }
    try {
      let removed = false;
      if (t.kind.type === "json")
        removed = removeJsonServer(t.configPath, t.kind.jsonPath);
      else if (t.kind.type === "toml") removed = removeCodexToml(t.configPath);
      else if (t.kind.type === "dshYaml")
        removed = removeMarkedBlock(t.configPath, DSH_MCP_START, DSH_MCP_END);
      else if (t.kind.type === "yamlMap")
        removed = removeYamlMapEntry(t.configPath, t.kind.section, "arive");
      else if (t.kind.type === "gooseYaml")
        removed = removeYamlMapEntry(t.configPath, "extensions", "arive");
      lines.push(
        `  ${removed ? "✔ removed" : "- absent "} ${t.name.padEnd(15)} ${t.configPath}`,
      );
    } catch (err) {
      lines.push(`  ✗ ${t.name.padEnd(15)} failed: ${(err as Error).message}`);
    }
  }

  lines.push("", "Agent Rules:");
  for (const r of detectRuleTargets(homes, targets)) {
    if (!fs.existsSync(r.path)) continue;
    if (dryRun) {
      lines.push(`  ✔ would clean ${r.path}`);
      continue;
    }
    if (r.type === "owned") {
      fs.rmSync(r.path, { force: true });
      lines.push(`  ✔ removed ${r.path}`);
    } else if (removeMarkedBlock(r.path, RULE_START, RULE_END)) {
      lines.push(`  ✔ removed arive block from ${r.path}`);
    }
  }

  lines.push("", "Enforcement Hooks:");
  for (const h of detectHookTargets(homes, targets)) {
    if (h.type === "json" && fs.existsSync(h.path)) {
      if (dryRun) lines.push(`  ✔ would clean ${h.path}`);
      else if (removeJsonHook(h.path, h.kind))
        lines.push(`  ✔ removed hook from ${h.path}`);
    } else if (h.type === "dshGuard") {
      const guardPath = path.join(
        path.dirname(h.cordisPath),
        "arive-guard.mjs",
      );
      if (dryRun) lines.push(`  ✔ would remove ${guardPath}`);
      else {
        removeMarkedBlock(h.cordisPath, DSH_HOOK_START, DSH_HOOK_END);
        if (fs.existsSync(guardPath)) fs.rmSync(guardPath, { force: true });
        lines.push(`  ✔ cleaned ${h.cordisPath}`);
      }
    } else if (
      h.type === "hermesHook" &&
      (fs.existsSync(h.scriptPath) || fs.existsSync(h.configPath))
    ) {
      if (dryRun)
        lines.push(
          `  ✔ would remove ${h.scriptPath} and hook from ${h.configPath}`,
        );
      else if (removeHermesHook(h.configPath, h.scriptPath)) {
        lines.push(`  ✔ removed ${h.scriptPath} and cleaned ${h.configPath}`);
      }
    } else if (h.type === "managed" && fs.existsSync(h.path)) {
      if (dryRun) lines.push(`  ✔ would remove ${h.path}`);
      else if (fs.readFileSync(h.path, "utf8").startsWith(h.marker)) {
        fs.rmSync(h.path, { force: true });
        lines.push(`  ✔ removed ${h.path}`);
      }
    }
  }

  return lines.join("\n");
}

export async function runDoctor(): Promise<string> {
  const t0 = Date.now();
  const sample = await runShellCommand("echo ok");
  const rgCheck = await runShellCommand("rg --counts arive src/index.ts");
  const totalMs = Date.now() - t0;
  return [
    "arive doctor",
    "============",
    `Platform: ${process.platform} (${process.arch}), Bun ${Bun.version}`,
    `In-process echo: ${sample.elapsedMs}ms (${sample.usedBuiltin ? "built-in" : "external"})`,
    `In-process rg:   ${rgCheck.elapsedMs}ms (${rgCheck.usedBuiltin ? "built-in" : "external"})`,
    `Total check:     ${totalMs}ms`,
  ].join("\n");
}

export type UpdateChannel = "master" | "beta";

export interface UpdateOptions {
  branch?: string;
  channel?: UpdateChannel;
  dryRun?: boolean;
  runner?: (
    cmd: string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

async function defaultUpdateRunner(
  cmd: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

export async function resolveRemoteCommit(
  target?: string,
  runner: (
    cmd: string[],
  ) => Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }> = defaultUpdateRunner,
): Promise<string | undefined> {
  const ref = target ? `refs/heads/${target}` : "HEAD";
  const res = await runner([
    "git",
    "ls-remote",
    "https://github.com/sixtysixx/ARIVE.git",
    ref,
  ]);
  if (res.exitCode !== 0) return undefined;
  const sha = res.stdout.trim().split(/\s+/)[0];
  return sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
}

export async function runUpdate(options: UpdateOptions = {}): Promise<string> {
  const target = options.branch ?? options.channel;
  const runner = options.runner ?? defaultUpdateRunner;
  const resolvedSha = await resolveRemoteCommit(target, runner);
  const ref = resolvedSha ?? target;
  const pkgSpec = ref
    ? `github:sixtysixx/ARIVE#${ref}`
    : "github:sixtysixx/ARIVE";
  const cmd = ["bun", "add", "-g", "--no-cache", pkgSpec];

  if (options.dryRun) {
    return [
      "arive update (dry-run — no changes made)",
      `  Would run: ${cmd.join(" ")}`,
    ].join("\n");
  }

  const result = await runner(cmd);
  if (result.exitCode !== 0) {
    const detail =
      result.stderr.trim() ||
      result.stdout.trim() ||
      `exit code ${result.exitCode}`;
    throw new Error(`arive update failed: ${detail}`);
  }

  const lines = ["arive update", `  ✔ ${cmd.join(" ")}`];
  const out = result.stdout.trim();
  if (out) lines.push(out);
  return lines.join("\n");
}
