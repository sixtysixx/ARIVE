import * as fs from "node:fs";
import { CLIENT_HOOK_SUPPORT, type HookHost } from "../core/hook-host.js";
import {
  atomicWriteText,
  ensureBackup,
  ensureObjPath,
  getObjPath,
  parseJsonOrEmpty,
  stripBom,
} from "./files.js";
import {
  findTopLevelYamlSection,
  upsertYamlMapEntry,
  yamlSingleQuote,
} from "./yaml.js";
import type { JsonServerShape } from "./targets.js";

export function upsertJsonServer(
  filePath: string,
  jsonPath: string[],
  shape: JsonServerShape,
  command: string,
  args: string[],
  envVars: Record<string, string>,
  schemaVersion?: number,
): boolean {
  const root = parseJsonOrEmpty(filePath);
  if (schemaVersion !== undefined && root.schema_version === undefined) {
    root.schema_version = schemaVersion;
  }
  const servers = ensureObjPath(root, jsonPath);
  const existing =
    servers.arive &&
    typeof servers.arive === "object" &&
    !Array.isArray(servers.arive)
      ? { ...(servers.arive as Record<string, unknown>) }
      : {};
  if (shape === "standard") {
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else if (shape === "typedStdio") {
    existing.type = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
    existing.enabled = true;
  } else if (shape === "copilot") {
    existing.type = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
    existing.tools = ["*"];
  } else if (shape === "vscodeStdio") {
    existing.type = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else if (shape === "zedCustom") {
    existing.source = "custom";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else if (shape === "cline") {
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
    existing.disabled = false;
  } else if (shape === "kimi") {
    existing.transport = "stdio";
    existing.command = command;
    existing.args = args;
    existing.env = {
      ...(existing.env as Record<string, unknown> | undefined),
      ...envVars,
    };
  } else {
    existing.type = "local";
    existing.command = [command, ...args];
    existing.environment = envVars;
    delete existing.args;
    delete existing.disabled;
  }
  servers.arive = existing;
  const backedUp = ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return backedUp;
}

function hookCmd(kind: HookHost, command: string, scriptPath: string): string {
  const fwdScript = scriptPath.replace(/\\/g, "/");
  const support = CLIENT_HOOK_SUPPORT[kind];
  if (kind === "antigravity") {
    return `${command} run "${fwdScript}" hook antigravity`;
  }
  return `${command} run "${fwdScript}" hook ${kind}`;
}

function isAriveHookItem(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const obj = item as Record<string, unknown>;
  const cmd = String(obj.command ?? "").toLowerCase();
  const args = Array.isArray(obj.args)
    ? obj.args.map(String).join(" ").toLowerCase()
    : "";
  return cmd.includes("arive") || args.includes("arive");
}

export function upsertJsonHook(
  filePath: string,
  kind: HookHost,
  command: string,
  scriptPath: string,
): boolean {
  const root = parseJsonOrEmpty(filePath);
  if (kind === "antigravity") {
    root["arive-enforce"] = {
      PreToolUse: [
        {
          matcher: "run_command|grep_search",
          hooks: [
            {
              type: "command",
              command: hookCmd(kind, command, scriptPath),
              timeout: 5,
            },
          ],
        },
      ],
    };
    const backedUp = ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return backedUp;
  }

  if (kind === "gemini-cli") {
    const parent = ensureObjPath(root, ["hooks"]);
    const preArr = Array.isArray(parent.BeforeTool)
      ? (parent.BeforeTool as unknown[])
      : [];
    const filtered = preArr.filter((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const hooks = (entry as Record<string, unknown>).hooks;
      return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
    });
    filtered.push({
      matcher: "run_shell_command|grep_search",
      hooks: [
        {
          name: "arive-enforce",
          type: "command",
          command: hookCmd(kind, command, scriptPath),
          timeout: 5000,
        },
      ],
    });
    parent.BeforeTool = filtered;
    const backedUp = ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return backedUp;
  }

  const parentPath = kind === "claude-code" ? ["hooks"] : ["hooks", "events"];
  if (kind === "zcode") {
    const hooksObj = ensureObjPath(root, ["hooks"]);
    hooksObj.enabled = true;
  }
  const parent = ensureObjPath(root, parentPath);
  const preArr = Array.isArray(parent.PreToolUse)
    ? (parent.PreToolUse as unknown[])
    : [];
  const filtered = preArr.filter((entry) => {
    if (!entry || typeof entry !== "object") return true;
    const hooks = (entry as Record<string, unknown>).hooks;
    return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
  });
  filtered.push({
    matcher: "Bash|Grep",
    hooks: [
      kind === "claude-code"
        ? {
            type: "command",
            command: hookCmd(kind, command, scriptPath),
            timeout: 5,
          }
        : {
            type: "process",
            command,
            args: ["run", scriptPath, "hook", "zcode"],
            timeoutMs: 5000,
            onError: "allow",
          },
    ],
  });
  parent.PreToolUse = filtered;
  const backedUp = ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return backedUp;
}

export function removeJsonHook(filePath: string, kind: HookHost): boolean {
  if (!fs.existsSync(filePath)) return false;
  const root = parseJsonOrEmpty(filePath);
  if (kind === "antigravity") {
    if (!("arive-enforce" in root)) return false;
    delete root["arive-enforce"];
    ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return true;
  }
  if (kind === "gemini-cli") {
    const parent = getObjPath(root, ["hooks"]);
    if (!parent || !Array.isArray(parent.BeforeTool)) return false;
    const preArr = parent.BeforeTool as unknown[];
    const nextArr = preArr.filter((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const hooks = (entry as Record<string, unknown>).hooks;
      return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
    });
    if (nextArr.length === preArr.length) return false;
    parent.BeforeTool = nextArr;
    ensureBackup(filePath);
    atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
    return true;
  }
  const parent = getObjPath(
    root,
    kind === "claude-code" ? ["hooks"] : ["hooks", "events"],
  );
  if (!parent || !Array.isArray(parent.PreToolUse)) return false;
  const preArr = parent.PreToolUse as unknown[];
  const before = preArr.length;
  const nextArr = preArr.filter((entry) => {
    if (!entry || typeof entry !== "object") return true;
    const hooks = (entry as Record<string, unknown>).hooks;
    return !(Array.isArray(hooks) && hooks.some(isAriveHookItem));
  });
  if (nextArr.length === before) return false;
  parent.PreToolUse = nextArr;
  ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return true;
}

export function upsertGooseExtension(
  filePath: string,
  command: string,
  args: string[],
  envVars: Record<string, string>,
): boolean {
  const argsYaml = args.map(yamlSingleQuote).join(", ");
  const envEntries = Object.entries(envVars)
    .map(([k, v]) => `${k}: ${yamlSingleQuote(v)}`)
    .join(", ");
  const body = [
    "name: 'arive'",
    "description: 'ARIVE semantic LSP, RAG, memory, and fast shell MCP gateway'",
    "type: 'stdio'",
    `cmd: ${yamlSingleQuote(command)}`,
    `args: [${argsYaml}]`,
    "enabled: true",
    "timeout: 300",
    ...(envEntries ? [`envs: { ${envEntries} }`] : []),
  ];
  return upsertYamlMapEntry(filePath, "extensions", "arive", body);
}

export function upsertHermesHook(
  configPath: string,
  scriptPath: string,
  command: string,
  entryScript: string,
): boolean {
  const fwdEntry = entryScript.replace(/\\/g, "/");
  const fwdScript = scriptPath.replace(/\\/g, "/");
  const wrapper = `#!/usr/bin/env bun
// Managed by arive (\`arive install --with-rules\`). Remove with \`arive uninstall\`.
import { spawnSync } from "node:child_process";
const raw = await Promise.race([
  new Response(Bun.stdin.stream()).text(),
  new Promise((resolve) => setTimeout(() => resolve(""), 2000).unref()),
]);
const res = spawnSync(${JSON.stringify(command)}, ["run", ${JSON.stringify(fwdEntry)}, "hook", "hermes"], {
  input: raw,
  encoding: "utf8",
});
process.stdout.write(res.stdout || "{}");
`;
  atomicWriteText(scriptPath, wrapper);
  const hookCmdLine = `${command} ${JSON.stringify(fwdScript)}`;
  const existing = fs.existsSync(configPath)
    ? stripBom(fs.readFileSync(configPath, "utf8"))
    : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();

  const sec = findTopLevelYamlSection(lines, "hooks");
  const cleaned = lines.filter((l) => !l.includes("arive-guard"));
  const block = [
    "  pre_tool_call:",
    "    - matcher: 'terminal|bash|grep'",
    `      command: ${yamlSingleQuote(hookCmdLine)}`,
    "      timeout: 5",
  ];

  let resultLines = cleaned;
  if (!sec) {
    if (resultLines.length > 0) resultLines.push("");
    resultLines.push("hooks:", ...block);
  } else {
    const nextSec = findTopLevelYamlSection(resultLines, "hooks");
    if (nextSec) {
      if (nextSec.inlineEmpty) resultLines[nextSec.headerIdx] = "hooks:";
      const preIdx = resultLines.findIndex(
        (l, idx) =>
          idx > nextSec.headerIdx &&
          idx < nextSec.endIdx &&
          /^\s+pre_tool_call\s*:/.test(l),
      );
      if (preIdx !== -1) {
        resultLines.splice(
          preIdx + 1,
          0,
          "    - matcher: 'terminal|bash|grep'",
          `      command: ${yamlSingleQuote(hookCmdLine)}`,
          "      timeout: 5",
        );
      } else {
        resultLines.splice(nextSec.endIdx, 0, ...block);
      }
    } else {
      resultLines.push("hooks:", ...block);
    }
  }
  const backedUp = ensureBackup(configPath);
  atomicWriteText(configPath, `${resultLines.join("\n")}\n`);
  return backedUp;
}

export function removeHermesHook(
  configPath: string,
  scriptPath: string,
): boolean {
  let removed = false;
  if (fs.existsSync(scriptPath)) {
    fs.rmSync(scriptPath, { force: true });
    removed = true;
  }
  if (!fs.existsSync(configPath)) return removed;
  const raw = stripBom(fs.readFileSync(configPath, "utf8"));
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.includes("arive-guard")) {
      // Remove preceding "- matcher:" line if part of same list item, and trailing "timeout:" line
      if (out.length > 0 && /^\s*-\s+matcher\s*:/.test(out[out.length - 1]!)) {
        out.pop();
      }
      if (i + 1 < lines.length && /^\s+timeout\s*:/.test(lines[i + 1]!)) {
        i += 1;
      }
      removed = true;
      continue;
    }
    out.push(line);
  }
  if (!removed) return false;
  while (out.length > 0 && !out[out.length - 1]!.trim()) out.pop();
  ensureBackup(configPath);
  atomicWriteText(configPath, out.length ? `${out.join("\n")}\n` : "");
  return true;
}

export function removeJsonServer(
  filePath: string,
  jsonPath: string[],
): boolean {
  if (!fs.existsSync(filePath)) return false;
  const root = parseJsonOrEmpty(filePath);
  const servers = getObjPath(root, jsonPath);
  if (!servers || !("arive" in servers)) return false;
  delete servers.arive;
  ensureBackup(filePath);
  atomicWriteText(filePath, `${JSON.stringify(root, null, 2)}\n`);
  return true;
}

export function upsertCodexToml(
  filePath: string,
  command: string,
  args: string[],
  envVars: Record<string, string>,
): boolean {
  const existing = fs.existsSync(filePath)
    ? stripBom(fs.readFileSync(filePath, "utf8"))
    : "";
  const backedUp = ensureBackup(filePath);
  const lines = existing.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const tr = line.trim();
    if (/^\[/.test(tr)) {
      skipping = /^\[mcp_servers\.arive(?:\]|\.)/.test(tr);
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length > 0 && !kept[kept.length - 1]!.trim()) kept.pop();
  const argsToml = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(", ");
  const envToml = Object.entries(envVars)
    .map(([k, v]) => `${k} = '${v.replace(/'/g, "''")}'`)
    .join(", ");
  const block = [
    "[mcp_servers.arive]",
    `command = '${command.replace(/'/g, "''")}'`,
    `args = [${argsToml}]`,
    ...(envToml ? [`env = { ${envToml} }`] : []),
  ].join("\n");
  const next = `${kept.length ? `${kept.join("\n")}\n\n` : ""}${block}\n`;
  atomicWriteText(filePath, next);
  return backedUp;
}

export function removeCodexToml(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const existing = stripBom(fs.readFileSync(filePath, "utf8"));
  const lines = existing.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  let removed = false;
  for (const line of lines) {
    const tr = line.trim();
    if (/^\[/.test(tr)) {
      skipping = /^\[mcp_servers\.arive(?:\]|\.)/.test(tr);
      if (skipping) removed = true;
    }
    if (!skipping) kept.push(line);
  }
  if (!removed) return false;
  while (kept.length > 0 && !kept[kept.length - 1]!.trim()) kept.pop();
  ensureBackup(filePath);
  atomicWriteText(filePath, kept.length ? `${kept.join("\n")}\n` : "");
  return true;
}
