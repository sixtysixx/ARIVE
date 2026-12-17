import { describe, expect, test } from "bun:test";
import {
  renderCommandFile,
  commandPath,
  nativeCommandClients,
  isManagedCommandFile,
} from "../src/cli/commands.js";
import type { PromptDef } from "../src/local/prompts.js";

const prompt: PromptDef = {
  name: "test-prompt",
  description: 'A "test" prompt',
  arguments: [{ name: "arg1", description: "an arg" }],
  render: () => [
    { role: "user", content: { type: "text", text: "hello ${arg1}" } },
  ],
};

describe("commands coverage", () => {
  test("renderCommandFile claude-code", () => {
    const file = renderCommandFile("claude-code", prompt);
    expect(file).toBeDefined();
    expect(file!.client).toBe("claude-code");
    expect(file!.name).toBe("arive-test-prompt");
    expect(file!.content).toContain("<!-- arive:managed -->");
    expect(file!.content).toContain('description: A \\"test\\" prompt');
  });

  test("renderCommandFile codex", () => {
    const file = renderCommandFile("codex", prompt);
    expect(file!.client).toBe("codex");
    expect(file!.content).toContain("# arive:managed");
    expect(file!.content).toContain('description = "A \\"test\\" prompt"');
    expect(file!.content).toContain('prompt = """');
  });

  test("renderCommandFile gemini-cli", () => {
    const file = renderCommandFile("gemini-cli", prompt);
    expect(file!.client).toBe("gemini-cli");
    expect(file!.content).toContain("# arive:managed");
  });

  test("renderCommandFile opencode", () => {
    const file = renderCommandFile("opencode", prompt);
    expect(file!.client).toBe("opencode");
    expect(file!.content).toContain("<!-- arive:managed -->");
  });

  test("commandPath for each client", () => {
    const homes = {
      userProfile: "/home/user",
      xdgConfig: "/home/user/.config",
      codexHome: "/home/user/.codex",
    };
    expect(commandPath("claude-code", "foo", homes)).toBe(
      "/home/user/.claude/commands/arive-foo.md",
    );
    expect(commandPath("codex", "foo", homes)).toBe(
      "/home/user/.codex/prompts/arive-foo.md",
    );
    expect(commandPath("gemini-cli", "foo", homes)).toBe(
      "/home/user/.gemini/commands/arive-foo.toml",
    );
    expect(commandPath("opencode", "foo", homes)).toBe(
      "/home/user/.config/opencode/command/arive-foo.md",
    );
  });

  test("nativeCommandClients returns four clients", () => {
    expect(nativeCommandClients()).toEqual([
      "claude-code",
      "codex",
      "gemini-cli",
      "opencode",
    ]);
  });

  test("isManagedCommandFile detects markers", () => {
    expect(isManagedCommandFile("<!-- arive:managed -->")).toBe(true);
    expect(isManagedCommandFile("# arive:managed")).toBe(true);
    expect(isManagedCommandFile("plain content")).toBe(false);
    expect(isManagedCommandFile("")).toBe(false);
  });
});
