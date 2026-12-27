/**
 * Hook host classification.
 *
 * Every AI client that can enforce ARIVE pre-tool-use hooks is classified here.
 * `CLIENT_HOOK_SUPPORT` maps each host to its enforcement policy: the hook
 * config format it consumes, the matcher string, the deny response shape, and
 * the allow response when hooks are disabled or no rule matches.
 *
 * The `arive hook <host>` command (src/index.ts) and `evaluatePreToolUseHook`
 * (src/cli/install.ts) both key off this table so hook formatting is defined
 * in one place instead of being scattered across if/else chains.
 */

export type HookHost =
  | "antigravity"
  | "claude-code"
  | "zcode"
  | "gemini-cli"
  | "hermes"
  | "pi"
  | "omp"
  | "omo"
  | "opencode"
  | "kilo-code"
  | "dsh"
  | "freebuff"
  | "cursor"
  | "windsurf"
  | "cline"
  | "roo-code"
  | "github-copilot-cli"
  | "amp"
  | "kiro-cli"
  | "muse"
  | "zed";

export interface ClientHookSupport {
  host: HookHost;
  /** Hook config format: "json" (PreToolUse/BeforeTool), "yaml" (pre_tool_call), or "managed-ts" (client plugin). */
  format: "json" | "yaml" | "managed-ts";
  /** Matcher string for the client's hook config. */
  matcher: string;
  /** How to format a deny response from `evaluatePreToolUseHook`. */
  denyShape: "decision" | "hookSpecificOutput" | "action";
  /** JSON allow response when hooks are disabled or no rule matches. */
  allow: string;
  /** Hook timeout in ms. */
  timeout: number;
}

export const CLIENT_HOOK_SUPPORT: Record<HookHost, ClientHookSupport> = {
  antigravity: {
    host: "antigravity",
    format: "json",
    matcher: "run_command|grep_search",
    denyShape: "decision",
    allow: '{"decision":"ask"}',
    timeout: 5000,
  },
  "claude-code": {
    host: "claude-code",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  zcode: {
    host: "zcode",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  "gemini-cli": {
    host: "gemini-cli",
    format: "json",
    matcher: "run_shell_command|grep_search",
    denyShape: "decision",
    allow: "{}",
    timeout: 5000,
  },
  hermes: {
    host: "hermes",
    format: "yaml",
    matcher: "terminal|bash|grep",
    denyShape: "action",
    allow: "{}",
    timeout: 5000,
  },
  pi: {
    host: "pi",
    format: "managed-ts",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  omp: {
    host: "omp",
    format: "managed-ts",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  omo: {
    host: "omo",
    format: "managed-ts",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  opencode: {
    host: "opencode",
    format: "managed-ts",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  "kilo-code": {
    host: "kilo-code",
    format: "managed-ts",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  dsh: {
    host: "dsh",
    format: "json",
    matcher: "bash|pwsh|grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  freebuff: {
    host: "freebuff",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  cursor: {
    host: "cursor",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  windsurf: {
    host: "windsurf",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  cline: {
    host: "cline",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  "roo-code": {
    host: "roo-code",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  "github-copilot-cli": {
    host: "github-copilot-cli",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  amp: {
    host: "amp",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  "kiro-cli": {
    host: "kiro-cli",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  muse: {
    host: "muse",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
  zed: {
    host: "zed",
    format: "json",
    matcher: "Bash|Grep",
    denyShape: "hookSpecificOutput",
    allow: "{}",
    timeout: 5000,
  },
};

const HOOK_HOST_ALIASES: Record<string, HookHost> = {
  agy: "antigravity",
  claude: "claude-code",
  gemini: "gemini-cli",
  "hermes-agent": "hermes",
  "zcode-cli": "zcode",
  kilo: "kilo-code",
  copilot: "github-copilot-cli",
  "copilot-cli": "github-copilot-cli",
  "github-copilot": "github-copilot-cli",
  kiro: "kiro-cli",
  roo: "roo-code",
  "cline-cli": "cline",
};

/** Resolves a host name or alias (case-insensitive) to a hook host. */
export function resolveHookHost(raw: string): HookHost | undefined {
  const name = raw.trim().toLowerCase();
  if (Object.hasOwn(CLIENT_HOOK_SUPPORT, name)) return name as HookHost;
  return HOOK_HOST_ALIASES[name];
}
