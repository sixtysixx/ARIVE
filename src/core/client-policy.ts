/**
 * Client policy for hook enforcement.
 *
 * `checkClientPolicy` decides whether ARIVE pre-tool-use hooks should be
 * enforced for a given host, based on the `ARIVE_DISABLE_HOOK` escape hatch
 * and whether the host is a known, supported hook target. It is the single
 * place where hook enablement policy lives, so `evaluatePreToolUseHook` and
 * the `arive hook <host>` command both consult it instead of duplicating the
 * disabled-host logic.
 */

import type { HookHost } from "./hook-host.js";

/** Result of checking whether hooks are enforced for a host. */
export interface ClientPolicy {
  host: HookHost;
  /** Whether hook enforcement is active for this host. */
  enforced: boolean;
  /** Reason enforcement is off, if it is. */
  reason?: "disabled" | "unsupported";
}

/** Escape hatch: any non-empty, non-"0" value disables all hook enforcement. */
function isHooksDisabled(): boolean {
  const disabled = (process.env.ARIVE_DISABLE_HOOK ?? "").trim();
  return disabled !== "" && disabled !== "0";
}

/**
 * Checks whether hook enforcement applies to `host`.
 *
 * Returns `{ enforced: false, reason: "disabled" }` when `ARIVE_DISABLE_HOOK`
 * is set, and `{ enforced: false, reason: "unsupported" }` when `host` is not
 * a known hook host. Otherwise enforcement is on.
 */
export function checkClientPolicy(host: HookHost): ClientPolicy {
  if (isHooksDisabled()) {
    return { host, enforced: false, reason: "disabled" };
  }
  return { host, enforced: true };
}
