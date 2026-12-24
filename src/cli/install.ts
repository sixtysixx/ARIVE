import * as fs from "node:fs";
import * as path from "node:path";
import { resolveRootDir } from "../local/sh/builtins.js";
import { runShellCommand } from "../local/sh/shell.js";
import { PROMPTS } from "../local/prompts.js";
import {
  commandPath,
  isManagedCommandFile,
  nativeCommandClients,
  renderCommandFile,
} from "./commands.js";
import {
  atomicWriteText,
  DSH_HOOK_END,
  DSH_HOOK_START,
  DSH_MCP_END,
  DSH_MCP_START,
  ensureBackup,
  removeMarkedBlock,
  RULE_END,
  RULE_START,
  upsertMarkedBlock,
} from "./files.js";
import { removeYamlMapEntry, upsertYamlServersBlock } from "./yaml.js";
import {
  DSH_GUARD_JS,
  detectHookTargets,
  detectRuleTargets,
  detectTargets,
  resolveAriveCommand,
} from "./targets.js";
import {
  removeCodexToml,
  removeHermesHook,
  removeJsonHook,
  removeJsonServer,
  upsertCodexToml,
  upsertGooseExtension,
  upsertHermesHook,
  upsertJsonHook,
  upsertJsonServer,
} from "./upserts.js";
import { defaultHomePaths, type HomePaths } from "./paths.js";

export function runInstall(opts: {
  dryRun?: boolean;
  root?: string;
  withRules?: boolean;
  noHooks?: boolean;
  homes?: HomePaths;
  entryScript?: string;
}): string {
  const homes = opts.homes ?? defaultHomePaths();
  const dryRun = opts.dryRun === true;
  const resolvedRoot = opts.root ? resolveRootDir(opts.root) : undefined;
  const { command, args } = resolveAriveCommand(opts.entryScript);
  const envVars: Record<string, string> = { ARIVE_LOG: "info" };
  if (resolvedRoot) envVars.ARIVE_SH_ROOT = resolvedRoot;

  const lines: string[] = [
    dryRun ? "arive install (dry-run — no files modified)" : "arive install",
    "=============",
    `Command: ${command} ${args.join(" ")}`,
    ...(resolvedRoot ? [`Root fence: ${resolvedRoot}`] : []),
    "",
    "Agents:",
  ];

  const targets = detectTargets(homes);
  let configuredCount = 0;
  for (const t of targets) {
    if (!t.detected) {
      lines.push(`  - ${t.name.padEnd(15)} not detected (${t.configPath})`);
      continue;
    }
    configuredCount += 1;
    if (dryRun) {
      lines.push(`  ✔ ${t.name.padEnd(15)} would update ${t.configPath}`);
      continue;
    }
    try {
      let backedUp = false;
      if (t.kind.type === "json") {
        backedUp = upsertJsonServer(
          t.configPath,
          t.kind.jsonPath,
          t.kind.shape,
          command,
          args,
          envVars,
          t.kind.schemaVersion,
        );
      } else if (t.kind.type === "toml") {
        backedUp = upsertCodexToml(t.configPath, command, args, envVars);
      } else if (t.kind.type === "dshYaml") {
        const inner = `- insert:\n    - id: mcp-arive\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: arive\n        transport: stdio\n        command: '${command}'\n        args:\n${args.map((a) => `          - '${a.replace(/'/g, "''")}'`).join("\n")}`;
        backedUp = upsertMarkedBlock(
          t.configPath,
          DSH_MCP_START,
          DSH_MCP_END,
          inner,
        );
      } else if (t.kind.type === "yamlMap") {
        backedUp = upsertYamlServersBlock(
          t.configPath,
          t.kind.section,
          command,
          args,
          envVars,
        );
      } else if (t.kind.type === "gooseYaml") {
        backedUp = upsertGooseExtension(t.configPath, command, args, envVars);
      }
      lines.push(
        `  ✔ ${t.name.padEnd(15)} updated ${t.configPath}${backedUp ? " (backup saved)" : ""}`,
      );
    } catch (err) {
      lines.push(
        `  ✗ ${t.name.padEnd(15)} failed ${t.configPath}: ${(err as Error).message}`,
      );
    }
  }

  if (opts.withRules) {
    lines.push("", "Agent Rules:");
    for (const r of detectRuleTargets(homes, targets)) {
      if (!r.detected) continue;
      if (dryRun) {
        lines.push(`  ✔ would update ${r.path}`);
        continue;
      }
      try {
        if (r.type === "owned") {
          ensureBackup(r.path);
          atomicWriteText(r.path, r.content);
        } else {
          upsertMarkedBlock(r.path, RULE_START, RULE_END, r.content);
        }
        lines.push(`  ✔ updated ${r.path}`);
      } catch (err) {
        lines.push(`  ✗ failed ${r.path}: ${(err as Error).message}`);
      }
    }

    if (!opts.noHooks) {
      const scriptPath =
        opts.entryScript ?? path.resolve(import.meta.dir, "..", "index.ts");
      lines.push("", "Enforcement Hooks:");
      for (const h of detectHookTargets(homes, targets)) {
        if (!h.detected) continue;
        if (dryRun) {
          const label =
            h.type === "dshGuard"
              ? h.cordisPath
              : h.type === "hermesHook"
                ? `${h.scriptPath} + ${h.configPath}`
                : h.path;
          lines.push(`  ✔ would update ${label}`);
          continue;
        }
        try {
          if (h.type === "json") {
            const bak = upsertJsonHook(h.path, h.kind, command, scriptPath);
            lines.push(`  ✔ updated ${h.path}${bak ? " (backup saved)" : ""}`);
          } else if (h.type === "dshGuard") {
            const guardPath = path.join(
              path.dirname(h.cordisPath),
              "arive-guard.mjs",
            );
            atomicWriteText(guardPath, DSH_GUARD_JS);
            upsertMarkedBlock(
              h.cordisPath,
              DSH_HOOK_START,
              DSH_HOOK_END,
              "- insert:\n    - id: arive-guard\n      name: './arive-guard.mjs'",
            );
            lines.push(`  ✔ wrote ${guardPath} and updated ${h.cordisPath}`);
          } else if (h.type === "hermesHook") {
            const bak = upsertHermesHook(
              h.configPath,
              h.scriptPath,
              command,
              scriptPath,
            );
            lines.push(
              `  ✔ wrote ${h.scriptPath} and updated ${h.configPath}${bak ? " (backup saved)" : ""}`,
            );
          } else if (h.type === "managed") {
            if (
              !fs.existsSync(h.path) ||
              fs.readFileSync(h.path, "utf8").startsWith(h.marker)
            ) {
              atomicWriteText(h.path, h.content);
              lines.push(`  ✔ wrote ${h.path}`);
            } else {
              lines.push(`  - skipped ${h.path} (user-owned file)`);
            }
          }
        } catch (err) {
          lines.push(`  ✗ failed hook: ${(err as Error).message}`);
        }
      }
    }

    if (!opts.noHooks) {
      lines.push("", "Slash Commands:");
      for (const client of nativeCommandClients()) {
        for (const prompt of PROMPTS) {
          const rendered = renderCommandFile(client as any, prompt);
          if (!rendered) continue;
          const targetPath = commandPath(client as any, prompt.name, homes);
          if (dryRun) {
            lines.push(`  ✔ would write ${targetPath}`);
            continue;
          }
          try {
            if (
              fs.existsSync(targetPath) &&
              !isManagedCommandFile(fs.readFileSync(targetPath, "utf8"))
            ) {
              lines.push(`  - skipped ${targetPath} (user-owned file)`);
              continue;
            }
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            atomicWriteText(targetPath, rendered.content);
            lines.push(`  ✔ wrote ${targetPath}`);
          } catch (err) {
            lines.push(
              `  ✗ failed command ${targetPath}: ${(err as Error).message}`,
            );
          }
        }
      }
    }
  }

  lines.push(
    "",
    configuredCount > 0
      ? "Restart your AI client (or reload MCP servers) to activate ARIVE."
      : "No supported AI client config directories detected.",
  );
  return lines.join("\n");
}

export function runUninstall(
  opts: { dryRun?: boolean; homes?: HomePaths } = {},
): string {
  const homes = opts.homes ?? defaultHomePaths();
  const dryRun = opts.dryRun === true;
  const targets = detectTargets(homes);
  const lines: string[] = [
    dryRun
      ? "arive uninstall (dry-run — no files modified)"
      : "arive uninstall",
    "===============",
    "",
    "Agents:",
  ];

  for (const t of targets) {
    if (!fs.existsSync(t.configPath)) {
      lines.push(`  - ${t.name.padEnd(15)} not found`);
      continue;
    }
    if (dryRun) {
      lines.push(
        `  ✔ ${t.name.padEnd(15)} would remove arive from ${t.configPath}`,
      );
      continue;
    }
    try {
      let removed = false;
      if (t.kind.type === "json")
        removed = removeJsonServer(t.configPath, t.kind.jsonPath);
      else if (t.kind.type === "toml") removed = removeCodexToml(t.configPath);
      else if (t.kind.type === "dshYaml")
        removed = removeMarkedBlock(t.configPath, DSH_MCP_START, DSH_MCP_END);
      else if (t.kind.type === "yamlMap")
        removed = removeYamlMapEntry(t.configPath, t.kind.section, "arive");
      else if (t.kind.type === "gooseYaml")
        removed = removeYamlMapEntry(t.configPath, "extensions", "arive");
      lines.push(
        `  ${removed ? "✔ removed" : "- absent "} ${t.name.padEnd(15)} ${t.configPath}`,
      );
    } catch (err) {
      lines.push(`  ✗ ${t.name.padEnd(15)} failed: ${(err as Error).message}`);
    }
  }

  lines.push("", "Agent Rules:");
  for (const r of detectRuleTargets(homes, targets)) {
    if (!fs.existsSync(r.path)) continue;
    if (dryRun) {
      lines.push(`  ✔ would clean ${r.path}`);
      continue;
    }
    if (r.type === "owned") {
      fs.rmSync(r.path, { force: true });
      lines.push(`  ✔ removed ${r.path}`);
    } else if (removeMarkedBlock(r.path, RULE_START, RULE_END)) {
      lines.push(`  ✔ removed arive block from ${r.path}`);
    }
  }

  lines.push("", "Enforcement Hooks:");
  for (const h of detectHookTargets(homes, targets)) {
    if (h.type === "json" && fs.existsSync(h.path)) {
      if (dryRun) lines.push(`  ✔ would clean ${h.path}`);
      else if (removeJsonHook(h.path, h.kind))
        lines.push(`  ✔ removed hook from ${h.path}`);
    } else if (h.type === "dshGuard") {
      const guardPath = path.join(
        path.dirname(h.cordisPath),
        "arive-guard.mjs",
      );
      if (dryRun) lines.push(`  ✔ would remove ${guardPath}`);
      else {
        removeMarkedBlock(h.cordisPath, DSH_HOOK_START, DSH_HOOK_END);
        if (fs.existsSync(guardPath)) fs.rmSync(guardPath, { force: true });
        lines.push(`  ✔ cleaned ${h.cordisPath}`);
      }
    } else if (
      h.type === "hermesHook" &&
      (fs.existsSync(h.scriptPath) || fs.existsSync(h.configPath))
    ) {
      if (dryRun)
        lines.push(
          `  ✔ would remove ${h.scriptPath} and hook from ${h.configPath}`,
        );
      else if (removeHermesHook(h.configPath, h.scriptPath)) {
        lines.push(`  ✔ removed ${h.scriptPath} and cleaned ${h.configPath}`);
      }
    } else if (h.type === "managed" && fs.existsSync(h.path)) {
      if (dryRun) lines.push(`  ✔ would remove ${h.path}`);
      else if (fs.readFileSync(h.path, "utf8").startsWith(h.marker)) {
        fs.rmSync(h.path, { force: true });
        lines.push(`  ✔ removed ${h.path}`);
      }
    }
  }

  lines.push("", "Slash Commands:");
  for (const client of nativeCommandClients()) {
    for (const prompt of PROMPTS) {
      const targetPath = commandPath(client as any, prompt.name, homes);
      if (dryRun) {
        lines.push(`  ✔ would remove ${targetPath}`);
        continue;
      }
      if (fs.existsSync(targetPath)) {
        try {
          if (isManagedCommandFile(fs.readFileSync(targetPath, "utf8"))) {
            fs.rmSync(targetPath, { force: true });
            lines.push(`  ✔ removed ${targetPath}`);
          } else {
            lines.push(`  - skipped ${targetPath} (user-owned file)`);
          }
        } catch (err) {
          lines.push(
            `  ✗ failed command ${targetPath}: ${(err as Error).message}`,
          );
        }
      }
    }
  }

  return lines.join("\n");
}

export async function runDoctor(): Promise<string> {
  const t0 = Date.now();
  const sample = await runShellCommand("echo ok");
  const rgCheck = await runShellCommand("rg --counts arive src/index.ts");
  const totalMs = Date.now() - t0;
  return [
    "arive doctor",
    "============",
    `Platform: ${process.platform} (${process.arch}), Bun ${Bun.version}`,
    `In-process echo: ${sample.elapsedMs}ms (${sample.usedBuiltin ? "built-in" : "external"})`,
    `In-process rg:   ${rgCheck.elapsedMs}ms (${rgCheck.usedBuiltin ? "built-in" : "external"})`,
    `Total check:     ${totalMs}ms`,
  ].join("\n");
}
