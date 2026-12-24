import { describe, expect, it } from "@effect/vitest";

import { isSameAgentPlugin } from "./agentPlugin.ts";

describe("isSameAgentPlugin", () => {
  const plugin = (repository: string) => ({ name: "lab", specVersion: "1.1.0", repository });

  it("recognizes one repository however its address is written", () => {
    const written = [
      "https://code.example/acme/lab",
      "http://Code.Example/acme/lab/",
      "git+https://code.example/acme/lab.git",
      "https://code.example/acme/lab.git/",
      "ssh://git@code.example/acme/lab.git",
      "git@code.example:acme/lab.git",
    ];
    for (const repository of written)
      expect(isSameAgentPlugin(plugin(written[0]!), plugin(repository)), repository).toBe(true);
    for (const repository of [
      "https://code.example/someone/lab",
      "https://code.example/acme/lab-2",
      "https://code.example:8443/acme/lab",
    ])
      expect(isSameAgentPlugin(plugin(written[0]!), plugin(repository)), repository).toBe(false);
  });
});
