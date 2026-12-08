import { describe, it, expect } from "bun:test";
import { createSkillsTools } from "../src/local/skills.js";
import { isTextBlock } from "../src/core/results.js";

const tools = createSkillsTools();
const searchTool = tools.find((t) => t.name === "skills_search")!;
const fetchTool = tools.find((t) => t.name === "skills_fetch")!;

function getErrorText(res: any): string {
  const block = res.content[0];
  return isTextBlock(block) ? block.text : "";
}

describe("skills hardening", () => {
  it("skills_search rejects empty query", async () => {
    const res = await searchTool.handler({ query: "" });
    expect(res.isError).toBe(true);
    expect(getErrorText(res)).toContain("query must not be empty");
  });

  it("skills_fetch rejects --upload-pack= url", async () => {
    const res = await fetchTool.handler({
      url: "--upload-pack=touch /tmp/pwned",
    });
    expect(res.isError).toBe(true);
  });

  it("skills_fetch rejects file:// url", async () => {
    const res = await fetchTool.handler({ url: "file:///etc/passwd" });
    expect(res.isError).toBe(true);
    expect(getErrorText(res)).toContain("URL scheme not allowed");
  });

  it("skills_fetch rejects local path url", async () => {
    const res = await fetchTool.handler({ url: "/tmp/evil" });
    expect(res.isError).toBe(true);
    expect(getErrorText(res)).toContain("local paths are not allowed");
  });

  it("skills_fetch rejects traversal name", async () => {
    const res = await fetchTool.handler({
      url: "https://github.com/foo/bar.git",
      name: "../../../../tmp/evil",
    });
    expect(res.isError).toBe(true);
    expect(getErrorText(res)).toContain("invalid skill name:");
  });
});
