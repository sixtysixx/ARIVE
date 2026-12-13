import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Namespace } from "../core/config.js";
import { errorMessage, safeJson } from "../core/log.js";
import {
  isTextBlock,
  optionalNumber,
  optionalString,
  requireString,
  textResult,
  type JsonObject,
  type LocalTool,
} from "../core/results.js";

type StepStatus = "ok" | "skipped" | "failed";

export interface PipelineStep {
  step: string;
  status: StepStatus;
  detail?: string;
}

export interface PipelineDeps {
  call: (name: string, args: JsonObject) => Promise<CallToolResult>;
  find: (namespace: Namespace, candidates: string[]) => string | undefined;
  refresh: () => Promise<void>;
}

function record(
  steps: PipelineStep[],
  step: string,
  status: StepStatus,
  detail?: string,
): PipelineStep {
  const entry: PipelineStep = {
    step,
    status,
    ...(detail
      ? { detail: detail.length > 900 ? `${detail.slice(0, 900)}…` : detail }
      : {}),
  };
  steps.push(entry);
  return entry;
}

function textOf(result: CallToolResult): string {
  const text = result.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join("\n");
  return text || safeJson(result.content);
}

function unwrap(result: CallToolResult): string {
  const text = textOf(result);
  if (result.isError) throw new Error(text);
  return text;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createPipelineTools(deps: PipelineDeps): LocalTool[] {
  return [
    {
      name: "arive_reasoned_debug",
      description:
        "[ARIVE] Combine sequential reflection with DAP inspection: reason about the symptom, set breakpoints and inspect variables when a debugger is available, then store findings in memory.",
      inputSchema: {
        type: "object",
        properties: {
          symptom: {
            type: "string",
            description: "Observed failure or question.",
          },
          program: {
            type: "string",
            description: "Program to launch under the debugger.",
          },
          filePath: { type: "string", description: "File to break on." },
          breakpoints: {
            type: "array",
            items: { type: "integer" },
            description: "Line numbers to break on.",
          },
          maxSteps: { type: "integer", default: 3 },
        },
        required: ["symptom"],
      },
      handler: async (args) => {
        await deps.refresh();
        const symptom = requireString(args, "symptom", "arive_reasoned_debug");
        const steps: PipelineStep[] = [];
        const maxSteps = Math.min(
          6,
          Math.max(1, optionalNumber(args, "maxSteps") ?? 3),
        );
        const thoughts: string[] = [];

        const thinkTool = deps.find("think", [
          "sequentialthinking",
          "sequential_thinking",
          "think",
        ]);
        if (!thinkTool) {
          record(
            steps,
            "sequential_thinking",
            "skipped",
            "think namespace unavailable.",
          );
        } else {
          for (let i = 1; i <= maxSteps; i++) {
            const thought =
              i === 1
                ? `Analyze the failure: ${symptom}`
                : `Refine hypothesis after step ${i - 1}; identify the smallest experiment that discriminates the leading causes.`;
            try {
              const text = unwrap(
                await deps.call(thinkTool, {
                  thought,
                  thoughtNumber: i,
                  totalThoughts: maxSteps,
                  nextThoughtNeeded: i < maxSteps,
                }),
              );
              thoughts.push(text.slice(0, 1200));
              record(steps, `think_${i}`, "ok");
            } catch (error) {
              record(steps, `think_${i}`, "failed", errorMessage(error));
              break;
            }
          }
        }

        const program = optionalString(args, "program");
        const filePath = optionalString(args, "filePath");
        const breakpoints = Array.isArray(args.breakpoints)
          ? args.breakpoints.filter((n): n is number => typeof n === "number")
          : [];
        const observations: JsonObject = {};

        const launchTool = deps.find("dap", ["launch", "attach", "start"]);
        const breakpointTool = deps.find("dap", [
          "set_breakpoint",
          "add_breakpoint",
          "setbreakpoint",
        ]);
        const terminateTool = deps.find("dap", [
          "terminate",
          "disconnect",
          "stop",
          "close",
        ]);

        // Breakpoints must be configured before launch: adapters that bind
        // them during launch never see a breakpoint set afterwards.
        let breakpointStep: PipelineStep;
        if (breakpointTool && filePath && breakpoints.length > 0) {
          breakpointStep = record(steps, "dap_breakpoints", "ok");
          try {
            observations.breakpoints = parseJson(
              unwrap(
                await deps.call(breakpointTool, {
                  file: filePath,
                  filePath,
                  lines: breakpoints,
                  breakpoints,
                }),
              ),
            );
          } catch (error) {
            breakpointStep.status = "failed";
            breakpointStep.detail = errorMessage(error);
          }
        } else {
          breakpointStep = record(
            steps,
            "dap_breakpoints",
            "skipped",
            "Need filePath, at least one breakpoint, and a DAP breakpoint tool.",
          );
        }

        if (!program) {
          record(
            steps,
            "dap_launch",
            "skipped",
            "program is required to launch a debug session.",
          );
        } else if (!launchTool) {
          record(steps, "dap_launch", "skipped", "DAP namespace unavailable.");
        } else {
          try {
            observations.launch = parseJson(
              unwrap(await deps.call(launchTool, { program })),
            );
            record(steps, "dap_launch", "ok");
          } catch (error) {
            record(steps, "dap_launch", "failed", errorMessage(error));
          }
        }

        // A session that never launched cannot have paused anywhere, so the
        // follow-up steps are recorded as skipped instead of disappearing.
        const launched = steps.some(
          (step) => step.step === "dap_launch" && step.status === "ok",
        );
        // A failed launch is ambiguous: the adapter may have started a session
        // before reporting failure, so terminate must still be attempted.
        const launchAttempted = Boolean(program) && !!launchTool;
        // Some adapters reject breakpoints before launch; one retry after a
        // successful launch is the only recovery that can still bind them.
        if (
          launched &&
          breakpointStep.status === "failed" &&
          breakpointTool &&
          filePath &&
          breakpoints.length > 0
        ) {
          try {
            observations.breakpoints = parseJson(
              unwrap(
                await deps.call(breakpointTool, {
                  file: filePath,
                  filePath,
                  lines: breakpoints,
                  breakpoints,
                }),
              ),
            );
            breakpointStep.status = "ok";
            delete breakpointStep.detail;
          } catch (error) {
            const prior = breakpointStep.detail
              ? `${breakpointStep.detail}; `
              : "";
            breakpointStep.detail = `${prior}retry after launch failed: ${errorMessage(error)}`;
          }
        }

        try {
          if (!launched) {
            for (const step of ["dap_continue", "dap_stack", "dap_variables"]) {
              record(steps, step, "skipped", "Debug session did not launch.");
            }
          } else {
            const continueTool = deps.find("dap", [
              "continue",
              "resume",
              "run",
            ]);
            if (continueTool) {
              try {
                observations.continued = parseJson(
                  unwrap(await deps.call(continueTool, {})),
                );
                record(steps, "dap_continue", "ok");
              } catch (error) {
                record(steps, "dap_continue", "failed", errorMessage(error));
              }
            } else {
              record(
                steps,
                "dap_continue",
                "skipped",
                "No continue capability advertised by the dap namespace.",
              );
            }

            const stackTool = deps.find("dap", [
              "stack_trace",
              "get_stack_trace",
              "stacktrace",
            ]);
            if (stackTool) {
              try {
                observations.stack = parseJson(
                  unwrap(await deps.call(stackTool, {})),
                );
                record(steps, "dap_stack", "ok");
              } catch (error) {
                record(steps, "dap_stack", "failed", errorMessage(error));
              }
            } else {
              record(
                steps,
                "dap_stack",
                "skipped",
                "No stack_trace capability advertised by the dap namespace.",
              );
            }

            const variablesTool = deps.find("dap", [
              "variables",
              "get_variables",
              "scopes",
            ]);
            if (variablesTool) {
              try {
                observations.variables = parseJson(
                  unwrap(await deps.call(variablesTool, {})),
                );
                record(steps, "dap_variables", "ok");
              } catch (error) {
                record(steps, "dap_variables", "failed", errorMessage(error));
              }
            } else {
              record(
                steps,
                "dap_variables",
                "skipped",
                "No variables capability advertised by the dap namespace.",
              );
            }
          }
        } finally {
          if (!launchAttempted) {
            record(
              steps,
              "dap_terminate",
              "skipped",
              "Debug session did not launch.",
            );
          } else if (!terminateTool) {
            record(
              steps,
              "dap_terminate",
              "skipped",
              "No terminate capability advertised by the dap namespace.",
            );
          } else {
            try {
              await deps.call(terminateTool, {});
              const note = launched
                ? undefined
                : "Terminated after a failed launch; the session may never have started.";
              record(steps, "dap_terminate", "ok", note);
            } catch (error) {
              const prior = launched
                ? undefined
                : "launch reported failure but a session may exist: ";
              record(
                steps,
                "dap_terminate",
                "failed",
                `${prior ?? ""}${errorMessage(error)}`,
              );
            }
          }
        }

        const memTool = deps.find("mem", ["remember"]);
        // Nothing observed and nothing reasoned is not a debug session: it is
        // a run that stored its own empty summary.
        const evidence =
          thoughts.length > 0 || Object.keys(observations).length > 0;
        if (!memTool) {
          record(
            steps,
            "mem_remember",
            "skipped",
            "mem namespace unavailable.",
          );
        } else if (!evidence) {
          record(
            steps,
            "mem_remember",
            "skipped",
            "No thoughts or observations to store.",
          );
        } else {
          try {
            await deps.call(memTool, {
              content: [
                `Debug session: ${symptom}`,
                `Thoughts: ${thoughts.join(" | ").slice(0, 2000)}`,
                `Observations: ${safeJson(observations, 1500)}`,
              ].join("\n"),
              hall: "findings",
              room: "debugging",
              importance: 6,
              tags: ["debug"],
            });
            record(steps, "mem_remember", "ok");
          } catch (error) {
            record(steps, "mem_remember", "failed", errorMessage(error));
          }
        }

        return textResult({
          // A run where nothing succeeded is not a success, however few steps
          // failed outright, and neither is one that produced no evidence.
          ok:
            evidence &&
            steps.some((step) => step.status === "ok") &&
            steps.every((step) => step.status !== "failed"),
          evidence,
          symptom,
          thoughts,
          observations,
          steps,
        });
      },
    },
  ];
}
