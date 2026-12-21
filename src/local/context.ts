import type { ContextCompressor } from "../core/compressor.js";
import {
  errorResult,
  optionalBoolean,
  requireString,
  textResult,
  type LocalTool,
} from "../core/results.js";

export function createContextTools(compressor: ContextCompressor): LocalTool[] {
  return [
    {
      name: "context_compress",
      description:
        "[CONTEXT] Compress a payload to a reversible ctx: ref (lossless).",
      canonicalDescription:
        "[CONTEXT] Compress an oversized payload to a reversible ctx: ref (lossless; recover via context_retrieve).",
      inputSchema: {
        type: "object",
        properties: {
          content: { type: "string", description: "Payload to compress." },
          force: {
            type: "boolean",
            description: "Store even when the payload is under the threshold.",
            default: false,
          },
        },
        required: ["content"],
      },
      suggest: {
        useWhen: "compress an oversized payload to a reversible ctx: ref",
      },
      handler: (args) => {
        const content = requireString(args, "content", "context_compress");
        const force = optionalBoolean(args, "force") ?? false;
        // Reporting "under the threshold" for a store that cannot compress at
        // all would blame the payload for a configuration choice.
        if (!compressor.enabled && !force) {
          return errorResult(
            "Compression is disabled by configuration (compression.enabled=false or ARIVE_COMPRESS=0); pass force:true to store the payload anyway.",
          );
        }
        const result = compressor.compressText(content, "context", force);
        if (!result.compressed) {
          return textResult({
            compressed: false,
            originalChars: content.length,
            thresholdTokens: compressor.stats().thresholdTokens,
            reason:
              "Payload is under the configured threshold; pass force:true to store it anyway.",
          });
        }
        return textResult({
          compressed: true,
          ref: result.ref,
          envelope: result.text,
        });
      },
    },
    {
      name: "context_retrieve",
      description:
        "[CONTEXT] Resolve a ctx: ref back to the exact original payload.",
      canonicalDescription:
        "[CONTEXT] Resolve a ctx: reference back to the exact original payload. Never compressed itself.",
      inputSchema: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Reference such as ctx:ab12…." },
        },
        required: ["ref"],
      },
      suggest: {
        useWhen: "recover a payload replaced by a ctx: reference",
      },
      handler: (args) => {
        const ref = requireString(args, "ref", "context_retrieve");
        const original = compressor.retrieve(ref);
        if (original === null) {
          return errorResult(
            `No stored payload for "${ref}". It may have been evicted or the server may have restarted without a storeDir.`,
          );
        }
        return textResult({ ref, content: original });
      },
    },
    {
      name: "context_stats",
      description: "[CONTEXT] Report compression store usage and thresholds.",
      suggest: {
        useWhen: "report compression store usage and thresholds",
      },
      inputSchema: { type: "object", properties: {} },
      handler: () => textResult(compressor.stats()),
    },
  ];
}
