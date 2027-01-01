import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import {
  LANGUAGE_SPECS,
  commandExists,
  languageForPath,
  resolveServerSpec,
  serverSpecFor,
  type LanguageSpec,
} from "../local/lsp/manager.js";
import { walkSourceFiles } from "../local/lsp/tools.js";

export interface LspCommandResult {
  code: number;
  output: string;
}

/** Injectable side effects so doctor/install logic stays unit-testable. */
export interface LspCliDeps {
  commandExists: (cmd: string) => boolean;
  run: (cmd: string) => LspCommandResult;
  detectProjectLanguages: (root: string) => string[];
  cwd: () => string;
}

/**
 * Automatic install strategies, keyed by language, for the servers that have a
 * reliable cross-platform command. Languages absent here fall back to a manual
 * hint instead of guessing.
 */
const INSTALL_STRATEGIES: { [lang: string]: string } = {
  typescript: "bun add -g typescript-language-server typescript",
  python: "uv tool install pyright",
  php: "bun add -g intelephense",
  cpp: "uv tool install clangd",
  go: "go install golang.org/x/tools/gopls@latest",
  rust: "rustup component add rust-analyzer",
};

/** Human guidance for servers we will not install automatically. */
const MANUAL_HINTS: { [lang: string]: string } = {
  java: "install jdtls (see https://projects.eclipse.org/projects/eclipse.jdt.ls)",
  csharp: "install csharp-ls via `dotnet tool install -g csharp-ls`",
  ruby: "install solargraph via `gem install solargraph`",
  kotlin:
    "install kotlin-language-server (see https://github.com/fwcd/kotlin-language-server)",
  swift: "install sourcekit-lsp (bundled with the Swift toolchain)",
  lua: "install lua-language-server (see https://github.com/LuaLS/lua-language-server)",
};

function tail(text: string, max = 200): string {
  const trimmed = text.trim();
  if (!trimmed) return "(no output)";
  return trimmed.length > max ? `…${trimmed.slice(-max)}` : trimmed;
}

export const checkCommandExists = commandExists;

/** Pure normalization of a spawn result; separated so null handling is testable. */
export function normalizeSpawnResult(res: {
  status: number | null;
  stdout: string | null;
  stderr: string | null;
}): LspCommandResult {
  return {
    code: res.status ?? 1,
    output: `${res.stdout ?? ""}\n${res.stderr ?? ""}`,
  };
}

export function runInstallCommand(cmd: string): LspCommandResult {
  const res = spawnSync(cmd, {
    shell: true,
    encoding: "utf8",
    timeout: 600_000,
  });
  return normalizeSpawnResult(res);
}

export function detectProjectLanguages(root: string): string[] {
  const found = new Set<string>();
  for (const file of walkSourceFiles(root)) {
    const lang = languageForPath(file);
    if (lang) found.add(lang);
  }
  return [...found];
}

export const defaultLspCliDeps: LspCliDeps = {
  commandExists: checkCommandExists,
  run: runInstallCommand,
  detectProjectLanguages,
  cwd: () => process.cwd(),
};

function resolveTargetLanguages(
  deps: LspCliDeps,
  opts: { languages?: string[]; all?: boolean },
): string[] {
  if (opts.all) return Object.keys(LANGUAGE_SPECS);
  if (opts.languages && opts.languages.length > 0) return opts.languages;
  return deps.detectProjectLanguages(deps.cwd());
}

/**
 * Reports, per supported language, whether its LSP server binary is on PATH.
 * Read-only. `specs` is injectable so edge cases (a language with no server)
 * stay covered.
 */
export function runLspDoctor(
  deps: LspCliDeps,
  specs: { [lang: string]: LanguageSpec } = LANGUAGE_SPECS,
): string {
  const lines = ["arive lsp doctor", "================", ""];
  let available = 0;
  for (const [lang, spec] of Object.entries(specs)) {
    const resolved = resolveServerSpec(spec, deps.commandExists);
    const ok = resolved !== undefined && !resolved.disabled;
    const command = resolved?.command ?? "(no server configured)";
    const suffix = resolved?.disabled ? " (disabled)" : "";
    if (ok) available += 1;
    lines.push(`  ${ok ? "✓" : "✗"} ${lang.padEnd(12)} ${command}${suffix}`);
  }
  lines.push("");
  lines.push(
    `${available}/${Object.keys(specs).length} language servers available.`,
  );
  lines.push("Run `arive lsp install` to install missing servers.");
  return lines.join("\n");
}

/**
 * Installs missing LSP servers for the target languages. Targets resolve as:
 * explicit `--all` > explicit language args > the current project's detected
 * languages. Languages without an automatic strategy get a manual hint instead.
 */
export function runLspInstall(
  deps: LspCliDeps,
  opts: { languages?: string[]; all?: boolean } = {},
): string {
  const target = resolveTargetLanguages(deps, opts);
  const lines = ["arive lsp install", "================", ""];
  if (target.length === 0) {
    lines.push(
      "No languages to install: none detected in the project. Pass language names or --all.",
    );
    return lines.join("\n");
  }
  for (const lang of target) {
    const spec = serverSpecFor(lang, deps.commandExists);
    if (!spec) {
      lines.push(`  ✗ ${lang}: no LSP server configured.`);
      continue;
    }
    if (!spec.disabled && deps.commandExists(spec.command)) {
      lines.push(`  ✓ ${lang}: already installed (${spec.command}).`);
      continue;
    }
    const strategy = INSTALL_STRATEGIES[lang];
    if (!strategy) {
      lines.push(
        `  ! ${lang}: manual install required — ${MANUAL_HINTS[lang] ?? "see the language server docs"}.`,
      );
      continue;
    }
    const result = deps.run(strategy);
    if (result.code === 0) {
      lines.push(`  ✓ ${lang}: installed via \`${strategy}\`.`);
    } else {
      lines.push(
        `  ✗ ${lang}: install failed (exit ${result.code}): ${tail(result.output)}`,
      );
    }
  }
  return lines.join("\n");
}
