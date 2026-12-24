import { describe, expect, test } from "bun:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createPipelineTools } from "../src/pipelines/index.js";

describe("pipelines coverage", () => {
  test("createPipelineTools returns tools", () => {
    const deps = {
      call: async (): Promise<CallToolResult> => ({
        content: [{ type: "text", text: "{}" }],
        isError: false,
      }),
      resolve: () => undefined,
      refresh: async () => {},
    };
    const tools = createPipelineTools(deps);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools[0].name).toBeDefined();
  });
});

type CallFn = (args: Record<string, unknown>) => Promise<CallToolResult>;

function makeDeps(
  roles: Record<string, string | undefined>,
  calls: Record<string, CallFn> = {},
): {
  deps: {
    call: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<CallToolResult>;
    resolve: (role: string) => string | undefined;
    refresh: () => Promise<void>;
  };
} {
  return {
    deps: {
      call: async (name, args) => {
        const fn = calls[name];
        if (!fn) {
          return { content: [{ type: "text", text: "{}" }], isError: false };
        }
        return fn(args);
      },
      resolve: (role) => roles[role],
      refresh: async () => {},
    },
  };
}

function ok(text = "{}"): CallToolResult {
  return { content: [{ type: "text", text }], isError: false };
}

function failed(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

async function runPipeline(
  roles: Record<string, string | undefined>,
  calls: Record<string, CallFn>,
  args: Record<string, unknown>,
): Promise<any> {
  const { deps } = makeDeps(roles, calls);
  const tool = createPipelineTools(deps).find(
    (t) => t.name === "arive_reasoned_debug",
  )!;
  const result = await tool.handler(args);
  const block = result.content[0] as { text?: string };
  return JSON.parse(block.text ?? "{}");
}

describe("pipelines coverage extras", () => {
  test("think failures and plain-text results are handled", async () => {
    const out = await runPipeline(
      { "think.step": "think_step" },
      {
        think_step: async () => failed("think exploded"),
      },
      { symptom: "boom" },
    );
    expect(out.steps[0].status).toBe("failed");
    expect(out.steps[0].detail).toContain("think exploded");

    const out2 = await runPipeline(
      { "think.step": "think_step" },
      {
        think_step: async () => ok("not json at all"),
      },
      { symptom: "boom", maxSteps: 1 },
    );
    expect(out2.thoughts[0]).toBe("not json at all");
  });

  test("launch skipped when DAP is unavailable", async () => {
    const out = await runPipeline(
      {},
      {},
      { symptom: "boom", program: "node app.js" },
    );
    const launch = out.steps.find((s: any) => s.step === "dap_launch");
    expect(launch.status).toBe("skipped");
    expect(launch.detail).toContain("DAP namespace unavailable");
  });

  test("breakpoint retry after launch reports failure", async () => {
    let bpCalls = 0;
    const out = await runPipeline(
      {
        "dap.launch": "dap_launch",
        "dap.breakpoint": "dap_bp",
        "dap.terminate": "dap_term",
      },
      {
        dap_bp: async () => {
          bpCalls += 1;
          return failed(`bp failure ${bpCalls}`);
        },
        dap_launch: async () => ok("{}"),
        dap_term: async () => ok("{}"),
      },
      {
        symptom: "boom",
        program: "node app.js",
        filePath: "app.js",
        breakpoints: [10],
      },
    );
    expect(bpCalls).toBe(2);
    const bp = out.steps.find((s: any) => s.step === "dap_breakpoints");
    expect(bp.status).toBe("failed");
    expect(bp.detail).toContain("retry after launch failed");
  });

  test("dap follow-up failures are recorded", async () => {
    const out = await runPipeline(
      {
        "dap.launch": "dap_launch",
        "dap.continue": "dap_continue",
        "dap.stack": "dap_stack",
        "dap.variables": "dap_variables",
        "dap.terminate": "dap_term",
      },
      {
        dap_launch: async () => ok("{}"),
        dap_continue: async () => failed("continue failed"),
        dap_stack: async () => failed("stack failed"),
        dap_variables: async () => failed("variables failed"),
        dap_term: async () => {
          throw new Error("terminate failed");
        },
      },
      { symptom: "boom", program: "node app.js" },
    );
    const byStep = (name: string) =>
      out.steps.find((s: any) => s.step === name);
    expect(byStep("dap_continue").status).toBe("failed");
    expect(byStep("dap_stack").status).toBe("failed");
    expect(byStep("dap_variables").status).toBe("failed");
    expect(byStep("dap_terminate").status).toBe("failed");
  });

  test("terminate skipped when the namespace lacks a terminate tool", async () => {
    const out = await runPipeline(
      { "dap.launch": "dap_launch" },
      { dap_launch: async () => ok("{}") },
      { symptom: "boom", program: "node app.js" },
    );
    const term = out.steps.find((s: any) => s.step === "dap_terminate");
    expect(term.status).toBe("skipped");
    expect(term.detail).toContain("No terminate capability");
  });

  test("terminate failure after a failed launch mentions the risk", async () => {
    const out = await runPipeline(
      {
        "dap.launch": "dap_launch",
        "dap.terminate": "dap_term",
      },
      {
        dap_launch: async () => failed("launch failed"),
        dap_term: async () => {
          throw new Error("term failed");
        },
      },
      { symptom: "boom", program: "node app.js" },
    );
    const term = out.steps.find((s: any) => s.step === "dap_terminate");
    expect(term.status).toBe("failed");
    expect(term.detail).toContain("session may exist");
  });

  test("memory failure is recorded", async () => {
    const out = await runPipeline(
      { "think.step": "think_step", "mem.remember": "mem_tool" },
      {
        think_step: async () => ok("{}"),
        mem_tool: async () => {
          throw new Error("memory write failed");
        },
      },
      { symptom: "boom", maxSteps: 1 },
    );
    const mem = out.steps.find((s: any) => s.step === "mem_remember");
    expect(mem.status).toBe("failed");
    expect(mem.detail).toContain("memory write failed");
  });

  test("non-text content falls back to JSON and long details truncate", async () => {
    const longError = "x".repeat(1200);
    const out = await runPipeline(
      { "think.step": "think_step" },
      {
        think_step: async () => ({
          content: [{ type: "image", data: "abc", mimeType: "image/png" }],
          isError: false,
        }),
      },
      { symptom: "boom", maxSteps: 1 },
    );
    expect(typeof out.thoughts[0]).toBe("string");

    const out2 = await runPipeline(
      { "think.step": "think_step" },
      {
        think_step: async () => failed(longError),
      },
      { symptom: "boom", maxSteps: 1 },
    );
    expect(out2.steps[0].detail.length).toBeLessThanOrEqual(901);
    expect(out2.steps[0].detail.endsWith("…")).toBe(true);
  });
});

describe("pipelines coverage extras 2", () => {
  test("non-JSON observations parse as plain text", async () => {
    const out = await runPipeline(
      {
        "dap.launch": "dap_launch",
        "dap.terminate": "dap_term",
      },
      {
        dap_launch: async () => ok("launched as plain text"),
        dap_term: async () => ok("{}"),
      },
      { symptom: "boom", program: "node app.js" },
    );
    expect(out.observations.launch).toBe("launched as plain text");
  });

  test("breakpoint retry failure without prior detail records the retry error", async () => {
    let calls = 0;
    const out = await runPipeline(
      {
        "dap.launch": "dap_launch",
        "dap.breakpoint": "dap_bp",
        "dap.terminate": "dap_term",
      },
      {
        dap_bp: async () => {
          calls += 1;
          throw new Error("");
        },
        dap_launch: async () => ok("{}"),
        dap_term: async () => ok("{}"),
      },
      {
        symptom: "boom",
        program: "node app.js",
        filePath: "app.js",
        breakpoints: [1],
      },
    );
    expect(calls).toBe(2);
    const bp = out.steps.find((s: any) => s.step === "dap_breakpoints");
    expect(bp.status).toBe("failed");
  });

  test("successful dap follow-ups are recorded as ok", async () => {
    const out = await runPipeline(
      {
        "dap.launch": "dap_launch",
        "dap.continue": "dap_continue",
        "dap.stack": "dap_stack",
        "dap.variables": "dap_variables",
        "dap.terminate": "dap_term",
      },
      {
        dap_launch: async () => ok("{}"),
        dap_continue: async () => ok("{}"),
        dap_stack: async () => ok("{}"),
        dap_variables: async () => ok("{}"),
        dap_term: async () => ok("{}"),
      },
      { symptom: "boom", program: "node app.js" },
    );
    const status = (name: string) =>
      out.steps.find((s: any) => s.step === name)?.status;
    expect(status("dap_continue")).toBe("ok");
    expect(status("dap_stack")).toBe("ok");
    expect(status("dap_variables")).toBe("ok");
  });
});
