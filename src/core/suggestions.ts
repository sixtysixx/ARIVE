import type { SuggestionSpec } from "./suggest.js";
import {
  localSpecs,
  type SuggestionIndex,
  type SuggestionRuntime,
} from "./suggest.js";

export {
  localSpecs,
  SuggestionIndex,
  type SuggestionRuntime,
} from "./suggest.js";

/**
 * Downstream roles. The tool is the namespace plus a candidate list: the
 * live route table decides which synonym the server actually exposed.
 */
export const DOWNSTREAM_SUGGESTIONS: SuggestionSpec[] = [
  {
    role: "think.step",
    tool: "think:*",
    useWhen: "reason step by step before acting",
    aliases: ["sequentialthinking", "sequential_thinking", "think"],
  },
  {
    role: "dap.breakpoint",
    tool: "dap:*",
    useWhen: "set a breakpoint before launching the debugger",
    aliases: ["set_breakpoint", "add_breakpoint", "setbreakpoint"],
  },
  {
    role: "dap.launch",
    tool: "dap:*",
    useWhen: "launch or attach the program under the debugger",
    aliases: ["launch", "attach", "start"],
  },
  {
    role: "dap.continue",
    tool: "dap:*",
    useWhen: "resume execution to the next stop",
    aliases: ["continue", "resume", "run"],
  },
  {
    role: "dap.stack",
    tool: "dap:*",
    useWhen: "inspect the call stack at the current stop",
    aliases: ["stack_trace", "get_stack_trace", "stacktrace"],
  },
  {
    role: "dap.variables",
    tool: "dap:*",
    useWhen: "inspect variables and scopes at the current stop",
    aliases: ["variables", "get_variables", "scopes"],
  },
  {
    role: "dap.terminate",
    tool: "dap:*",
    useWhen: "end the debug session",
    aliases: ["terminate", "disconnect", "stop", "close"],
  },
  {
    role: "mem.remember",
    tool: "mem:*",
    useWhen: "persist a decision, rule, or finding across sessions",
    aliases: ["remember"],
  },
  {
    role: "lh.start",
    tool: "lh:*",
    useWhen:
      "hand a multi-round or unattended task to the manager/executor/auditor loop",
    aliases: ["start_run", "lh_start_run"],
  },
  {
    role: "lh.status",
    tool: "lh:*",
    useWhen:
      "poll a run; steer it with lh_inject_feedback and stop it with lh_stop_run",
    aliases: ["run_status", "lh_run_status"],
  },
  {
    role: "lh.feedback",
    tool: "lh:*",
    useWhen: "queue steering feedback for the next round gate",
    aliases: ["inject_feedback", "lh_inject_feedback"],
  },
  {
    role: "lh.stop",
    tool: "lh:*",
    useWhen: "stop a long-horizon run",
    aliases: ["stop_run", "lh_stop_run"],
  },
];
