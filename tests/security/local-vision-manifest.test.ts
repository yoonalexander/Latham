import { describe, expect, it } from "vitest";
import { visionModels, visionRuntime } from "../../scripts/local-vision-manifest.mjs";

const sha256Pattern = /^[0-9a-f]{64}$/;
const commitPattern = /^[0-9a-f]{40}$/;
const placeholderPattern = /todo|tbd|placeholder|changeme|xxxx|0{16,}/i;
const permissiveLicenses = new Set(["MIT", "Apache-2.0"]);

function assertHttps(url: string) {
  const parsed = new URL(url);
  expect(parsed.protocol).toBe("https:");
}

describe("WP 13.1 local vision manifest provenance", () => {
  it("reuses pinned llama.cpp b13793 runtime with mtmd.dll", () => {
    expect(visionRuntime.id).toBe("llama-cpp-b13793-win32-x64");
    expect(visionRuntime.requiresProjectorLibrary).toBe("mtmd.dll");
    expect(permissiveLicenses.has(visionRuntime.license)).toBe(true);
    expect(visionRuntime.upstream.commit).toMatch(commitPattern);
    assertHttps(visionRuntime.upstream.repository);
  });

  it("pins matching permissive VLM base and mmproj GGUF pair without placeholders", () => {
    const roles = visionModels.map(m => m.role);
    expect(roles).toContain("vlm-base");
    expect(roles).toContain("mmproj");

    for (const model of visionModels) {
      expect(model.id).not.toMatch(placeholderPattern);
      expect(model.file).toMatch(/\.gguf$/i);
      expect(model.bytes).toBeGreaterThan(0);
      expect(model.sha256).toMatch(sha256Pattern);
      expect(model.sha256).not.toMatch(placeholderPattern);
      expect(model.reference).toMatch(commitPattern);
      expect(permissiveLicenses.has(model.license)).toBe(true);
      assertHttps(model.source);
      assertHttps(`${model.source}/resolve/${model.reference}/${model.file}`);
    }
  });
});
