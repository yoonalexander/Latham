import { describe, expect, it } from "vitest";
import { models, runtime, runtimeVariants } from "../../scripts/local-reasoning-manifest.mjs";

const sha256Pattern = /^[0-9a-f]{64}$/;
const commitPattern = /^[0-9a-f]{40}$/;
const placeholderPattern = /todo|tbd|placeholder|changeme|xxxx|0{16,}/i;
const permissiveLicenses = new Set(["MIT", "Apache-2.0"]);

function assertHttps(url: string) {
  const parsed = new URL(url);
  expect(parsed.protocol).toBe("https:");
}

describe("local reasoning manifest provenance", () => {
  it("pins llama.cpp upstream release metadata without placeholders", () => {
    expect(runtime.id).toBeTruthy();
    expect(runtime.id).not.toMatch(placeholderPattern);
    expect(permissiveLicenses.has(runtime.license)).toBe(true);
    assertHttps(runtime.upstream.repository);
    expect(runtime.upstream.tag).toBeTruthy();
    expect(runtime.upstream.commit).toMatch(commitPattern);
    expect(runtime.upstream.releasedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("pins CPU and Vulkan Windows x64 runtime archives and extracted files", () => {
    const ids = runtimeVariants.map(variant => variant.id);
    expect(ids).toContain("cpu");
    expect(ids).toContain("vulkan");

    for (const variant of runtimeVariants) {
      expect(permissiveLicenses.has(variant.license)).toBe(true);
      assertHttps(variant.archive.url);
      expect(variant.archive.file).toMatch(/\.zip$/);
      expect(variant.archive.bytes).toBeGreaterThan(0);
      expect(variant.archive.sha256).toMatch(sha256Pattern);
      expect(variant.archive.sha256).not.toMatch(placeholderPattern);

      const fileNames = variant.files.map(file => file.name);
      expect(fileNames).toContain("llama-server.exe");
      expect(fileNames.some(name => name.toLowerCase().endsWith(".dll"))).toBe(true);

      for (const file of variant.files) {
        expect(file.name).not.toMatch(placeholderPattern);
        expect(file.bytes).toBeGreaterThan(0);
        expect(file.sha256).toMatch(sha256Pattern);
        expect(file.sha256).not.toMatch(placeholderPattern);
      }
    }
  });

  it("pins compact and standard Apache-2.0 GGUF model candidates with verified hashes", () => {
    const tiers = models.map(model => model.tier);
    expect(tiers).toContain("compact");
    expect(tiers).toContain("standard");

    for (const model of models) {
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
