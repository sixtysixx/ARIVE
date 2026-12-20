import { describe, expect, test } from "bun:test";
import { listSkillSummaries, createSkillsTools } from "../src/local/skills.js";

describe("skills coverage", () => {
  test("listSkillSummaries returns array", () => {
    const summaries = listSkillSummaries();
    expect(Array.isArray(summaries)).toBe(true);
  });

  test("createSkillsTools returns tools", () => {
    const tools = createSkillsTools();
    expect(Array.isArray(tools)).toBe(true);
  });
});

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    const value = vars[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(vars)) {
        const value = saved[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

function textOf(result: { content: unknown[] }): string {
  const block = result.content[0] as { type?: string; text?: string };
  return block.text ?? "";
}

function makeSkill(root: string, dir: string, content: string): string {
  const skillDir = path.join(root, dir);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), content);
  return skillDir;
}

describe("skills coverage extras", () => {
  test("discovers skills from ARIVE_SKILLS_PATHS and parses frontmatter", async () => {
    const root = tempDir("arive-skills-");
    makeSkill(
      root,
      "alpha",
      "---\nname: alpha-skill\ndescription: Does alpha things\nversion: 1.2.3\n---\n# Alpha\nbody text\n",
    );
    await withEnv({ ARIVE_SKILLS_PATHS: root }, async () => {
      const summaries = listSkillSummaries();
      expect(summaries.some((s) => s.name === "alpha-skill")).toBe(true);
      const tools = createSkillsTools();
      const list = tools.find((t) => t.name === "skills_list")!;
      const out = textOf(await list.handler({}));
      expect(out).toContain("alpha-skill (v1.2.3)");
    });
  });

  test("tolerates unreadable directories and skill files", async () => {
    const root = tempDir("arive-skills-");
    // A plain file as a skills dir makes readdirSync throw (ENOTDIR).
    const filePath = path.join(root, "not-a-dir");
    fs.writeFileSync(filePath, "x");
    // A directory named SKILL.md makes readFileSync throw (EISDIR).
    const broken = path.join(root, "broken");
    fs.mkdirSync(path.join(broken, "SKILL.md"), { recursive: true });
    await withEnv({ ARIVE_SKILLS_PATHS: `${filePath}${path.delimiter}${root}` }, async () => {
      const summaries = listSkillSummaries();
      expect(Array.isArray(summaries)).toBe(true);
    });
  });

  test("skills_list reports when no skills exist", async () => {
    const root = tempDir("arive-skills-");
    const home = tempDir("arive-home-");
    const cwd = process.cwd();
    await withEnv({ ARIVE_SKILLS_PATHS: root, HOME: home, USERPROFILE: home }, async () => {
      process.chdir(root);
      try {
        const tools = createSkillsTools();
        const list = tools.find((t) => t.name === "skills_list")!;
        expect(textOf(await list.handler({}))).toBe("No skills found.");
      } finally {
        process.chdir(cwd);
      }
    });
  });

  test("skills_read handles missing and present skills", async () => {
    const root = tempDir("arive-skills-");
    makeSkill(root, "beta", "---\nname: beta\ndescription: Beta skill\n---\nbeta body\n");
    await withEnv({ ARIVE_SKILLS_PATHS: root }, async () => {
      const tools = createSkillsTools();
      const read = tools.find((t) => t.name === "skills_read")!;
      expect(textOf(await read.handler({}))).toContain("Skill not found");
      expect(textOf(await read.handler({ name: "beta" }))).toContain("beta body");
    });
  });

  test("skills_search validates query and finds matches", async () => {
    const root = tempDir("arive-skills-");
    makeSkill(root, "gamma", "---\nname: gamma\ndescription: Gamma skill\n---\nneedle content\n");
    await withEnv({ ARIVE_SKILLS_PATHS: root }, async () => {
      const tools = createSkillsTools();
      const search = tools.find((t) => t.name === "skills_search")!;
      expect(textOf(await search.handler({}))).toContain("query must not be empty");
      expect(textOf(await search.handler({ query: "needle" }))).toContain("gamma");
      expect(textOf(await search.handler({ query: "zzz-nothing" }))).toBe("No matches.");
    });
  });

  test("skills_fetch validates input and handles failures", async () => {
    const home = tempDir("arive-home-");
    await withEnv({ HOME: home, USERPROFILE: home }, async () => {
      const tools = createSkillsTools();
      const fetch = tools.find((t) => t.name === "skills_fetch")!;
      expect(textOf(await fetch.handler({}))).toContain("url is required");
      expect(textOf(await fetch.handler({ url: "/local/path" }))).toContain(
        "local paths are not allowed",
      );
      expect(textOf(await fetch.handler({ url: "ftp://host/repo.git" }))).toContain(
        "URL scheme not allowed",
      );
      expect(
        textOf(
          await fetch.handler({
            url: "https://127.0.0.1:1/repo.git",
            name: "bad/name",
          }),
        ),
      ).toContain("invalid skill name");
      expect(
        textOf(await fetch.handler({ url: "https://host/x/.." })),
      ).toContain("escapes target directory");
      // os.homedir() ignores HOME on Linux (it reads passwd), so seed the
      // directory the implementation actually targets and clean up after.
      const targetRoot = path.join(os.homedir(), ".config", "omp", "skills");
      const existingDir = path.join(targetRoot, "existing");
      const cloneDir = path.join(targetRoot, "repo");
      const hadExisting = fs.existsSync(existingDir);
      const hadClone = fs.existsSync(cloneDir);
      fs.mkdirSync(existingDir, { recursive: true });
      try {
        expect(
          textOf(
            await fetch.handler({
              url: "https://127.0.0.1:1/repo.git",
              name: "existing",
            }),
          ),
        ).toContain("Skill already exists");
        // Clone fails fast against a closed local port.
        expect(
          textOf(await fetch.handler({ url: "https://127.0.0.1:1/repo.git" })),
        ).toContain("Failed to fetch skill");
      } finally {
        if (!hadExisting)
          fs.rmSync(existingDir, { recursive: true, force: true });
        if (!hadClone) fs.rmSync(cloneDir, { recursive: true, force: true });
      }
    });
  });

  test("skills_fetch tolerates a target dir that cannot be created", async () => {
    const home = tempDir("arive-home-");
    fs.mkdirSync(path.join(home, ".config"), { recursive: true });
    // A file where the "omp" directory should be makes mkdirSync fail.
    fs.writeFileSync(path.join(home, ".config", "omp"), "x");
    await withEnv({ HOME: home, USERPROFILE: home }, async () => {
      const tools = createSkillsTools();
      const fetch = tools.find((t) => t.name === "skills_fetch")!;
      const out = textOf(
        await fetch.handler({ url: "https://127.0.0.1:1/repo.git" }),
      );
      expect(out).toContain("Failed to fetch skill");
    });
  });
});

describe("skills coverage extras 2", () => {
  test("read failures are reported by skills_read and skipped by search", async () => {
    const root = tempDir("arive-skills-");
    makeSkill(root, "delta", "---\nname: delta\ndescription: Delta\n---\ndelta body\n");
    await withEnv({ ARIVE_SKILLS_PATHS: root }, async () => {
      const tools = createSkillsTools({
        readFile: () => {
          throw new Error("io read failure");
        },
      });
      const read = tools.find((t) => t.name === "skills_read")!;
      expect(textOf(await read.handler({ name: "delta" }))).toContain(
        "Failed to read skill",
      );
      const search = tools.find((t) => t.name === "skills_search")!;
      expect(textOf(await search.handler({ query: "delta" }))).toBe("No matches.");
    });
  });
});
