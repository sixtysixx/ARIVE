import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface HomePaths {
  userProfile: string;
  appData: string;
  localAppData: string;
  xdgConfig: string;
  piAgentHome: string;
  ompAgentHome?: string;
  omoHome?: string;
  hermesHome?: string;
  codexHome?: string;
  copilotHome?: string;
  grokHome?: string;
  clineDir?: string;
  kimiHome?: string;
  junieHome?: string;
  freebuffHome?: string;
}

function expandTildePath(
  raw: string | undefined,
  userProfile: string,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed === "~") return userProfile;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(userProfile, trimmed.slice(2));
  }
  return trimmed;
}

export function defaultHermesRoot(
  platform: NodeJS.Platform,
  userProfile: string,
  localAppData: string,
): string {
  return platform === "win32"
    ? path.join(localAppData, "hermes")
    : path.join(userProfile, ".hermes");
}

export function vscodeUserDirFor(
  platform: NodeJS.Platform,
  homes: Required<HomePaths>,
): string {
  if (platform === "win32") return path.join(homes.appData, "Code", "User");
  if (platform === "darwin")
    return path.join(
      homes.userProfile,
      "Library",
      "Application Support",
      "Code",
      "User",
    );
  return path.join(homes.xdgConfig, "Code", "User");
}

export function gooseConfigFor(
  platform: NodeJS.Platform,
  homes: Required<HomePaths>,
): string {
  if (platform === "win32")
    return path.join(homes.appData, "Block", "goose", "config", "config.yaml");
  if (platform === "darwin")
    return path.join(homes.userProfile, ".config", "goose", "config.yaml");
  return path.join(homes.xdgConfig, "goose", "config.yaml");
}

export function zedDirFor(
  platform: NodeJS.Platform,
  homes: Required<HomePaths>,
): string {
  if (platform === "win32") return path.join(homes.appData, "Zed");
  if (platform === "darwin")
    return path.join(
      homes.userProfile,
      "Library",
      "Application Support",
      "Zed",
    );
  return path.join(homes.xdgConfig, "zed");
}

function resolveHermesRoot(userProfile: string, localAppData: string): string {
  const envHome = expandTildePath(process.env.HERMES_HOME, userProfile);
  const root =
    envHome ?? defaultHermesRoot(process.platform, userProfile, localAppData);
  const activeProfileFile = path.join(root, "active_profile");
  if (
    path.basename(path.dirname(root)) === "profiles" ||
    !fs.existsSync(activeProfileFile)
  ) {
    return root;
  }
  try {
    const profile = fs
      .readFileSync(activeProfileFile, "utf8")
      .trim()
      .toLowerCase();
    if (!profile || profile === "default") return root;
    if (/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile))
      return path.join(root, "profiles", profile);
  } catch {
    // fall back to root if unreadable
  }
  return root;
}

function resolveOmpAgentHome(userProfile: string): string {
  const piCodingDir = expandTildePath(
    process.env.PI_CODING_AGENT_DIR,
    userProfile,
  );
  if (
    piCodingDir &&
    path.basename(path.dirname(piCodingDir)).toLowerCase() === ".omp"
  ) {
    return piCodingDir;
  }
  const ompProfile = (
    process.env.OMP_PROFILE ??
    process.env.PI_PROFILE ??
    ""
  ).trim();
  if (ompProfile && ompProfile !== "default") {
    return path.join(userProfile, ".omp", "profiles", ompProfile, "agent");
  }
  return path.join(userProfile, ".omp", "agent");
}

function resolveOmoHome(userProfile: string): string {
  return (
    expandTildePath(process.env.OMO_HOME, userProfile) ??
    path.join(userProfile, ".omo")
  );
}

export function defaultHomePaths(): HomePaths {
  const userProfile =
    process.env.USERPROFILE || process.env.HOME || os.homedir();
  const appData =
    process.env.APPDATA || path.join(userProfile, "AppData", "Roaming");
  const localAppData =
    process.env.LOCALAPPDATA || path.join(userProfile, "AppData", "Local");
  const xdgConfig =
    expandTildePath(process.env.XDG_CONFIG_HOME, userProfile) ||
    path.join(userProfile, ".config");
  const piAgentHome =
    expandTildePath(process.env.PI_CODING_AGENT_DIR, userProfile) ||
    path.join(userProfile, ".pi", "agent");
  return {
    userProfile,
    appData,
    localAppData,
    xdgConfig,
    piAgentHome,
    ompAgentHome: resolveOmpAgentHome(userProfile),
    omoHome: resolveOmoHome(userProfile),
    hermesHome: resolveHermesRoot(userProfile, localAppData),
    codexHome:
      expandTildePath(process.env.CODEX_HOME, userProfile) ||
      path.join(userProfile, ".codex"),
    copilotHome:
      expandTildePath(process.env.COPILOT_HOME, userProfile) ||
      path.join(userProfile, ".copilot"),
    grokHome:
      expandTildePath(process.env.GROK_HOME, userProfile) ||
      path.join(userProfile, ".grok"),
    clineDir:
      expandTildePath(process.env.CLINE_DIR, userProfile) ||
      path.join(userProfile, ".cline"),
    kimiHome:
      expandTildePath(process.env.KIMI_CODE_HOME, userProfile) ||
      path.join(userProfile, ".kimi-code"),
    junieHome:
      expandTildePath(process.env.JUNIE_HOME, userProfile) ||
      path.join(userProfile, ".junie"),
    freebuffHome:
      expandTildePath(process.env.FREEBUFF_HOME, userProfile) ||
      path.join(userProfile, ".freebuff"),
  };
}

export function resolvedHomes(homes: HomePaths): Required<HomePaths> {
  return {
    ...homes,
    ompAgentHome:
      homes.ompAgentHome ?? path.join(homes.userProfile, ".omp", "agent"),
    omoHome: homes.omoHome ?? path.join(homes.userProfile, ".omo"),
    hermesHome:
      homes.hermesHome ??
      defaultHermesRoot(
        process.platform,
        homes.userProfile,
        homes.localAppData,
      ),
    codexHome: homes.codexHome ?? path.join(homes.userProfile, ".codex"),
    copilotHome: homes.copilotHome ?? path.join(homes.userProfile, ".copilot"),
    grokHome: homes.grokHome ?? path.join(homes.userProfile, ".grok"),
    clineDir: homes.clineDir ?? path.join(homes.userProfile, ".cline"),
    kimiHome: homes.kimiHome ?? path.join(homes.userProfile, ".kimi-code"),
    junieHome: homes.junieHome ?? path.join(homes.userProfile, ".junie"),
    freebuffHome:
      homes.freebuffHome ?? path.join(homes.userProfile, ".freebuff"),
  };
}
