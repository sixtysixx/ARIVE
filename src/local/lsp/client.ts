import { spawn, type ChildProcess } from "child_process";
import type { LspDiagnostic, LspInitializeResult } from "./types.js";

interface RpcMessage {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class LspClient {
  private proc: ChildProcess;
  private pending = new Map<number | string, Pending>();
  private nextId = 1;
  private buffer = Buffer.alloc(0);
  private dead = false;
  private exitListeners: (() => void)[] = [];
  stderrText = "";
  diagnosticsByUri = new Map<string, LspDiagnostic[]>();
  /** URIs the server has actually answered for — distinct from "published empty". */
  private diagnosticReceived = new Set<string>();
  serverCapabilities: { [key: string]: unknown } = {};

  constructor(command: string, args: string[], cwd: string) {
    const needsShell =
      process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
    this.proc = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      shell: needsShell,
      windowsHide: true,
    });
    this.proc.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
    this.proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderrText = (this.stderrText + chunk.toString()).slice(-4000);
    });
    const onExit = () => {
      if (this.dead) return;
      this.dead = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("language server exited"));
      }
      this.pending.clear();
      for (const fn of this.exitListeners) fn();
    };
    this.proc.on("exit", onExit);
    this.proc.on("error", onExit);
  }

  onExit(fn: () => void): void {
    this.exitListeners.push(fn);
  }

  /** True once the server has published (or been asked for) diagnostics for this URI. */
  isDiagnosticsReceived(uri: string): boolean {
    return this.diagnosticReceived.has(uri);
  }

  isAlive(): boolean {
    return !this.dead && this.proc.exitCode === null && !this.proc.killed;
  }

  private write(payload: string): void {
    if (!this.proc.stdin) throw new Error("language server stdin unavailable");
    this.proc.stdin.write(
      `Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`,
    );
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = this.buffer.subarray(0, headerEnd).toString("utf8");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(match[1]);
      const total = headerEnd + 4 + len;
      if (this.buffer.length < total) return;
      const body = this.buffer.subarray(headerEnd + 4, total).toString("utf8");
      this.buffer = this.buffer.subarray(total);
      try {
        this.handle(JSON.parse(body) as RpcMessage);
      } catch {
        // ignore malformed frames
      }
    }
  }

  private handle(msg: RpcMessage): void {
    if (msg.method && msg.id !== undefined) {
      const result =
        msg.method === "workspace/applyEdit" ? { applied: false } : null;
      this.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error)
        entry.reject(
          new Error(`LSP error ${msg.error.code}: ${msg.error.message}`),
        );
      else entry.resolve(msg.result);
      return;
    }
    if (msg.method === "textDocument/publishDiagnostics") {
      const params = msg.params as {
        uri?: string;
        diagnostics?: LspDiagnostic[];
      };
      if (params.uri) {
        this.diagnosticsByUri.set(params.uri, params.diagnostics ?? []);
        this.diagnosticReceived.add(params.uri);
      }
    }
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = 30000,
  ): Promise<T> {
    if (!this.isAlive())
      return Promise.reject(new Error("language server is not running"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(`LSP request timed out after ${timeoutMs}ms: ${method}`),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      try {
        this.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.isAlive()) return;
    try {
      this.write(JSON.stringify({ jsonrpc: "2.0", method, params }));
    } catch {
      // dead server will be pruned by the exit handler
    }
  }

  async initialize(rootUri: string): Promise<LspInitializeResult> {
    const result = await this.request<LspInitializeResult>(
      "initialize",
      {
        processId: null,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: "project" }],
        capabilities: {
          textDocument: {
            publishDiagnostics: { relatedInformation: true },
            synchronization: { didOpen: true, didChange: true, didClose: true },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            references: { dynamicRegistration: false },
            rename: { prepareSupport: true },
            diagnostic: { dynamicRegistration: false },
          },
          workspace: {
            symbol: { dynamicRegistration: false },
            applyEdit: true,
            workspaceFolders: true,
            configuration: true,
          },
          window: { workDoneProgress: false },
        },
      },
      60000,
    );
    this.serverCapabilities = result.capabilities ?? {};
    this.notify("initialized", {});
    return result;
  }

  async shutdownAndExit(): Promise<void> {
    try {
      if (this.isAlive()) {
        await this.request("shutdown", undefined, 5000).catch(() => undefined);
        this.notify("exit");
      }
    } finally {
      try {
        this.proc.kill();
      } catch {
        // already gone
      }
    }
  }

  kill(): void {
    try {
      this.proc.kill();
    } catch {
      // already gone
    }
  }
}
