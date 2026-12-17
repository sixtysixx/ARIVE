import type { PromptDef } from "../local/prompts.js";

const MANAGED_MARKER = "<!-- arive:managed -->";

export interface CommandFile {
  client: string;
  name: string;
  path: string;
  content: string;
}

export function renderCommandFile(
  client: "claude-code" | "codex" | "gemini-cli" | "opencode",
  prompt: PromptDef,
): CommandFile | undefined {
  const safeDesc = prompt.description.replace(/"/g, '\\"');
  const args = prompt.arguments ?? [];
  const argNames = args.map((a) => a.name);

  switch (client) {
    case "claude-code": {
      const placeholders = argNames.map((n) => `$${n}`).join(" ");
      const body = prompt.render({})[0].content.text;
      return {
        client,
        name: `arive-${prompt.name}`,
        path: "",
        content: `---\ndescription: ${safeDesc}\n---\n${MANAGED_MARKER}\n${body}`,
      };
    }
    case "codex": {
      const body = prompt.render({})[0].content.text;
      return {
        client,
        name: `arive-${prompt.name}`,
        path: "",
        content: `# arive:managed\ndescription = "${safeDesc}"\nprompt = """${body}"""\n`,
      };
    }
    case "gemini-cli": {
      const body = prompt.render({})[0].content.text;
      return {
        client,
        name: `arive-${prompt.name}`,
        path: "",
        content: `# arive:managed\ndescription = "${safeDesc}"\nprompt = """${body}"""\n`,
      };
    }
    case "opencode": {
      const body = prompt.render({})[0].content.text;
      return {
        client,
        name: `arive-${prompt.name}`,
        path: "",
        content: `${MANAGED_MARKER}\n${body}`,
      };
    }
  }
}

export function commandPath(
  client: "claude-code" | "codex" | "gemini-cli" | "opencode",
  promptName: string,
  homes: { userProfile: string; xdgConfig: string; codexHome?: string },
): string {
  switch (client) {
    case "claude-code":
      return `${homes.userProfile}/.claude/commands/arive-${promptName}.md`;
    case "codex":
      return `${homes.codexHome ?? ""}/prompts/arive-${promptName}.md`;
    case "gemini-cli":
      return `${homes.userProfile}/.gemini/commands/arive-${promptName}.toml`;
    case "opencode":
      return `${homes.xdgConfig}/opencode/command/arive-${promptName}.md`;
  }
}

export function nativeCommandClients(): string[] {
  return ["claude-code", "codex", "gemini-cli", "opencode"];
}

export function isManagedCommandFile(content: string): boolean {
  return content.includes(MANAGED_MARKER) || content.includes("# arive:managed");
}
