import {
  errorResult,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requireString,
  textResult,
  type LocalTool,
} from "../../core/results.js";
import { workspaceCache } from "./cache.js";
import {
  configuredMaxOutputBytes,
  DEFAULT_BATCH_MAX_BYTES,
  DEFAULT_RUN_MAX_BYTES,
  formatCappedRun,
} from "./output.js";
import { shSessions } from "./session.js";
import { runBatch, runShellCommand, type BatchJob } from "./shell.js";

export function shutdownShTools(): void {
  shSessions.killAll();
  workspaceCache.closeWatchers();
}

export function createShTools(): LocalTool[] {
  const rootEnv = process.env.ARIVE_SH_ROOT ?? process.env.FASTSH_ROOT;
  const runCapDefault = configuredMaxOutputBytes(DEFAULT_RUN_MAX_BYTES);
  const batchCapDefault = configuredMaxOutputBytes(DEFAULT_BATCH_MAX_BYTES);

  return [
    {
      name: "sh_run",
      description:
        "[SH] Run one POSIX/bash command; not for symbols—use LSP tools.",
      canonicalDescription:
        "[SH] Run one POSIX/bash command in-process (cached) or isolated external process. Prefer over spawning PowerShell/Bash. Do NOT use for symbol lookup/refactors — use LSP tools.",
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          cmd: {
            type: "string",
            description:
              "POSIX/bash command string (supports &&, ||, |, redirects, /c/... or C:\\... paths).",
          },
          cwd: { type: "string", description: "Optional working directory." },
          timeout_ms: {
            type: "integer",
            description:
              "Optional timeout in milliseconds (default 30000). No upper bound; combine with background_on_timeout to watch commands that exceed it.",
          },
          background_on_timeout: {
            type: "boolean",
            description:
              "When the timeout fires, keep the process running in a background session and return its id instead of killing it (single commands only; default false).",
          },
          compact: {
            type: "boolean",
            description:
              "Fold repetitive build/test chatter while keeping all errors (default false).",
          },
          max_output_bytes: {
            type: "integer",
            description:
              "Max response bytes before head+tail spill to temp file (default 16384; 0 disables).",
          },
        },
        required: ["cmd"],
      },
      suggest: {
        useWhen:
          "run a shell command or cached web fetch (`fetch <url>`) in-process without spawning PowerShell/Bash",
      },
      handler: async (args) => {
        try {
          const cmd = requireString(args, "cmd", "sh_run");
          const cwd = optionalString(args, "cwd");
          const timeoutMs = optionalNumber(args, "timeout_ms") ?? 30_000;
          const backgroundOnTimeout =
            optionalBoolean(args, "background_on_timeout") ?? false;
          const compact = optionalBoolean(args, "compact") ?? false;
          const cap = optionalNumber(args, "max_output_bytes") ?? runCapDefault;
          const out = await runShellCommand(
            cmd,
            cwd,
            timeoutMs,
            rootEnv,
            undefined,
            undefined,
            backgroundOnTimeout,
          );
          if (out.backgroundedAs) {
            return textResult(
              `Command exceeded timeout_ms and is still running in background session ${out.backgroundedAs}. Watch it with sh_session action=read id=${out.backgroundedAs} wait_for=<regex|port:N>; stop it with action=kill. Partial output:\n${formatCappedRun(out, cap, compact)}`,
            );
          }
          const formatted = formatCappedRun(out, cap, compact);
          return out.exitCode === 0 && !out.timedOut
            ? { content: [{ type: "text", text: formatted }] }
            : { content: [{ type: "text", text: formatted }], isError: true };
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: "sh_run_batch",
      description:
        "[SH] Run commands in parallel/DAG in one call; use for 2+ checks.",
      canonicalDescription:
        "[SH] Run N commands in parallel or DAG `after` order ($OUT_<id>/$FILE_<id>), one compact call. Use for 2+ independent checks instead of sequential calls.",
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          cmds: {
            type: "array",
            items: { type: "string" },
            description: "Shorthand command strings sharing top-level cwd.",
          },
          jobs: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                cmd: { type: "string" },
                cwd: { type: "string" },
                timeout_ms: { type: "integer" },
                after: { type: "array", items: { type: "string" } },
                after_any: { type: "array", items: { type: "string" } },
              },
              required: ["cmd"],
            },
            description:
              "Detailed job objects supporting per-job cwd and DAG dependencies.",
          },
          cwd: {
            type: "string",
            description: "Default working directory for all jobs.",
          },
          timeout_ms: {
            type: "integer",
            description: "Default per-job timeout in milliseconds.",
          },
          max_concurrency: {
            type: "integer",
            description: "Max parallel workers (default CPU count, max 32).",
          },
          max_output_bytes: {
            type: "integer",
            description:
              "Total batch response byte cap (default 8800; 0 disables).",
          },
          compact: {
            type: "boolean",
            description: "Fold repetitive chatter per job (default false).",
          },
          fail_fast: {
            type: "boolean",
            description:
              "Cancel unstarted jobs on first failure (default false).",
          },
        },
      },
      suggest: {
        useWhen:
          "run multiple shell commands or DAG steps in parallel within one compact call",
      },
      handler: async (args) => {
        try {
          const defaultCwd = optionalString(args, "cwd");
          const defaultTimeoutMs = optionalNumber(args, "timeout_ms");
          const maxConcurrency = optionalNumber(args, "max_concurrency");
          const maxOutputBytes =
            optionalNumber(args, "max_output_bytes") ?? batchCapDefault;
          const compact = optionalBoolean(args, "compact") ?? false;
          const failFast = optionalBoolean(args, "fail_fast") ?? false;

          const jobs: BatchJob[] = [];
          if (Array.isArray(args.cmds)) {
            for (const c of args.cmds) {
              if (typeof c === "string" && c.trim()) jobs.push({ cmd: c });
            }
          }
          if (Array.isArray(args.jobs)) {
            for (const raw of args.jobs) {
              if (!raw || typeof raw !== "object") continue;
              const j = raw as Record<string, unknown>;
              if (typeof j.cmd !== "string" || !j.cmd.trim()) continue;
              jobs.push({
                id: typeof j.id === "string" ? j.id : undefined,
                cmd: j.cmd,
                cwd: typeof j.cwd === "string" ? j.cwd : undefined,
                timeoutMs:
                  typeof j.timeout_ms === "number" ? j.timeout_ms : undefined,
                after: Array.isArray(j.after)
                  ? j.after.filter((x): x is string => typeof x === "string")
                  : undefined,
                afterAny: Array.isArray(j.after_any)
                  ? j.after_any.filter(
                      (x): x is string => typeof x === "string",
                    )
                  : undefined,
              });
            }
          }
          if (jobs.length === 0) {
            return errorResult(
              "sh_run_batch requires a non-empty `cmds` or `jobs` array.",
            );
          }
          const res = await runBatch(jobs, {
            defaultCwd,
            defaultTimeoutMs,
            maxConcurrency,
            maxOutputBytes,
            compact,
            failFast,
            root: rootEnv,
          });
          return res.allFailed
            ? { content: [{ type: "text", text: res.text }], isError: true }
            : { content: [{ type: "text", text: res.text }] };
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: "sh_session",
      description:
        "[SH] Manage background sessions: start/read/write/kill/list; wait_for.",
      canonicalDescription:
        "[SH] Manage background servers/watchers/REPLs (start/read/write/kill/list) with wait_for regex or port readiness.",
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      suggest: {
        useWhen:
          "start/read/write/kill background servers, watchers, or REPLs with wait_for readiness",
      },
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["start", "read", "write", "kill", "list"],
          },
          id: { type: "string", description: "Session ID returned by start." },
          cmd: {
            type: "string",
            description: "Command to launch (for start).",
          },
          cwd: {
            type: "string",
            description: "Working directory (for start).",
          },
          input: { type: "string", description: "Stdin payload (for write)." },
          wait_ms: {
            type: "integer",
            description: "Optional wait ms on read/write.",
          },
          wait_for: {
            type: "string",
            description: "Readiness regex or `port:<N>` probe.",
          },
          timeout_ms: {
            type: "integer",
            description:
              "Wait_for timeout ms (default 10000). Capped by ARIVE_SH_MAX_WAIT_MS (default cap 120000).",
          },
        },
        required: ["action"],
      },
      handler: async (args) => {
        try {
          const action = requireString(args, "action", "sh_session");
          const id = optionalString(args, "id");
          const waitMs = optionalNumber(args, "wait_ms");
          const waitFor = optionalString(args, "wait_for");
          const timeoutMs = optionalNumber(args, "timeout_ms");
          if (action === "start") {
            const cmd = requireString(args, "cmd", "sh_session");
            const cwd = optionalString(args, "cwd");
            return textResult(
              await shSessions.start({
                cmd,
                cwd,
                root: rootEnv,
                waitFor,
                timeoutMs,
              }),
            );
          }
          if (action === "read") {
            if (!id) return errorResult("sh_session read requires `id`.");
            return textResult(
              await shSessions.read(id, waitMs, waitFor, timeoutMs),
            );
          }
          if (action === "write") {
            if (!id) return errorResult("sh_session write requires `id`.");
            const input = requireString(args, "input", "sh_session");
            return textResult(
              await shSessions.write(id, input, waitMs, waitFor, timeoutMs),
            );
          }
          if (action === "kill") {
            if (!id) return errorResult("sh_session kill requires `id`.");
            return textResult(shSessions.kill(id));
          }
          if (action === "list") {
            return textResult(shSessions.list());
          }
          return errorResult(
            `Unknown sh_session action '${action}' (expected start, read, write, kill, or list).`,
          );
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
  ];
}
