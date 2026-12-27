import { spawn, type ChildProcess } from "node:child_process";

export const ORPHAN_PIPE_DRAIN_MS = 150;

export interface ExternalRunOptions {
  cwd: string;
  timeoutMs?: number;
  stdin?: string;
  env?: Record<string, string>;
  orphanDrainMs?: number;
  /** Watcher invoked at the deadline: return a session id to background the child instead of killing it; null/omit falls back to SIGKILL. */
  onTimeout?: (child: ChildProcess) => string | null;
}

export interface ExternalRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  reapedHelpers: number;
  timedOut: boolean;
  /** Set when onTimeout adopted the child into a background session. */
  backgroundedAs?: string;
}

/**
 * Runs an external executable without a shell wrapper.
 * Once the direct child exits, if an orphaned grandchild keeps stdout/stderr
 * pipes open, streams are drained for a short grace window (default 150ms) and
 * released so the caller never stalls for 25-60s waiting on pipe EOF.
 */
export function runExternalProcess(
  command: string,
  args: string[],
  options: ExternalRunOptions,
  spawnFn: typeof spawn = spawn,
): Promise<ExternalRunResult> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const orphanDrainMs = options.orphanDrainMs ?? ORPHAN_PIPE_DRAIN_MS;

  return new Promise((resolve) => {
    const child = spawnFn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}), FORCE_COLOR: "0" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let exited = false;
    let exitCode = 0;
    let timedOut = false;
    let reapedHelpers = 0;
    let orphanTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      clearTimeout(orphanTimer);
      try {
        child.stdout?.destroy();
        child.stderr?.destroy();
      } catch {
        // ignore
      }
      resolve({
        stdout,
        stderr,
        exitCode: code,
        reapedHelpers,
        timedOut,
      });
    };

    const deadlineTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      let adopted: string | null = null;
      if (options.onTimeout) {
        try {
          adopted = options.onTimeout(child);
        } catch {
          // A throwing watcher must not leave the promise unsettled or crash the process.
          adopted = null;
        }
      }
      if (adopted) {
        settled = true;
        clearTimeout(orphanTimer);
        resolve({
          stdout,
          stderr,
          exitCode: 0,
          reapedHelpers: 0,
          timedOut: true,
          backgroundedAs: adopted,
        });
        return;
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(124);
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.stdin?.on("error", () => {});

    if (options.stdin !== undefined) {
      child.stdin?.end(options.stdin, "utf8");
    } else {
      child.stdin?.end();
    }

    child.on("error", (err) => {
      stderr += `${stderr ? "\n" : ""}spawn error (${command}): ${err.message}`;
      finish(127);
    });

    child.on("exit", (code) => {
      exited = true;
      exitCode = code ?? 1;
      // If pipes are already closed or close within orphanDrainMs, 'close' wins.
      // Otherwise an orphaned child kept stdout/stderr open — close pipes cleanly.
      orphanTimer = setTimeout(() => {
        if (settled) return;
        reapedHelpers = 1;
        finish(exitCode);
      }, orphanDrainMs);
    });

    child.on("close", (code) => {
      const finalCode = exited ? exitCode : (code ?? 1);
      finish(finalCode);
    });
  });
}
