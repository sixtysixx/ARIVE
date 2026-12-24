import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export interface ResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: (params?: Record<string, string>) => string;
}

export interface ResourceTemplateDef {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
  read: (params: Record<string, string>) => string;
}

export function buildResources(
  instructions: string,
  statusJson: () => string,
  changelog?: string,
): { resources: ResourceDef[]; templates: ResourceTemplateDef[] } {
  const resources: ResourceDef[] = [
    {
      uri: "arive://capabilities",
      name: "arive-capabilities",
      description: "Capability discovery document.",
      mimeType: "text/plain",
      read: () => instructions,
    },
    {
      uri: "arive://status",
      name: "arive-status",
      description: "Live gateway status.",
      mimeType: "application/json",
      read: () => statusJson(),
    },
    {
      uri: "arive://how-to/debug",
      name: "arive-how-to-debug",
      description: "Debugging workflow.",
      mimeType: "text/markdown",
      read: () =>
        "# Debug\nUse arive_reasoned_debug. Set breakpoints via dap tools.\n",
    },
    {
      uri: "arive://how-to/search",
      name: "arive-how-to-search",
      description: "Search workflow.",
      mimeType: "text/markdown",
      read: () =>
        "# Search\nUse search_query/search_files; rag_query for corpus.\n",
    },
    {
      uri: "arive://guards",
      name: "arive-guards",
      description: "Configured guard rules.",
      mimeType: "text/plain",
      read: () => "Guard rules enforced before every tool call.\n",
    },
  ];
  if (changelog) {
    resources.push({
      uri: "arive://changelog",
      name: "arive-changelog",
      description: "Changelog for the installed version.",
      mimeType: "text/markdown",
      read: () => changelog,
    });
  }
  const templates: ResourceTemplateDef[] = [
    {
      uriTemplate: "arive://status/{namespace}",
      name: "arive-status-namespace",
      description: "Status for a single namespace.",
      mimeType: "application/json",
      read: (params) =>
        JSON.stringify({ namespace: params.namespace }, null, 2),
    },
  ];
  return { resources, templates };
}
