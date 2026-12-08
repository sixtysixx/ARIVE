export interface PromptDef {
  name: string;
  description: string;
  arguments?: { name: string; description: string; required?: boolean }[];
  render: (
    args: Record<string, string>,
  ) => { role: string; content: { type: "text"; text: string } }[];
}

export const PROMPTS: PromptDef[] = [
  {
    name: "arive-orient",
    description: "Orient to ARIVE capabilities.",
    render: () => [
      {
        role: "user",
        content: {
          type: "text",
          text: "Call arive_capabilities and summarize available tools.",
        },
      },
    ],
  },
  {
    name: "arive-debug",
    description: "Debug a symptom with ARIVE.",
    arguments: [
      { name: "symptom", description: "Observed failure", required: true },
    ],
    render: (a) => [
      {
        role: "user",
        content: { type: "text", text: `Debug: ${a.symptom ?? ""}` },
      },
    ],
  },
  {
    name: "arive-search",
    description: "Search the codebase.",
    arguments: [{ name: "query", description: "What to find", required: true }],
    render: (a) => [
      {
        role: "user",
        content: { type: "text", text: `Find: ${a.query ?? ""}` },
      },
    ],
  },
];
