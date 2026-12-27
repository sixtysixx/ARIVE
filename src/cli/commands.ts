import type { PromptDef } from "../local/prompts.js";

const MANAGED_MARKER = "<!-- arive:managed -->";
const TOML_MANAGED_MARKER = "# arive:managed";

export type NativeCommandClient =
  | "claude-code"
  | "codex"
  | "gemini-cli"
  | "opencode";

export interface CommandFile {
  client: string;
  name: string;
  path: string;
  content: string;
}

/** Prompt names already carry the `arive-` prefix; never double it. */
export function commandFileName(promptName: string): string {
  return promptName.startsWith("arive-") ? promptName : `arive-${promptName}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function yamlDescription(text: string): string {
  return JSON.stringify(oneLine(text));
}

function tomlDescription(text: string): string {
  return `"${oneLine(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function tomlPromptBody(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"');
}

function renderBody(
  client: NativeCommandClient,
  prompt: PromptDef,
): string {
  const args = prompt.arguments ?? [];
  if (!args.length) return prompt.render({})[0].content.text;
  const placeholder = client === "gemini-cli" ? "{{args}}" : "$ARGUMENTS";
  const values = Object.fromEntries(args.map((a) => [a.name, placeholder]));
  return prompt.render(values)[0].content.text;
}

export function renderCommandFile(
  client: NativeCommandClient,
  prompt: PromptDef,
): CommandFile | undefined {
  const name = commandFileName(prompt.name);
  const body = renderBody(client, prompt);

  switch (client) {
    case "claude-code":
    case "codex":
    case "opencode":
      return {
        client,
        name,
        path: "",
        content: `---\ndescription: ${yamlDescription(prompt.description)}\n---\n${MANAGED_MARKER}\n${body}\n`,
      };
    case "gemini-cli":
      return {
        client,
        name,
        path: "",
        content: `${TOML_MANAGED_MARKER}\ndescription = ${tomlDescription(prompt.description)}\nprompt = """${tomlPromptBody(body)}"""\n`,
      };
  }
}

export function commandPath(
  client: NativeCommandClient,
  promptName: string,
  homes: { userProfile: string; xdgConfig: string; codexHome?: string },
): string {
  const name = commandFileName(promptName);
  switch (client) {
    case "claude-code":
      return `${homes.userProfile}/.claude/commands/${name}.md`;
    case "codex":
      return `${homes.codexHome ?? ""}/prompts/${name}.md`;
    case "gemini-cli":
      return `${homes.userProfile}/.gemini/commands/${name}.toml`;
    case "opencode":
      return `${homes.xdgConfig}/opencode/command/${name}.md`;
  }
}

export function nativeCommandClients(): NativeCommandClient[] {
  return ["claude-code", "codex", "gemini-cli", "opencode"];
}

export function isManagedCommandFile(content: string): boolean {
  return (
    content.includes(MANAGED_MARKER) || content.includes(TOML_MANAGED_MARKER)
  );
}
