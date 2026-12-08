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
        "[SH] Run a single POSIX/bash command in-process (rg, grep, fd, find, ls, cat, head, tail, wc, sort, uniq, sed, diff, cut, tr, awk, jq, xargs, tee, nl, stat, du, outline, slice, fetch, mkdir, rm, cp, mv, compact) with a 64 MB file cache, or an isolated external process with 150ms orphan-pipe closing. Prefer this over spawning PowerShell/Bash shells on Windows; do NOT use it instead of LSP symbol tools (find_symbol, find_referencing_symbols, rename_symbol) for code symbol lookup or refactors.",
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
            description: "Optional timeout in milliseconds (default 30000).",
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
      handler: async (args) => {
        try {
          const cmd = requireString(args, "cmd", "sh_run");
          const cwd = optionalString(args, "cwd");
          const timeoutMs = optionalNumber(args, "timeout_ms") ?? 30_000;
          const compact = optionalBoolean(args, "compact") ?? false;
          const cap = optionalNumber(args, "max_output_bytes") ?? runCapDefault;
          const out = await runShellCommand(cmd, cwd, timeoutMs, rootEnv);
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
        "[SH] Run N shell commands in parallel (or DAG `after` order using $OUT_<id> / $FILE_<id>) in one call with a compact total output budget (default 8800 B). Use this when running 2+ independent checks, searches, or web fetches instead of sequential shell calls.",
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
        "[SH] Manage long-running background servers, watchers, or REPL sessions (`start`, `read`, `write`, `kill`) with optional `wait_for` regex or `port:<N>` readiness check.",
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["start", "read", "write", "kill"] },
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
            description: "Max wait_for timeout ms (default 10000, max 30000).",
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
          return errorResult(
            `Unknown sh_session action '${action}' (expected start, read, write, kill).`,
          );
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    },
  ];
}
