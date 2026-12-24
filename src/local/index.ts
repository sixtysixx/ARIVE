import type { ContextCompressor } from "../core/compressor.js";
import type { AriveConfig } from "../core/config.js";
import type { HookEngine } from "../core/hooks.js";
import type { LocalTool } from "../core/results.js";
import { createContextTools } from "./context.js";
import { createPromptTools } from "./prompts.js";
import { createGuardTools } from "./guard.js";
import { createLspTools } from "./lsp/tools.js";
import { createMemoryTools, MemoryStore } from "./memory.js";
import { RagStore } from "./rag/store.js";
import { createRagTools } from "./rag/tools.js";
import { createSearchTools } from "./search.js";
import { createShTools } from "./sh/tools.js";
import { createSkillsTools } from "./skills.js";
import { createVerifyTools } from "./verify/tools.js";
import { createWebTools } from "./web/tools.js";

export interface LocalToolOptions {
  config: AriveConfig;
  compressor: ContextCompressor;
  memory: MemoryStore;
  rag: RagStore;
  hooks: HookEngine;
}

export function createLocalTools(options: LocalToolOptions): LocalTool[] {
  return [
    ...createGuardTools(options.hooks),
    ...createContextTools(options.compressor),
    ...createSearchTools(options.config.search.maxResults),
    ...createWebTools(options.config.web),
    ...createMemoryTools(options.memory),
    ...createRagTools(options.rag),
    ...createShTools(),
    ...createSkillsTools(),
    ...createPromptTools(),
    ...createLspTools(),
    ...createVerifyTools(),
  ];
}
