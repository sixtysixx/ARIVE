import { describe, expect, test, afterEach } from "bun:test";
import { checkClientPolicy } from "../src/core/client-policy.js";
import type { HookHost } from "../src/core/hook-host.js";

describe("client-policy coverage", () => {
  const orig = process.env.ARIVE_DISABLE_HOOK;

  afterEach(() => {
    if (orig === undefined) delete process.env.ARIVE_DISABLE_HOOK;
    else process.env.ARIVE_DISABLE_HOOK = orig;
  });

  test("enforced by default", () => {
    delete process.env.ARIVE_DISABLE_HOOK;
    const policy = checkClientPolicy("claude-code");
    expect(policy.enforced).toBe(true);
    expect(policy.reason).toBeUndefined();
    expect(policy.host).toBe("claude-code");
  });

  test("disabled via ARIVE_DISABLE_HOOK", () => {
    process.env.ARIVE_DISABLE_HOOK = "1";
    const policy = checkClientPolicy("claude-code");
    expect(policy.enforced).toBe(false);
    expect(policy.reason).toBe("disabled");
  });

  test("disabled via non-empty non-zero value", () => {
    process.env.ARIVE_DISABLE_HOOK = "true";
    const policy = checkClientPolicy("claude-code");
    expect(policy.enforced).toBe(false);
    expect(policy.reason).toBe("disabled");
  });

  test("not disabled by \"0\"", () => {
    process.env.ARIVE_DISABLE_HOOK = "0";
    const policy = checkClientPolicy("claude-code");
    expect(policy.enforced).toBe(true);
  });

  test("not disabled by empty string", () => {
    process.env.ARIVE_DISABLE_HOOK = "";
    const policy = checkClientPolicy("claude-code");
    expect(policy.enforced).toBe(true);
  });

  test("works for all hosts", () => {
    delete process.env.ARIVE_DISABLE_HOOK;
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
      const policy = checkClientPolicy(host);
      expect(policy.enforced).toBe(true);
      expect(policy.host).toBe(host);
    }
  });
});
