import { describe, expect, test } from "bun:test";
import {
  CLIENT_HOOK_SUPPORT,
  type HookHost,
  type ClientHookSupport,
} from "../src/core/hook-host.js";

describe("hook-host coverage", () => {
  const hosts: HookHost[] = [
    "antigravity",
    "claude-code",
    "zcode",
    "gemini-cli",
    "hermes",
    "pi",
    "omp",
    "omo",
    "opencode",
    "kilo-code",
    "dsh",
    "freebuff",
    "cursor",
    "windsurf",
    "cline",
    "roo-code",
    "github-copilot-cli",
    "amp",
    "kiro-cli",
    "muse",
    "zed",
  ];

  test("all 21 hosts are present", () => {
    for (const host of hosts) {
      const support: ClientHookSupport = CLIENT_HOOK_SUPPORT[host];
      expect(support).toBeDefined();
      expect(support.host).toBe(host);
      expect(["json", "yaml", "managed-ts"]).toContain(support.format);
      expect(["decision", "hookSpecificOutput", "action"]).toContain(
        support.denyShape,
      );
      expect(typeof support.timeout).toBe("number");
      expect(typeof support.allow).toBe("string");
    }
  });

  test("JSON hosts use json format", () => {
    for (const host of [
      "antigravity",
      "claude-code",
      "zcode",
      "gemini-cli",
      "dsh",
      "freebuff",
      "cursor",
      "windsurf",
      "cline",
      "roo-code",
      "github-copilot-cli",
      "amp",
      "kiro-cli",
      "muse",
      "zed",
    ] as HookHost[]) {
      expect(CLIENT_HOOK_SUPPORT[host].format).toBe("json");
    }
  });

  test("hermes uses yaml format", () => {
    expect(CLIENT_HOOK_SUPPORT["hermes" as HookHost].format).toBe("yaml");
  });

  test("managed hosts use managed-ts format", () => {
    for (const host of [
      "pi",
      "omp",
      "omo",
      "opencode",
      "kilo-code",
    ] as HookHost[]) {
      expect(CLIENT_HOOK_SUPPORT[host].format).toBe("managed-ts");
    }
  });
});
