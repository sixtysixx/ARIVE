import { describe, expect, test } from "bun:test";
import { CLIENT_HOOK_SUPPORT, type HookHost } from "../src/core/hook-host.js";
import { checkClientPolicy } from "../src/core/client-policy.js";
import { defaultHomePaths } from "../src/cli/paths.js";
import { detectTargets } from "../src/cli/targets.js";

describe("CLIENT_HOOK_SUPPORT", () => {
  test("every known host has a support entry", () => {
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
    ];
    for (const host of hosts) {
      expect(CLIENT_HOOK_SUPPORT[host]).toBeDefined();
      expect(CLIENT_HOOK_SUPPORT[host]!.host).toBe(host);
      expect(["json", "yaml", "managed-ts"]).toContain(
        CLIENT_HOOK_SUPPORT[host]!.format,
      );
      expect(["decision", "hookSpecificOutput", "action"]).toContain(
        CLIENT_HOOK_SUPPORT[host]!.denyShape,
      );
      expect(typeof CLIENT_HOOK_SUPPORT[host]!.timeout).toBe("number");
    }
  });

  test("allow responses are valid JSON", () => {
    for (const host of Object.keys(CLIENT_HOOK_SUPPORT) as HookHost[]) {
      const support = CLIENT_HOOK_SUPPORT[host];
      expect(() => JSON.parse(support.allow)).not.toThrow();
    }
  });

  test("deny shapes produce the expected response keys", () => {
    const decisionHosts: HookHost[] = ["antigravity", "gemini-cli"];
    for (const h of decisionHosts) {
      expect(CLIENT_HOOK_SUPPORT[h].denyShape).toBe("decision");
    }
    expect(CLIENT_HOOK_SUPPORT["hermes"].denyShape).toBe("action");
    expect(CLIENT_HOOK_SUPPORT["claude-code"].denyShape).toBe(
      "hookSpecificOutput",
    );
  });

  test("every AgentTarget.id that is a HookHost has a classification", () => {
    const targets = detectTargets(defaultHomePaths());
    const ids = new Set(targets.map((t) => t.id));
    for (const id of ids) {
      if (id in CLIENT_HOOK_SUPPORT) {
        expect(CLIENT_HOOK_SUPPORT[id as HookHost]).toBeDefined();
      }
    }
  });
});

describe("checkClientPolicy", () => {
  test("enforces by default for every known host", () => {
    for (const host of Object.keys(CLIENT_HOOK_SUPPORT) as HookHost[]) {
      const policy = checkClientPolicy(host);
      expect(policy.enforced).toBe(true);
      expect(policy.reason).toBeUndefined();
    }
  });

  test("disables when ARIVE_DISABLE_HOOK is set", () => {
    process.env.ARIVE_DISABLE_HOOK = "1";
    try {
      for (const host of Object.keys(CLIENT_HOOK_SUPPORT) as HookHost[]) {
        const policy = checkClientPolicy(host);
        expect(policy.enforced).toBe(false);
        expect(policy.reason).toBe("disabled");
      }
    } finally {
      delete process.env.ARIVE_DISABLE_HOOK;
    }
  });

  test("does not disable when ARIVE_DISABLE_HOOK=0", () => {
    process.env.ARIVE_DISABLE_HOOK = "0";
    try {
      const policy = checkClientPolicy("claude-code");
      expect(policy.enforced).toBe(true);
    } finally {
      delete process.env.ARIVE_DISABLE_HOOK;
    }
  });
});
