import { describe, expect, test } from "bun:test";
import {
  renderCommandFile,
  commandPath,
  nativeCommandClients,
  isManagedCommandFile,
} from "../src/cli/commands.js";
import { PROMPTS } from "../src/local/prompts.js";

describe("renderCommandFile", () => {
  test("renders claude-code command with managed marker", () => {
    const out = renderCommandFile("claude-code", PROMPTS[0]);
    expect(out).toBeDefined();
    expect(out!.content).toContain("<!-- arive:managed -->");
    expect(out!.content).toContain("description:");
    expect(out!.name).toBe(`arive-${PROMPTS[0].name}`);
  });

  test("renders codex command with managed marker", () => {
    const out = renderCommandFile("codex", PROMPTS[0]);
    expect(out).toBeDefined();
    expect(out!.content).toContain("# arive:managed");
    expect(out!.content).toContain('prompt = """');
  });

  test("renders gemini-cli command with managed marker", () => {
    const out = renderCommandFile("gemini-cli", PROMPTS[0]);
    expect(out).toBeDefined();
    expect(out!.content).toContain("# arive:managed");
    expect(out!.content).toContain('prompt = """');
  });

  test("renders opencode command with managed marker", () => {
    const out = renderCommandFile("opencode", PROMPTS[0]);
    expect(out).toBeDefined();
    expect(out!.content).toContain("<!-- arive:managed -->");
  });

  test("every prompt renders for every native client", () => {
    for (const client of nativeCommandClients()) {
      for (const prompt of PROMPTS) {
        const out = renderCommandFile(client as any, prompt);
        expect(out).toBeDefined();
        expect(out!.name).toBe(`arive-${prompt.name}`);
      }
    }
  });

  test("commandPath produces expected paths", () => {
    const homes = {
      userProfile: "/home/user",
      xdgConfig: "/home/user/.config",
      codexHome: "/home/user/.codex",
    };
    expect(commandPath("claude-code", "arive-orient", homes)).toBe(
      "/home/user/.claude/commands/arive-arive-orient.md",
    );
    expect(commandPath("codex", "arive-debug", homes)).toBe(
      "/home/user/.codex/prompts/arive-arive-debug.md",
    );
    expect(commandPath("gemini-cli", "arive-search", homes)).toBe(
      "/home/user/.gemini/commands/arive-arive-search.toml",
    );
    expect(commandPath("opencode", "arive-suggest-pattern", homes)).toBe(
      "/home/user/.config/opencode/command/arive-arive-suggest-pattern.md",
    );
  });

  test("isManagedCommandFile detects markers", () => {
    expect(isManagedCommandFile("<!-- arive:managed -->\nfoo")).toBe(true);
    expect(isManagedCommandFile("# arive:managed\nfoo")).toBe(true);
    expect(isManagedCommandFile("just a regular file")).toBe(false);
  });
});
