import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("WP 15.1 legal, licensing & privacy governance", () => {
  it("ships Apache-2.0 LICENSE and matching package.json declaration", () => {
    const license = readFileSync(resolve("LICENSE"), "utf8");
    expect(license).toContain("Apache License");
    expect(license).toContain("Version 2.0, January 2004");
    expect(license).toContain("http://www.apache.org/licenses/");
    expect(license).toContain("Section 5. Submission of Contributions".replace("Section ", ""));
    expect(license).toContain("Copyright 2026 Latham Contributors / Alex Yoon");

    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { license?: string };
    expect(pkg.license).toBe("Apache-2.0");
  });

  it("maintains SECURITY.md, PRIVACY.md, CONTRIBUTING.md, and THIRD-PARTY-NOTICES.txt with core disclosures", () => {
    const security = readFileSync(resolve("SECURITY.md"), "utf8");
    expect(security).toContain("GitHub Security Advisories");
    expect(security).toContain("DPAPI");
    expect(security).toMatch(/zero silent/i);

    const privacy = readFileSync(resolve("PRIVACY.md"), "utf8");
    expect(privacy).toContain("no telemetry");
    expect(privacy).toContain("DPAPI");
    expect(privacy).toContain("100% On-Device");
    expect(privacy).toContain("Zero silent cloud fallback");
    expect(privacy).toContain("deferred and disabled");

    const contributing = readFileSync(resolve("CONTRIBUTING.md"), "utf8");
    expect(contributing).toContain("Apache License, Version 2.0");
    expect(contributing).toContain("Section 5");
    expect(contributing).toContain("npm run check");

    const notices = readFileSync(resolve("THIRD-PARTY-NOTICES.txt"), "utf8");
    expect(notices).toContain("Cohere Transcribe 2 Nano");
    expect(notices).toContain("llama.cpp");
    expect(notices).toContain("SmolVLM2-2.2B-Instruct");
  });
});
