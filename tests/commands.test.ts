import { describe, expect, test } from "bun:test";
import {
  renderCommandFile,
  commandPath,
  commandFileName,
  nativeCommandClients,
  isManagedCommandFile,
} from "../src/cli/commands.js";
import { PROMPTS, type PromptDef } from "../src/local/prompts.js";

const EXPECTED_PROMPTS = [
  "arive-orient",
  "arive-debug",
  "arive-search",
  "arive-suggest-pattern",
  "arive-guard",
  "arive-status",
];

describe("prompt definitions", () => {
  test("exposes the six normative slash commands in order", () => {
    expect(PROMPTS.map((p) => p.name)).toEqual(EXPECTED_PROMPTS);
    expect(new Set(PROMPTS.map((p) => p.name)).size).toBe(PROMPTS.length);
  });

  test("every prompt has a description, a renderer, and names a tool", () => {
    const knownTools = [
      "arive_capabilities",
      "arive_reasoned_debug",
      "rag_query",
      "search_query",
      "suggest_pattern",
      "arive_guard",
      "arive_status",
    ];
    for (const prompt of PROMPTS) {
      expect(prompt.description.trim().length).toBeGreaterThan(0);
      const args = Object.fromEntries(
        (prompt.arguments ?? []).map((a) => [a.name, "sample"]),
      );
      const messages = prompt.render(args);
      expect(messages.length).toBeGreaterThan(0);
      const text = messages[0]!.content.text;
      expect(knownTools.some((tool) => text.includes(tool))).toBe(true);
    }
  });

  test("quotes and newlines in arguments stay valid JSON in prompt payloads", () => {
    const debug = PROMPTS.find((p) => p.name === "arive-debug")!;
    const text = debug.render({ symptom: 'say "hi"\nnow' })[0]!.content.text;
    const match = text.match(/with (\{.*?\})\. Follow/);
    expect(match).not.toBeNull();
    expect(JSON.parse(match![1]!)).toEqual({ symptom: 'say "hi"\nnow' });
    for (const name of ["arive-suggest-pattern", "arive-guard"]) {
      const prompt = PROMPTS.find((p) => p.name === name)!;
      const argName = prompt.arguments![0]!.name;
      const rendered = prompt.render({ [argName]: 'a "b"\nc' })[0]!.content
        .text;
      expect(rendered).toContain('\\"b\\"');
    }
  });

  test("argument-bearing prompts mark their arguments required", () => {
    for (const prompt of PROMPTS) {
      if (prompt.arguments?.length) {
        for (const arg of prompt.arguments) expect(arg.required).toBe(true);
      }
    }
  });
});

describe("renderCommandFile", () => {
  test("renders markdown clients with frontmatter and managed marker", () => {
    for (const client of ["claude-code", "codex", "opencode"] as const) {
      const out = renderCommandFile(client, PROMPTS[1]!);
      expect(out).toBeDefined();
      expect(out!.name).toBe("arive-debug");
      expect(out!.content.startsWith("---\ndescription: ")).toBe(true);
      expect(out!.content).toContain("\n---\n<!-- arive:managed -->\n");
      expect(out!.content).toContain("$ARGUMENTS");
    }
  });

  test("renders gemini-cli commands as TOML with {{args}}", () => {
    const out = renderCommandFile("gemini-cli", PROMPTS[1]!);
    expect(out).toBeDefined();
    expect(out!.name).toBe("arive-debug");
    expect(out!.content).toContain("# arive:managed");
    expect(out!.content).toContain('description = "');
    expect(out!.content).toContain('prompt = """');
    expect(out!.content).toContain("{{args}}");
  });

  test("no-argument prompts emit no placeholder", () => {
    const status = PROMPTS.find((p) => p.name === "arive-status")!;
    for (const client of nativeCommandClients()) {
      const out = renderCommandFile(client as any, status)!;
      expect(out.content).not.toContain("$ARGUMENTS");
      expect(out.content).not.toContain("{{args}}");
    }
  });

  test("every prompt renders for every native client with matching name", () => {
    for (const client of nativeCommandClients()) {
      for (const prompt of PROMPTS) {
        const out = renderCommandFile(client as any, prompt)!;
        expect(out).toBeDefined();
        expect(out.name).toBe(prompt.name);
        expect(out.content).toContain(prompt.description);
      }
    }
  });

  test("escapes quotes, backslashes, and newlines in descriptions and bodies", () => {
    const tricky: PromptDef = {
      name: "arive-tricky",
      description: 'Line one\n"A" \\ prompt',
      arguments: [{ name: "x", description: "x", required: true }],
      render: (a) => [
        {
          role: "user",
          content: { type: "text", text: `body ${a.x ?? ""} """ \\ end` },
        },
      ],
    };
    const md = renderCommandFile("claude-code", tricky)!;
    expect(md.content).toContain('description: "Line one \\"A\\" \\\\ prompt"');
    expect(md.content).not.toContain("Line one\n");

    const toml = renderCommandFile("gemini-cli", tricky)!;
    expect(toml.content).toContain(
      'description = "Line one \\"A\\" \\\\ prompt"',
    );
    expect(toml.content).toContain(
      'prompt = """body {{args}} \\"\\"\\" \\\\ end"""',
    );
  });
});

describe("commandPath and naming", () => {
  test("commandFileName avoids doubling the arive prefix", () => {
    expect(commandFileName("arive-orient")).toBe("arive-orient");
    expect(commandFileName("custom")).toBe("arive-custom");
  });

  test("commandPath produces expected paths for real prompts", () => {
    const homes = {
      userProfile: "/home/user",
      xdgConfig: "/home/user/.config",
      codexHome: "/home/user/.codex",
    };
    expect(commandPath("claude-code", "arive-orient", homes)).toBe(
      "/home/user/.claude/commands/arive-orient.md",
    );
    expect(commandPath("codex", "arive-debug", homes)).toBe(
      "/home/user/.codex/prompts/arive-debug.md",
    );
    expect(commandPath("gemini-cli", "arive-search", homes)).toBe(
      "/home/user/.gemini/commands/arive-search.toml",
    );
    expect(commandPath("opencode", "arive-suggest-pattern", homes)).toBe(
      "/home/user/.config/opencode/command/arive-suggest-pattern.md",
    );
    expect(
      commandPath("codex", "arive-guard", { ...homes, codexHome: undefined }),
    ).toBe("/prompts/arive-guard.md");
  });

  test("isManagedCommandFile detects markers", () => {
    expect(isManagedCommandFile("<!-- arive:managed -->\nfoo")).toBe(true);
    expect(isManagedCommandFile("# arive:managed\nfoo")).toBe(true);
    expect(isManagedCommandFile("just a regular file")).toBe(false);
  });
});
