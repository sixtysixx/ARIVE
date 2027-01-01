import * as fs from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { LspClient } from "./client.js";

export interface LspServerSpec {
  command: string;
  args: string[];
  disabled?: boolean;
}

export interface LanguageSpec {
  languageId: string;
  extensions: string[];
  server?: LspServerSpec;
  fallbacks?: LspServerSpec[];
  rootMarkers: string[];
}

export function commandExists(cmd: string): boolean {
  if (!cmd.trim()) return false;
  const pathVar = process.env.PATH ?? "";
  // The bare name is always tried first, so appending Windows extensions is
  // harmless on Unix and required on Windows; no platform branch needed.
  const candidates = [cmd, `${cmd}.exe`, `${cmd}.cmd`, `${cmd}.bat`];
  return pathVar
    .split(path.delimiter)
    .some(
      (dir) =>
        dir.length > 0 &&
        candidates.some((name) => fs.existsSync(path.join(dir, name))),
    );
}


export const LANGUAGE_SPECS: { [language: string]: LanguageSpec } = {
  python: {
    languageId: "python",
    extensions: [".py"],
    server: { command: "pyright-langserver", args: ["--stdio"] },
    fallbacks: [
      { command: "uvx", args: ["--from", "pyright", "pyright-langserver", "--stdio"] },
      { command: "bunx", args: ["-p", "pyright", "pyright-langserver", "--stdio"] },
    ],
    rootMarkers: ["pyproject.toml", "setup.py", "requirements.txt", ".git"],
  },
  typescript: {
    languageId: "typescript",
    extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
    server: { command: "typescript-language-server", args: ["--stdio"] },
    fallbacks: [{ command: "bunx", args: ["typescript-language-server", "--stdio"] }],
    rootMarkers: ["package.json", "tsconfig.json", ".git"],
  },
  rust: {
    languageId: "rust",
    extensions: [".rs"],
    server: { command: "rust-analyzer", args: [] },
    rootMarkers: ["Cargo.toml", ".git"],
  },
  go: {
    languageId: "go",
    extensions: [".go"],
    server: { command: "gopls", args: [] },
    rootMarkers: ["go.mod", ".git"],
  },
  cpp: {
    languageId: "cpp",
    extensions: [".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".hh"],
    server: { command: "clangd", args: [] },
    fallbacks: [{ command: "uvx", args: ["clangd"] }],
    rootMarkers: ["compile_commands.json", "CMakeLists.txt", ".git"],
  },
  java: {
    languageId: "java",
    extensions: [".java"],
    server: { command: "jdtls", args: [] },
    rootMarkers: ["pom.xml", "build.gradle", ".git"],
  },
  csharp: {
    languageId: "csharp",
    extensions: [".cs"],
    server: { command: "csharp-ls", args: [] },
    rootMarkers: ["*.sln", "*.csproj", ".git"],
  },
  ruby: {
    languageId: "ruby",
    extensions: [".rb"],
    server: { command: "solargraph", args: ["start", "--stdio"] },
    rootMarkers: ["Gemfile", ".git"],
  },
  php: {
    languageId: "php",
    extensions: [".php"],
    server: { command: "intelephense", args: ["--stdio"] },
    fallbacks: [{ command: "bunx", args: ["intelephense", "--stdio"] }],
    rootMarkers: ["composer.json", ".git"],
  },
  kotlin: {
    languageId: "kotlin",
    extensions: [".kt", ".kts"],
    server: { command: "kotlin-language-server", args: [] },
    rootMarkers: ["build.gradle", "pom.xml", ".git"],
  },
  swift: {
    languageId: "swift",
    extensions: [".swift"],
    server: { command: "sourcekit-lsp", args: [] },
    rootMarkers: ["Package.swift", ".git"],
  },
  lua: {
    languageId: "lua",
    extensions: [".lua"],
    server: { command: "lua-language-server", args: [] },
    rootMarkers: [".luarc.json", ".git"],
  },
};

export function languageForPath(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  for (const [lang, spec] of Object.entries(LANGUAGE_SPECS)) {
    if (spec.extensions.includes(ext)) return lang;
  }
  return undefined;
}

export function resolveServerSpec(
  spec: LanguageSpec | undefined,
  exists: (cmd: string) => boolean = commandExists,
): LspServerSpec | undefined {
  if (!spec?.server) return undefined;
  if (exists(spec.server.command)) return spec.server;
  for (const fallback of spec.fallbacks ?? []) {
    if (exists(fallback.command)) return fallback;
  }
  return { ...spec.server, disabled: true };
}

export function serverSpecFor(
  language: string,
  exists: (cmd: string) => boolean = commandExists,
): LspServerSpec | undefined {
  const key = language.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const fromEnv =
    process.env[`ARIVE_LSP_OVERRIDE_${key}`] ?? process.env.ARIVE_LSP_OVERRIDE;
  if (fromEnv && fromEnv.trim()) {
    const parts = fromEnv.trim().split(/\s+/);
    const [command, ...args] = parts;
    if (command) return { command, args };
  }
  return resolveServerSpec(LANGUAGE_SPECS[language], exists);
}

function hasMarker(dir: string, marker: string): boolean {
  if (marker.includes("*")) {
    try {
      const prefix = marker.split("*")[0] ?? "";
      const suffix = marker.split("*").pop() ?? "";
      return fs
        .readdirSync(dir)
        .some((n) => n.startsWith(prefix) && n.endsWith(suffix));
    } catch {
      return false;
    }
  }
  return fs.existsSync(path.join(dir, marker));
}

export function projectRootFor(filePath: string, language?: string): string {
  const markers = language ? (LANGUAGE_SPECS[language]?.rootMarkers ?? []) : [];
  let dir =
    fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()
      ? path.resolve(filePath)
      : path.dirname(path.resolve(filePath));
  const fallback = dir;
  for (;;) {
    for (const marker of markers) {
      if (hasMarker(dir, marker)) return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return fallback;
    dir = parent;
  }
}

export interface LspSession {
  language: string;
  root: string;
  rootUri: string;
  client: LspClient;
  opened: Map<string, { version: number; text: string }>;
}

export class LspManager {
  private sessions = new Map<string, LspSession>();
  private starting = new Map<string, Promise<LspSession>>();
  private degraded = new Map<string, string>();
  /** Set once shutdownAll begins: deliberate exits must not record "degraded". */
  private shuttingDown = false;

  degradedReason(language: string, root: string): string | undefined {
    return this.degraded.get(`${language}:${root.toLowerCase()}`);
  }

  private key(language: string, root: string): string {
    return `${language}:${path.resolve(root).toLowerCase()}`;
  }

  async sessionFor(language: string, root: string): Promise<LspSession> {
    const key = this.key(language, root);
    const existing = this.sessions.get(key);
    if (existing && existing.client.isAlive()) return existing;
    if (existing) this.sessions.delete(key);
    const pending = this.starting.get(key);
    if (pending) return pending;
    const promise = this.start(language, path.resolve(root), key).finally(
      () => {
        this.starting.delete(key);
      },
    );
    this.starting.set(key, promise);
    return promise;
  }

  private async start(
    language: string,
    root: string,
    key: string,
  ): Promise<LspSession> {
    const spec = serverSpecFor(language);
    if (!spec) {
      throw new Error(
        `No LSP server configured for ${language}. Set ARIVE_LSP_OVERRIDE_${language.toUpperCase()} to a server command, or install the standard server.`,
      );
    }
    if (spec.disabled) {
      throw new Error(
        `LSP server for ${language} is disabled: '${spec.command}' is not installed and no uvx/bunx fallback is available. Install it or set ARIVE_LSP_OVERRIDE_${language.toUpperCase()}.`,
      );
    }
    const rootUri = pathToFileURL(root).href;
    const client = new LspClient(spec.command, spec.args, root);
    const session: LspSession = {
      language,
      root,
      rootUri,
      client,
      opened: new Map(),
    };
    client.onExit(() => {
      if (this.sessions.get(key) === session) this.sessions.delete(key);
      if (this.shuttingDown) return;
      this.degraded.set(
        key,
        `language server for ${language} at ${root} exited during this session${client.stderrText ? `: ${client.stderrText.trim().slice(-300)}` : ""}`,
      );
    });
    try {
      await client.initialize(rootUri);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const detail = client.stderrText.trim()
        ? ` Server output: ${client.stderrText.trim().slice(-300)}`
        : "";
      client.kill();
      const wrapped = new Error(
        `Failed to start LSP server '${spec.command} ${spec.args.join(" ")}' for ${language} at ${root}: ${message}.${detail}`,
      );
      this.degraded.set(key, wrapped.message);
      throw wrapped;
    }
    this.degraded.delete(key);
    this.sessions.set(key, session);
    return session;
  }

  async ensureOpen(session: LspSession, absFile: string): Promise<string> {
    const uri = pathToFileURL(absFile).href;
    const text = fs.readFileSync(absFile, "utf8");
    const prior = session.opened.get(uri);
    const spec = LANGUAGE_SPECS[session.language];
    if (!prior) {
      session.client.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: spec?.languageId ?? session.language,
          version: 1,
          text,
        },
      });
      session.opened.set(uri, { version: 1, text });
    } else if (prior.text !== text) {
      const version = prior.version + 1;
      session.client.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      session.opened.set(uri, { version, text });
    }
    // Give the server a beat to index; documentSymbol callers retry.
    await new Promise((resolve) => setTimeout(resolve, 25));
    return text;
  }

  notifyChanged(session: LspSession, absFile: string, text: string): void {
    const uri = pathToFileURL(absFile).href;
    const prior = session.opened.get(uri);
    if (!prior) {
      // Never opened yet (e.g. the file was written before any tool call):
      // tell the server about it instead of silently leaving stale state.
      const spec = LANGUAGE_SPECS[session.language];
      session.client.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: spec?.languageId ?? session.language,
          version: 1,
          text,
        },
      });
      session.opened.set(uri, { version: 1, text });
      return;
    }
    const version = prior.version + 1;
    session.client.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
    session.opened.set(uri, { version, text });
  }

  async shutdownAll(): Promise<void> {
    this.shuttingDown = true;
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(all.map((s) => s.client.shutdownAndExit()));
  }
}

export const lspManager = new LspManager();
