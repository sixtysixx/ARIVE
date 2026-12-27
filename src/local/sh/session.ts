import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import { resolvePathScoped, resolveRootDir } from "./builtins.js";

interface ManagedSession {
  id: string;
  proc: ChildProcess;
  buf: string;
  exited: boolean;
  exitCode: number | null;
}

const MAX_BUF_CHARS = 512 * 1024;
const TRUNCATION_MARKER = "[...earlier output truncated...]";

/** Safety cap on wait_for timeouts; ARIVE_SH_MAX_WAIT_MS overrides it. */
export function waitTimeoutCapMs(): number {
  const raw = process.env.ARIVE_SH_MAX_WAIT_MS?.trim();
  if (!raw) return 120_000;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120_000;
}

function parseWaitFor(
  spec: string,
): { kind: "port"; port: number } | { kind: "regex"; re: RegExp } {
  const portMatch = /^port:(\d+)$/i.exec(spec.trim());
  if (portMatch) {
    const port = Number(portMatch[1]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`invalid wait_for port '${spec}'`);
    }
    return { kind: "port", port };
  }
  try {
    return { kind: "regex", re: new RegExp(spec) };
  } catch (err) {
    throw new Error(
      `invalid wait_for regex '${spec}': ${(err as Error).message}`,
    );
  }
}

async function probePort(port: number): Promise<boolean> {
  for (const host of ["127.0.0.1", "::1"]) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ port, host });
      sock.once("connect", () => {
        sock.destroy();
        resolve(true);
      });
      sock.once("error", () => {
        sock.destroy();
        resolve(false);
      });
    });
    if (ok) return true;
  }
  return false;
}

export class ShSessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private nextId = 1;

  async start(opts: {
    cmd: string;
    cwd?: string;
    root?: string;
    waitFor?: string;
    timeoutMs?: number;
  }): Promise<string> {
    const root = opts.root ? resolveRootDir(opts.root) : undefined;
    const cwd = opts.cwd
      ? resolvePathScoped(process.cwd(), opts.cwd, root, "read")
      : (root ?? process.cwd());
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new Error(`session cwd is not an existing directory: ${cwd}`);
    }
    const waitSpec = opts.waitFor ? parseWaitFor(opts.waitFor) : undefined;
    const proc = spawn(opts.cmd, [], {
      cwd,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: "0" },
    });
    const id = this.track(proc);
    const sess = this.sessions.get(id)!;

    if (waitSpec) {
      await this.waitUntil(
        sess,
        waitSpec,
        Math.min(waitTimeoutCapMs(), opts.timeoutMs ?? 10_000),
      );
    } else {
      await new Promise((r) => setTimeout(r, 80));
    }

    const out = this.drain(sess);
    return `session ${id} started (pid ${proc.pid ?? "?"})${out ? `\n${out}` : ""}`;
  }

  async read(
    id: string,
    waitMs?: number,
    waitFor?: string,
    timeoutMs?: number,
  ): Promise<string> {
    const sess = this.sessions.get(id);
    if (!sess) throw new Error(`unknown session '${id}'`);
    if (waitFor) {
      await this.waitUntil(
        sess,
        parseWaitFor(waitFor),
        Math.min(waitTimeoutCapMs(), timeoutMs ?? 10_000),
      );
    } else if (!sess.buf && waitMs && waitMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(10_000, waitMs)));
    }
    const out = this.drain(sess);
    const status = sess.exited ? `[exited ${sess.exitCode}]` : "[running]";
    return out ? `${out}\n${status}` : status;
  }

  async write(
    id: string,
    input: string,
    waitMs?: number,
    waitFor?: string,
    timeoutMs?: number,
  ): Promise<string> {
    const sess = this.sessions.get(id);
    if (!sess) throw new Error(`unknown session '${id}'`);
    if (sess.exited)
      throw new Error(`session '${id}' has already exited (${sess.exitCode})`);
    sess.proc.stdin?.write(input);
    return this.read(id, waitMs ?? 80, waitFor, timeoutMs);
  }

  kill(id: string): string {
    const sess = this.sessions.get(id);
    if (!sess) throw new Error(`unknown session '${id}'`);
    try {
      sess.proc.stdout?.destroy();
      sess.proc.stderr?.destroy();
      sess.proc.stdin?.destroy();
      sess.proc.kill("SIGKILL");
    } catch {
      // already dead
    }
    this.sessions.delete(id);
    return `session ${id} terminated`;
  }

  killAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.kill(id);
    }
  }

  list(): string {
    if (this.sessions.size === 0) return "no active sessions";
    return [...this.sessions.values()]
      .map(
        (s) =>
          `${s.id}  ${s.exited ? `exited ${s.exitCode}` : "running"}  pid ${s.proc.pid ?? "?"}  buf ${s.buf.length} chars`,
      )
      .join("\n");
  }

  /** Registers an already-spawned child as a managed session and returns its id. */
  adopt(proc: ChildProcess): string {
    return this.track(proc);
  }

  private track(proc: ChildProcess): string {
    const id = `sh-${this.nextId++}`;
    const sess: ManagedSession = {
      id,
      proc,
      buf: "",
      exited: false,
      exitCode: null,
    };
    const append = (chunk: Buffer) => {
      sess.buf += chunk.toString("utf8");
      if (sess.buf.length > MAX_BUF_CHARS) {
        // Reserve room for the marker so repeated overflow can't stack markers.
        sess.buf = `${TRUNCATION_MARKER}\n${sess.buf.slice(
          -(MAX_BUF_CHARS - TRUNCATION_MARKER.length - 1),
        )}`;
      }
    };
    proc.stdout?.on("data", append);
    proc.stderr?.on("data", append);
    proc.on("exit", (code) => {
      sess.exited = true;
      sess.exitCode = code ?? 1;
    });
    this.sessions.set(id, sess);
    return id;
  }

  private drain(sess: ManagedSession): string {
    const out = sess.buf;
    sess.buf = "";
    return out.replace(/\n$/, "");
  }

  private async waitUntil(
    sess: ManagedSession,
    spec: ReturnType<typeof parseWaitFor>,
    timeoutMs: number,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    // Back off on long waits so a multi-minute readiness check doesn't poll at 50ms.
    const pollMs = Math.min(250, Math.max(50, Math.floor(timeoutMs / 20)));
    while (Date.now() < deadline) {
      if (spec.kind === "regex" && spec.re.test(sess.buf)) return;
      if (spec.kind === "port" && (await probePort(spec.port))) return;
      if (sess.exited) {
        throw new Error(
          `session ${sess.id} exited (${sess.exitCode}) before wait_for matched`,
        );
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    throw new Error(
      `timed out after ${timeoutMs}ms waiting for readiness on session ${sess.id} — the session keeps running; poll it with sh_session read id=${sess.id} or discover it with action=list`,
    );
  }
}

export const shSessions = new ShSessionManager();
