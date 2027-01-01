import { compareChangelog, formatChangelogDiff } from "./changelog.js";
import { VERSION, isNewerVersion } from "../core/version.js";

export type UpdateChannel = "master" | "beta";

export interface UpdateOptions {
  branch?: string;
  channel?: UpdateChannel;
  dryRun?: boolean;
  runner?: (
    cmd: string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  fetcher?: (
    url: string,
  ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
}

async function defaultUpdateRunner(
  cmd: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

export async function resolveRemoteCommit(
  target: string | undefined,
  runner: (cmd: string[]) => Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>,
): Promise<string | undefined> {
  const ref = target ? `refs/heads/${target}` : "HEAD";
  const res = await runner([
    "git",
    "ls-remote",
    "https://github.com/sixtysixx/ARIVE.git",
    ref,
  ]);
  if (res.exitCode !== 0) return undefined;
  const sha = res.stdout.trim().split(/\s+/)[0];
  return sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha : undefined;
}
export async function resolveRemoteVersion(
  target: string | undefined,
  fetcher: (
    url: string,
  ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>,
): Promise<string | undefined> {
  const ref = target ?? "master";
  try {
    const res = await fetcher(
      `https://raw.githubusercontent.com/sixtysixx/ARIVE/${ref}/package.json`,
    );
    if (!res.ok) return undefined;
    const pkg = (await res.json()) as { version?: string };
    return typeof pkg.version === "string" ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

export async function runUpdate(options: UpdateOptions = {}): Promise<string> {
  const target = options.branch ?? options.channel;
  const runner = options.runner ?? defaultUpdateRunner;
  const remoteVersion = await resolveRemoteVersion(
    target,
    options.fetcher ?? fetch,
  );
  if (remoteVersion && !isNewerVersion(remoteVersion, VERSION)) {
    const onMain = !target || target === "master" || target === "main";
    return onMain
      ? "No update available, maybe switch branches?"
      : "No update is available.";
  }
  const resolvedSha = await resolveRemoteCommit(target, runner);
  const ref = resolvedSha ?? target;
  const pkgSpec = ref
    ? `github:sixtysixx/ARIVE#${ref}`
    : "github:sixtysixx/ARIVE";
  const cmd = ["bun", "add", "-g", "--no-cache", pkgSpec];

  if (options.dryRun) {
    return [
      "arive update (dry-run — no changes made)",
      `  Would run: ${cmd.join(" ")}`,
    ].join("\n");
  }

  const result = await runner(cmd);
  if (result.exitCode !== 0) {
    const detail =
      result.stderr.trim() ||
      result.stdout.trim() ||
      `exit code ${result.exitCode}`;
    throw new Error(`arive update failed: ${detail}`);
  }

  const lines = [
    "arive update",
    `  ✔ ${cmd.join(" ")}`,
    ...formatChangelogDiff(compareChangelog()),
  ];
  const out = result.stdout.trim();
  if (out) lines.push(out);
  return lines.join("\n");
}
