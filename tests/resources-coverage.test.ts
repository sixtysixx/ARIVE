import { describe, expect, test } from "bun:test";
import { buildResources } from "../src/local/resources.js";

describe("resources coverage", () => {
  test("buildResources returns resources and templates", () => {
    const { resources, templates } = buildResources("instructions", () =>
      JSON.stringify({ ok: true }),
    );
    expect(resources.length).toBeGreaterThan(0);
    expect(templates.length).toBeGreaterThan(0);
    expect(resources[0].uri).toBe("arive://capabilities");
    expect(resources[0].read()).toBe("instructions");
    expect(resources[1].uri).toBe("arive://status");
    expect(templates[0].uriTemplate).toBe("arive://status/{namespace}");
    expect(templates[0].read({ namespace: "think" })).toContain("think");
  });

  test("all resource uris are unique", () => {
    const { resources } = buildResources("instructions", () => "{}");
    const uris = resources.map((r) => r.uri);
    expect(new Set(uris).size).toBe(uris.length);
  });
});

describe("resources coverage extras", () => {
  test("every resource read returns content", () => {
    const { resources } = buildResources("instructions", () => "{}");
    for (const resource of resources) {
      expect(typeof resource.read()).toBe("string");
    }
  });
});
