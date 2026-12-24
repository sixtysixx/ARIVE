import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  runCommand,
  type ExecOptions,
  type ExecResult,
} from "../../core/exec.js";
import { errorMessage } from "../../core/log.js";
import {
  errorResult,
  optionalString,
  requireString,
  textResult,
  type LocalTool,
} from "../../core/results.js";

export interface VerifyDeps {
  run?: (
    command: string,
    args: string[],
    options?: ExecOptions,
  ) => Promise<ExecResult>;
  env?: Record<string, string | undefined>;
  now?: () => number;
}

const MAX_OUTPUT_BYTES = 512_000;
const STATUS_MAX_OUTPUT_BYTES = 64_000;
const LEAN_INSTALL = "https://lean-lang.org/install/";

function resolveBin(
  env: Record<string, string | undefined>,
  key: string,
  fallback: string,
): string {
  const value = env[key]?.trim();
  return value ? value : fallback;
}

function resolveTimeout(raw: unknown, fallback: number, max: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("timeout_ms must be a positive number.");
  }
  return Math.min(max, Math.max(1_000, Math.floor(value)));
}

function firstLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed;
  }
  return "";
}

function findLakeRoot(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  for (;;) {
    if (
      fs.existsSync(path.join(current, "lakefile.lean")) ||
      fs.existsSync(path.join(current, "lakefile.toml"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function parseImports(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error("imports must be an array of strings.");
  }
  const result: string[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error("imports must be an array of strings.");
    }
    result.push(item.trim());
  }
  return result;
}

function buildStatementSource(statement: string, imports: string[]): string {
  const declaration = /^(theorem|lemma|example)\b/.test(statement);
  const hasProof = statement.includes(":=");
  const checked = declaration
    ? hasProof
      ? statement
      : `${statement} := by sorry`
    : `example : ${statement} := by sorry`;
  const importLines = imports.map((name) => `import ${name}`);
  return [
    ...importLines,
    ...(importLines.length > 0 ? [""] : []),
    checked,
    "",
  ].join("\n");
}

function sanitizePackageName(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_]/g, "_");
  if (cleaned === "") return "LeanTests";
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function createVerifyTools(deps: VerifyDeps = {}): LocalTool[] {
  const run = deps.run ?? runCommand;
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const leanBin = resolveBin(env, "ARIVE_LEAN_BIN", "lean");
  const lakeBin = resolveBin(env, "ARIVE_LAKE_BIN", "lake");

  return [
    {
      name: "verify_status",
      description: "[VERIFY] Check Lean and Lake toolchains.",
      canonicalDescription:
        "[VERIFY] Report whether lean and lake are on PATH (or configured via ARIVE_*_BIN), with versions and install links.",
      inputSchema: {
        type: "object",
        properties: {},
      },
      suggest: {
        useWhen: "check Lean and Lake toolchain availability and versions",
        next: ["verify_init", "verify_lean"],
      },
      handler: async () => {
        const specs = [
          {
            name: "lean",
            binary: leanBin,
            args: ["--version"],
            install: LEAN_INSTALL,
          },
          {
            name: "lake",
            binary: lakeBin,
            args: ["--version"],
            install: LEAN_INSTALL,
          },
        ];
        const settled = await Promise.allSettled(
          specs.map(async (spec) => {
            const result = await run(spec.binary, spec.args, {
              timeoutMs: 5_000,
              maxBytes: STATUS_MAX_OUTPUT_BYTES,
            });
            const available = result.outcome === "exited" && result.code === 0;
            const version = available
              ? firstLine(result.stdout) || firstLine(result.stderr)
              : "";
            const error = available
              ? undefined
              : firstLine(result.stderr) ||
                firstLine(result.stdout) ||
                (result.outcome === "exited"
                  ? "exit code " + result.code
                  : result.outcome);
            return {
              name: spec.name,
              binary: spec.binary,
              available,
              version,
              install: spec.install,
              ...(error !== undefined ? { error } : {}),
            };
          }),
        );
        const tools = settled.map((outcome, index) => {
          if (outcome.status === "fulfilled") return outcome.value;
          const spec = specs[index]!;
          return {
            name: spec.name,
            binary: spec.binary,
            available: false,
            version: "",
            install: spec.install,
            error: errorMessage(outcome.reason),
          };
        });
        return textResult({
          ok: tools.every((tool) => tool.available),
          tools,
        });
      },
    },
    {
      name: "verify_init",
      description:
        "[VERIFY] Scaffold a Lean test project when files are missing.",
      canonicalDescription:
        "[VERIFY] Create lean-toolchain, lakefile.lean, and Test.lean under path, skipping any file that already exists.",
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Directory to initialize as a Lean test project.",
          },
          name: {
            type: "string",
            description:
              "Optional Lake package name (default derived from path).",
          },
        },
        required: ["path"],
      },
      suggest: {
        useWhen:
          "scaffold a minimal Lean test project when its files are missing",
        next: ["verify_statement", "verify_lean"],
      },
      handler: async (args) => {
        try {
          const abs = path.resolve(requireString(args, "path", "verify_init"));
          const stat = await fs.promises.stat(abs).catch(() => undefined);
          if (stat && !stat.isDirectory()) {
            throw new Error(`Path is a file: ${abs}.`);
          }
          const name = sanitizePackageName(
            optionalString(args, "name") ?? path.basename(abs),
          );
          await fs.promises.mkdir(abs, { recursive: true });
          const scaffold: Array<[string, string]> = [
            ["lean-toolchain", "leanprover/lean4:stable\n"],
            [
              "lakefile.lean",
              `import Lake\nopen Lake DSL\n\npackage ${name}\n\n@[default_target]\nlean_lib Test where\n`,
            ],
            [
              "Test.lean",
              "import Lean\n\ntheorem lean_test_trivial : True := trivial\n\nexample : 1 + 1 = 2 := by decide\n",
            ],
          ];
          const created: string[] = [];
          const existing: string[] = [];
          for (const [file, content] of scaffold) {
            const full = path.join(abs, file);
            const alreadyThere = await fs.promises
              .stat(full)
              .then(
                () => true,
                () => false,
              );
            if (alreadyThere) {
              existing.push(file);
            } else {
              await fs.promises.writeFile(full, content);
              created.push(file);
            }
          }
          return textResult({ ok: true, path: abs, name, created, existing });
        } catch (error) {
          return errorResult(errorMessage(error));
        }
      },
    },
    {
      name: "verify_statement",
      description:
        "[VERIFY] Test a theorem statement before writing its proof.",
      canonicalDescription:
        "[VERIFY] Elaborate a Lean theorem statement with a temporary sorry proof to catch syntax and type errors before proving it.",
      inputSchema: {
        type: "object",
        properties: {
          statement: {
            type: "string",
            description:
              "Theorem/lemma/example declaration without a proof, or a proposition.",
          },
          path: {
            type: "string",
            description:
              "Optional Lean file or Lake project directory providing context.",
          },
          imports: {
            type: "array",
            items: { type: "string" },
            description:
              "Optional module imports prepended before the statement.",
          },
          timeout_ms: {
            type: "integer",
            description: "Optional timeout in milliseconds (default 120000).",
          },
        },
        required: ["statement"],
      },
      suggest: {
        useWhen:
          "test a Lean theorem statement for type errors before writing a proof",
        next: ["verify_lean"],
      },
      handler: async (args) => {
        try {
          const statement = requireString(
            args,
            "statement",
            "verify_statement",
          ).trim();
          const imports = parseImports(args.imports);
          const timeoutMs = resolveTimeout(args.timeout_ms, 120_000, 600_000);
          const source = buildStatementSource(statement, imports);
          const rawPath = optionalString(args, "path");
          const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "arive-verify-statement-"),
          );
          const tempFile = path.join(tempDir, "Statement.lean");
          try {
            fs.writeFileSync(tempFile, source);
            let command: string[];
            let cwd: string;
            if (rawPath) {
              const abs = path.resolve(rawPath);
              if (!fs.existsSync(abs)) {
                throw new Error(`Path not found: ${abs}.`);
              }
              if (fs.statSync(abs).isDirectory()) {
                const root = findLakeRoot(abs);
                if (!root) {
                  throw new Error(
                    `No lakefile.lean or lakefile.toml found for ${abs}.`,
                  );
                }
                command = [lakeBin, "env", "lean", tempFile];
                cwd = root;
              } else {
                if (path.extname(abs) !== ".lean") {
                  throw new Error(
                    `Expected a .lean file or a directory: ${abs}.`,
                  );
                }
                const root = findLakeRoot(path.dirname(abs));
                if (root) {
                  command = [lakeBin, "env", "lean", tempFile];
                  cwd = root;
                } else {
                  command = [leanBin, tempFile];
                  cwd = path.dirname(abs);
                }
              }
            } else {
              command = [leanBin, tempFile];
              cwd = tempDir;
            }
            const started = now();
            const result = await run(command[0]!, command.slice(1), {
              cwd,
              timeoutMs,
              maxBytes: MAX_OUTPUT_BYTES,
            });
            const durationMs = now() - started;
            if (result.outcome === "spawnError") {
              return errorResult(
                `Failed to start ${command.join(" ")}: ${firstLine(result.stderr)}. Install: ${LEAN_INSTALL}`,
                { command, cwd, install: LEAN_INSTALL },
              );
            }
            const ok = result.outcome === "exited" && result.code === 0;
            const response = textResult({
              ok,
              statement,
              source,
              command,
              cwd,
              exitCode: result.code,
              outcome: result.outcome,
              timedOut: result.outcome === "timeout",
              truncated: result.truncated,
              durationMs,
              stdout: result.stdout,
              stderr: result.stderr,
            });
            if (!ok) response.isError = true;
            return response;
          } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
          }
        } catch (error) {
          return errorResult(errorMessage(error));
        }
      },
    },
    {
      name: "verify_lean",
      description:
        "[VERIFY] Check Lean file or Lake project for errors and sorry.",
      canonicalDescription:
        "[VERIFY] Run lake build for a Lake project or lake env lean / lean for a file; reports exit status, diagnostics, and any declaration uses 'sorry' warnings.",
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Lean file or Lake project directory.",
          },
          target: {
            type: "string",
            description:
              "Optional Lake target when path is a project directory.",
          },
          timeout_ms: {
            type: "integer",
            description: "Optional timeout in milliseconds (default 120000).",
          },
        },
        required: ["path"],
      },
      suggest: {
        useWhen:
          "check a Lean file or Lake project for proof errors and unfinished sorrys",
      },
      handler: async (args) => {
        try {
          const rawPath = requireString(args, "path", "verify_lean");
          const target = optionalString(args, "target");
          const timeoutMs = resolveTimeout(args.timeout_ms, 120_000, 600_000);
          const abs = path.resolve(rawPath);
          if (!fs.existsSync(abs)) {
            throw new Error(`Path not found: ${abs}.`);
          }
          let command: string[];
          let cwd: string;
          if (fs.statSync(abs).isDirectory()) {
            const root = findLakeRoot(abs);
            if (!root) {
              throw new Error(
                `No lakefile.lean or lakefile.toml found for ${abs}.`,
              );
            }
            command = [lakeBin, "build", ...(target ? [target] : [])];
            cwd = root;
          } else {
            if (path.extname(abs) !== ".lean") {
              throw new Error(`Expected a .lean file or a directory: ${abs}.`);
            }
            if (target) {
              throw new Error(
                "target is only valid when path is a Lake project directory.",
              );
            }
            const root = findLakeRoot(path.dirname(abs));
            if (root) {
              command = [lakeBin, "env", "lean", path.relative(root, abs)];
              cwd = root;
            } else {
              command = [leanBin, abs];
              cwd = path.dirname(abs);
            }
          }
          const started = now();
          const result = await run(command[0]!, command.slice(1), {
            cwd,
            timeoutMs,
            maxBytes: MAX_OUTPUT_BYTES,
          });
          const durationMs = now() - started;
          if (result.outcome === "spawnError") {
            return errorResult(
              `Failed to start ${command.join(" ")}: ${firstLine(result.stderr)}. Install: ${LEAN_INSTALL}`,
              { command, cwd, install: LEAN_INSTALL },
            );
          }
          const sorries = [
            ...new Set(
              `${result.stdout}\n${result.stderr}`
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter((line) => /declaration uses ['"]sorry['"]/i.test(line)),
            ),
          ];
          const ok =
            result.outcome === "exited" &&
            result.code === 0 &&
            sorries.length === 0;
          const response = textResult({
            ok,
            command,
            cwd,
            exitCode: result.code,
            outcome: result.outcome,
            timedOut: result.outcome === "timeout",
            truncated: result.truncated,
            durationMs,
            sorries,
            stdout: result.stdout,
            stderr: result.stderr,
          });
          if (!ok) response.isError = true;
          return response;
        } catch (error) {
          return errorResult(errorMessage(error));
        }
      },
    },
  ];
}
