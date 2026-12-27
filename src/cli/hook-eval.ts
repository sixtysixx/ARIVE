import { checkClientPolicy } from "../core/client-policy.js";
import { CLIENT_HOOK_SUPPORT, type HookHost } from "../core/hook-host.js";

export interface HookOutput {
  decision?: string;
  action?: string;
  reason?: string;
  message?: string;
  hookSpecificOutput?: {
    permissionDecision?: string;
    permissionDecisionReason?: string;
  };
}

/** Parses a hook result for interactive output; malformed JSON yields undefined. */
export function parseHookOutput(raw: string): HookOutput | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    return parsed as HookOutput;
  } catch {
    return undefined;
  }
}

export function evaluatePreToolUseHook(
  host: HookHost,
  stdinJson: string,
): string {
  const policy = checkClientPolicy(host);
  const support = CLIENT_HOOK_SUPPORT[host];
  const allow = support.allow;
  if (!policy.enforced) return allow;
  if (!stdinJson.trim()) return allow;

  let val: Record<string, unknown>;
  try {
    const parsed = JSON.parse(stdinJson) as unknown;
    if (!parsed || typeof parsed !== "object") return allow;
    val = parsed as Record<string, unknown>;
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
  if (support.denyShape === "decision") {
    return JSON.stringify({ decision: "deny", reason: denyReason });
  }
  if (support.denyShape === "action") {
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
