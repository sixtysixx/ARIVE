import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import type { LocalTool } from "../core/results.js";
import { textResult, errorResult } from "../core/results.js";

interface SkillMeta {
  name: string;
  description: string;
  version?: string;
  path: string;
}

function skillDirs(): string[] {
  const dirs: string[] = [];
  const home = os.homedir();
  dirs.push(path.join(home, ".config", "omp", "skills"));
  dirs.push(path.join(process.cwd(), ".agents", "skills"));
  const env = process.env.ARIVE_SKILLS_PATHS;
  if (env)
    for (const p of env.split(path.delimiter))
      if (p.trim()) dirs.push(p.trim());
  return dirs.filter((d) => fs.existsSync(d));
}

function parseFrontmatter(raw: string): {
  meta: Record<string, string>;
  body: string;
} {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^['"]|['"]$/g, "");
  }
  return { meta, body: m[2] };
}

function discover(): SkillMeta[] {
  const out: SkillMeta[] = [];
  const seen = new Set<string>();
  for (const dir of skillDirs()) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      const skillFile = path.join(dir, e, "SKILL.md");
      if (!fs.existsSync(skillFile)) continue;
      let raw = "";
      try {
        raw = fs.readFileSync(skillFile, "utf8");
      } catch {
        continue;
      }
      const { meta } = parseFrontmatter(raw);
      const name = meta.name || e;
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({
        name,
        description: meta.description || "",
        version: meta.version,
        path: skillFile,
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function listSkillSummaries(): { name: string; description: string }[] {
  return discover().map((s) => ({ name: s.name, description: s.description }));
}

export interface SkillsIo {
  readFile(path: string): string;
  homeDir?: () => string;
}

const defaultSkillsIo: SkillsIo = {
  readFile: (filePath: string) => fs.readFileSync(filePath, "utf8"),
};

export function createSkillsTools(io: SkillsIo = defaultSkillsIo): LocalTool[] {
  const homeDir = io.homeDir ?? os.homedir;
  return [
    {
      name: "skills_list",
      description: "List available skills (name, description, version).",
      inputSchema: { type: "object", properties: {} },
      suggest: {
        useWhen: "list available skills (name, description, version)",
      },
      handler: async () => {
        const skills = discover();
        if (skills.length === 0) return textResult("No skills found.");
        const lines = skills.map(
          (s) =>
            `- ${s.name}${s.version ? ` (v${s.version})` : ""}: ${s.description.replace(/\s+/g, " ").slice(0, 200)}`,
        );
        return textResult(lines.join("\n"));
      },
    },
    {
      name: "skills_read",
      description: "Read a skill's full SKILL.md content by name.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      suggest: {
        useWhen: "read a skill's full SKILL.md content by name",
      },
      handler: async (args) => {
        const name = String((args as { name?: unknown }).name ?? "");
        const skill = discover().find((s) => s.name === name);
        if (!skill) return errorResult(`Skill not found: ${name}`);
        try {
          return textResult(io.readFile(skill.path));
        } catch (e) {
          return errorResult(`Failed to read skill: ${String(e)}`);
        }
      },
    },
    {
      name: "skills_search",
      description: "Search skill files for a query string.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      suggest: {
        useWhen: "search skill files for a query string",
      },
      handler: async (args) => {
        const q = String((args as { query?: unknown }).query ?? "")
          .trim()
          .toLowerCase();
        if (q === "") return errorResult("query must not be empty");
        const hits: string[] = [];
        for (const s of discover()) {
          let raw = "";
          try {
            raw = io.readFile(s.path);
          } catch {
            continue;
          }
          if (raw.toLowerCase().includes(q)) hits.push(s.name);
        }
        return textResult(hits.length ? hits.join("\n") : "No matches.");
      },
    },
    {
      name: "skills_fetch",
      description:
        "Fetch/install a skill from a git URL into the local skills directory.",
      inputSchema: {
        type: "object",
        properties: { url: { type: "string" }, name: { type: "string" } },
        required: ["url"],
      },
      suggest: {
        useWhen: "fetch/install a skill from a git URL into the local skills directory",
      },
      handler: async (args) => {
        const url = String((args as { url?: unknown }).url ?? "")
          .trim();
        const u = url.trim();
        const name = String((args as { name?: unknown }).name ?? "").trim();
        if (!u) return errorResult("url is required");
        const lower = u.toLowerCase();
        if (
          u.startsWith("/") ||
          u.startsWith("./") ||
          u.startsWith("../") ||
          /^[A-Za-z]:[\\/]/.test(u)
        )
          return errorResult(
            "local paths are not allowed; provide a remote git URL",
          );
        const allowed =
          /^(https?|git|ssh):\/\//.test(lower) || /^git@[^:]+:.+/.test(lower);
        if (!allowed)
          return errorResult(
            "URL scheme not allowed; use http://, https://, git://, ssh://, or git@host:path",
          );
        const targetRoot = path.join(homeDir(), ".config", "omp", "skills");
        try {
          fs.mkdirSync(targetRoot, { recursive: true });
        } catch {}
        let dirName = name;
        if (!dirName) {
          const m = u.match(/\/([^/]+?)(?:\.git)?$/);
          dirName = m ? m[1] : "skill";
        }
        const dest = path.join(targetRoot, dirName);
        if (name !== "" && (/[\\/]/.test(name) || name.includes("..")))
          return errorResult(`invalid skill name: ${name}`);
        const resolvedRoot = path.resolve(targetRoot);
        const resolvedDest = path.resolve(dest);
        if (!resolvedDest.startsWith(resolvedRoot + path.sep))
          return errorResult(`skill name escapes target directory: ${name}`);
        try {
          if (fs.existsSync(dest))
            return errorResult(`Skill already exists: ${dest}`);
          execFileSync("git", ["clone", "--depth", "1", "--", u, dest], {
            stdio: "pipe",
          });
          return textResult(`Fetched skill into ${dest}`);
        } catch (e) {
          return errorResult(`Failed to fetch skill: ${String(e)}`);
        }
      },
    },
  ];
}
