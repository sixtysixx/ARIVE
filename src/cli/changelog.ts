import { readFileSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";

export interface ChangelogDiff {
  fromVersion?: string;
  toVersion?: string;
  hasChanges: boolean;
  text: string;
}

function findPackageRoot(): string | undefined {
  let dir = process.cwd();
  for (;;) {
    try {
      const pkg = JSON.parse(
        readFileSync(path.join(dir, "package.json"), "utf8"),
      ) as { name?: string };
      if (pkg.name === "arive-mcp") return dir;
    } catch {
      // not a package root here
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  try {
    let dir = import.meta.dir;
    for (;;) {
      try {
        const pkg = JSON.parse(
          readFileSync(path.join(dir, "package.json"), "utf8"),
        ) as { name?: string };
        if (pkg.name === "arive-mcp") return dir;
      } catch {
        // not a package root here
      }
      const parent = path.dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
  } catch {
    return undefined;
  }
}

function readChangelog(root: string): string | undefined {
  try {
    return readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  } catch {
    return undefined;
  }
}

function sectionOf(changelog: string, version: string): string | undefined {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## ${version}`));
  if (start === -1) return undefined;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+\S/.test(lines[i]!)) break;
    out.push(lines[i]!);
  }
  return out.join("\n").trim() || undefined;
}

export function compareChangelog(
  root?: string,
  readChangelogFile?: (root: string) => string | undefined,
  readPackageJson?: (root: string) => string | undefined,
): ChangelogDiff {
  const dir = root ?? findPackageRoot();
  if (!dir) return { hasChanges: false, text: "" };
  const changelog = readChangelogFile?.(dir) ?? readChangelog(dir);
  if (!changelog) return { hasChanges: false, text: "" };
  try {
    const pkgText =
      readPackageJson?.(dir) ??
      readFileSync(path.join(dir, "package.json"), "utf8");
    const pkg = JSON.parse(pkgText) as { version?: string };
    const toVersion = pkg.version;
    const fromSection = sectionOf(changelog, toVersion ?? "");
    if (!fromSection) return { hasChanges: false, text: "" };
    return {
      toVersion,
      hasChanges: true,
      text: `# Changelog for version ${toVersion}\n\n${fromSection}`,
    };
  } catch {
    return { hasChanges: false, text: "" };
  }
}

export function formatChangelogDiff(diff: ChangelogDiff): string[] {
  const lines = ["─── Changelog ───"];
  if (diff.fromVersion)
    lines.push(`Version ${diff.fromVersion} → ${diff.toVersion}`);
  else if (diff.toVersion) lines.push(`Version ${diff.toVersion}`);
  return [...lines, diff.text];
}

export function readStoredUpdateVersion(root?: string): string | undefined {
  const dir = root ?? findPackageRoot();
  if (!dir) return undefined;
  try {
    const stored = readFileSync(
      path.join(dir, ".arive", "update-version"),
      "utf8",
    ).trim();
    return stored || undefined;
  } catch {
    return undefined;
  }
}

export function writeStoredUpdateVersion(
  version: string | undefined,
  root?: string,
): void {
  const dir = root ?? findPackageRoot();
  if (!dir) return;
  try {
    mkdirSync(path.join(dir, ".arive"), { recursive: true });
    if (version) {
      writeFileSync(
        path.join(dir, ".arive", "update-version"),
        version + "\n",
        "utf8",
      );
    } else {
      rmSync(path.join(dir, ".arive", "update-version"), { force: true });
    }
  } catch {
    // best effort
  }
}
