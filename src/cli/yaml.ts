import * as fs from "node:fs";
import { atomicWriteText, ensureBackup, stripBom } from "./files.js";

export function yamlSingleQuote(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

export function findTopLevelYamlSection(
  lines: string[],
  section: string,
): {
  headerIdx: number;
  endIdx: number;
  childIndent: number;
  inlineEmpty: boolean;
  inlineNonEmpty: boolean;
} | null {
  let headerIdx = -1;
  let inlineEmpty = false;
  let inlineNonEmpty = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) continue;
    const m = /^(['"]?)([A-Za-z0-9_.-]+)\1\s*:(.*)$/.exec(line.trim());
    if (!m || m[2] !== section) continue;
    headerIdx = i;
    const rest = m[3]!.replace(/\s+#.*$/, "").trim();
    if (rest === "" || rest === "{}" || rest === "null" || rest === "~") {
      inlineEmpty = rest === "{}" || rest === "null" || rest === "~";
    } else {
      inlineNonEmpty = true;
    }
    break;
  }
  if (headerIdx === -1) return null;
  let endIdx = lines.length;
  let childIndent = 2;
  let sawChild = false;
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      endIdx = i;
      break;
    }
    if (!sawChild) {
      childIndent = indent;
      sawChild = true;
    }
  }
  return { headerIdx, endIdx, childIndent, inlineEmpty, inlineNonEmpty };
}

export function upsertYamlMapEntry(
  filePath: string,
  section: string,
  entry: string,
  blockLines: string[],
): boolean {
  const existing = fs.existsSync(filePath)
    ? stripBom(fs.readFileSync(filePath, "utf8"))
    : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();
  const sec = findTopLevelYamlSection(lines, section);
  const indent = sec?.childIndent ?? 2;
  const pad = " ".repeat(indent);
  const subPad = " ".repeat(indent + 2);
  const rendered = [
    `${pad}${entry}:`,
    ...blockLines.map((l) => `${subPad}${l}`),
  ];

  if (!sec) {
    if (lines.length > 0) lines.push("");
    lines.push(`${section}:`, ...rendered);
  } else {
    if (sec.inlineNonEmpty) {
      throw new Error(
        `Unsupported inline YAML mapping under '${section}:' in ${filePath}`,
      );
    }
    if (sec.inlineEmpty) {
      lines[sec.headerIdx] = `${section}:`;
    }
    let entryStart = -1;
    let entryEnd = -1;
    for (let i = sec.headerIdx + 1; i < sec.endIdx; i++) {
      const line = lines[i]!;
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const curIndent = line.length - line.trimStart().length;
      if (entryStart !== -1) {
        if (curIndent > indent) {
          entryEnd = i + 1;
          continue;
        }
        break;
      }
      const m = /^(['"]?)([A-Za-z0-9_.-]+)\1\s*:/.exec(line.trim());
      if (curIndent === indent && m && m[2] === entry) {
        entryStart = i;
        entryEnd = i + 1;
      }
    }
    if (entryStart !== -1) {
      lines.splice(entryStart, entryEnd - entryStart, ...rendered);
    } else {
      let insertAt = sec.headerIdx + 1;
      for (let i = sec.endIdx - 1; i > sec.headerIdx; i--) {
        if (lines[i]!.trim() && !lines[i]!.trim().startsWith("#")) {
          insertAt = i + 1;
          break;
        }
      }
      lines.splice(insertAt, 0, ...rendered);
    }
  }
  const backedUp = ensureBackup(filePath);
  atomicWriteText(filePath, `${lines.join("\n")}\n`);
  return backedUp;
}

export function removeYamlMapEntry(
  filePath: string,
  section: string,
  entry: string,
): boolean {
  if (!fs.existsSync(filePath)) return false;
  const raw = stripBom(fs.readFileSync(filePath, "utf8"));
  const lines = raw.split(/\r?\n/);
  const sec = findTopLevelYamlSection(lines, section);
  if (!sec) return false;
  let entryStart = -1;
  let entryEnd = -1;
  let otherEntries = 0;
  for (let i = sec.headerIdx + 1; i < sec.endIdx; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const curIndent = line.length - line.trimStart().length;
    if (entryStart !== -1 && curIndent > sec.childIndent) {
      entryEnd = i + 1;
      continue;
    }
    if (curIndent === sec.childIndent) {
      const m = /^(['"]?)([A-Za-z0-9_.-]+)\1\s*:/.exec(line.trim());
      if (m && m[2] === entry && entryStart === -1) {
        entryStart = i;
        entryEnd = i + 1;
      } else if (m) {
        otherEntries += 1;
      }
    }
  }
  if (entryStart === -1) return false;
  lines.splice(entryStart, entryEnd - entryStart);
  if (otherEntries === 0) {
    lines[sec.headerIdx] = `${section}: {}`;
  }
  while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();
  ensureBackup(filePath);
  atomicWriteText(filePath, lines.length ? `${lines.join("\n")}\n` : "");
  return true;
}

export function upsertYamlServersBlock(
  filePath: string,
  section: string,
  command: string,
  args: string[],
  envVars: Record<string, string>,
): boolean {
  const argsYaml = args.map(yamlSingleQuote).join(", ");
  const envEntries = Object.entries(envVars)
    .map(([k, v]) => `${k}: ${yamlSingleQuote(v)}`)
    .join(", ");
  const body = [
    `command: ${yamlSingleQuote(command)}`,
    `args: [${argsYaml}]`,
    ...(envEntries ? [`env: { ${envEntries} }`] : []),
  ];
  return upsertYamlMapEntry(filePath, section, "arive", body);
}
