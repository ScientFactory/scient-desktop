import { describe, expect, it } from "vite-plus/test";

import { compileOmpCommandCatalog, ompCommandDecision } from "./OmpCommandPolicy.ts";

describe("Oh My Pi command policy", () => {
  const catalog = compileOmpCommandCatalog([
    { name: "help", description: "Show help", aliases: ["h"], source: "builtin" },
    { name: "new", aliases: ["n"], source: "builtin" },
    { name: "session", description: "Session operations", source: "builtin" },
    { name: "compact", source: "builtin" },
  ]);

  it("advertises useful commands and hides session mutators", () => {
    expect(catalog.advertised.map((command) => command.name)).toEqual(["help", "compact"]);
    expect(compileOmpCommandCatalog([{ name: "tools", source: "builtin" }]).advertised).toEqual([
      { name: "tools" },
    ]);
    expect(ompCommandDecision("/help the patch", catalog)).toBe("allowed");
    expect(ompCommandDecision("/h", catalog)).toBe("allowed");
    expect(ompCommandDecision("/compact", catalog)).toBe("allowed");
    expect(ompCommandDecision("plain text", catalog)).toBe("not-a-command");
  });

  it("rejects session replacement even when Oh My Pi advertises it", () => {
    expect(ompCommandDecision("/new", catalog)).toBe("mutator");
    expect(ompCommandDecision("/n", catalog)).toBe("mutator");
    expect(ompCommandDecision("/session delete", catalog)).toBe("mutator");
    expect(ompCommandDecision("/session info", catalog)).toBe("allowed");
    expect(ompCommandDecision("/session\tinfo", catalog)).toBe("allowed");
    // Oh My Pi resolves an unknown slash invocation as ordinary text.
    expect(ompCommandDecision("/unknown", catalog)).toBe("not-a-command");
  });

  it("forwards pasted paths and prose that open with a slash", () => {
    expect(ompCommandDecision("/Users/alice/notes.md", catalog)).toBe("not-a-command");
    expect(ompCommandDecision("/home/alice/project/src", catalog)).toBe("not-a-command");
    expect(ompCommandDecision("/usr/local/bin/omp update", catalog)).toBe("not-a-command");
    expect(ompCommandDecision("/ is a common path separator", catalog)).toBe("not-a-command");
  });

  it("stays fail-closed when command discovery is unavailable", () => {
    const undiscovered = compileOmpCommandCatalog([]);
    expect(ompCommandDecision("/help", undiscovered)).toBe("unavailable");
  });

  it("rejects aliases and side-effecting commands even when discovered", () => {
    const expanded = compileOmpCommandCatalog([
      { name: "new", aliases: ["n"], source: "builtin" },
      { name: "export", aliases: ["save"], source: "builtin" },
      { name: "share", aliases: ["publish"], source: "builtin" },
      { name: "model", aliases: ["m"], source: "builtin" },
      { name: "custom-extension-command", source: "extension" },
      { name: "compact", source: "extension" },
      { name: "help" },
    ]);
    expect(ompCommandDecision("/n", expanded)).toBe("mutator");
    expect(ompCommandDecision("/save", expanded)).toBe("mutator");
    expect(ompCommandDecision("/publish", expanded)).toBe("mutator");
    expect(ompCommandDecision("/m", expanded)).toBe("mutator");
    expect(ompCommandDecision("/custom-extension-command", expanded)).toBe("mutator");
    expect(expanded.advertised).toEqual([]);
    expect(ompCommandDecision("/help", expanded)).toBe("mutator");
    expect(ompCommandDecision("/compact", expanded)).toBe("mutator");
  });

  it("runs Scient's own extension commands", () => {
    const scient = compileOmpCommandCatalog([
      { name: "scient-status", source: "extension" },
      { name: "scient-models-refresh", source: "extension" },
    ]);
    expect(ompCommandDecision("/scient-status", scient)).toBe("allowed");
    expect(ompCommandDecision("/scient-models-refresh", scient)).toBe("allowed");
    // Only an extension command carries Scient's names; a skill or prompt of the same name does not.
    const skill = compileOmpCommandCatalog([{ name: "scient-status", source: "skill" }]);
    expect(ompCommandDecision("/scient-status", skill)).toBe("mutator");
  });

  it("runs the text tool call switch and loop mode, and names the builtins Scient does not run", () => {
    // Oh My Pi 19.8.14 offers these to RPC hosts.
    const current = compileOmpCommandCatalog([
      { name: "help", source: "builtin" },
      { name: "text-tools", description: "Allow tool calls written as text", source: "builtin" },
      { name: "loop", source: "builtin" },
      { name: "guided-goal", source: "builtin" },
      { name: "dose", source: "builtin" },
      { name: "effort", source: "builtin" },
    ]);
    expect(current.advertised.map((command) => command.name)).toEqual([
      "help",
      "text-tools",
      "loop",
    ]);
    expect(ompCommandDecision("/text-tools on", current)).toBe("allowed");
    expect(ompCommandDecision("/text-tools", current)).toBe("allowed");
    expect(ompCommandDecision("/loop 3 run the tests", current)).toBe("allowed");
    expect(ompCommandDecision("/loop:off", current)).toBe("allowed");
    expect(ompCommandDecision("/guided-goal ship it", current)).toBe("unavailable");
    expect(ompCommandDecision("/dose off", current)).toBe("unavailable");
    // Other unqualified builtins still read as configuration.
    expect(ompCommandDecision("/effort high", current)).toBe("mutator");
    // An older agent offers none of them and takes the text as a message.
    expect(ompCommandDecision("/loop 3 run the tests", catalog)).toBe("not-a-command");
    expect(ompCommandDecision("/text-tools on", catalog)).toBe("not-a-command");
    // A skill or extension of the same name is not the builtin.
    const skill = compileOmpCommandCatalog([{ name: "text-tools", source: "skill" }]);
    expect(ompCommandDecision("/text-tools on", skill)).toBe("mutator");
  });

  it("parses command names the way Oh My Pi does", () => {
    // Builtins split on the first whitespace or ":" (parseSlashCommand), so a
    // colon suffix or a path after the name still runs the builtin.
    expect(ompCommandDecision("/model:openai/gpt-5", catalog)).toBe("mutator");
    expect(ompCommandDecision("/model:openai/gpt-5", compileOmpCommandCatalog([]))).toBe("mutator");
    expect(ompCommandDecision("/new:now", catalog)).toBe("mutator");
    expect(ompCommandDecision("/session:info", catalog)).toBe("allowed");
    expect(ompCommandDecision("/session:delete", catalog)).toBe("mutator");
    expect(ompCommandDecision("/help\tme", catalog)).toBe("allowed");
    // Extension and custom commands split on a space only.
    const withExtension = compileOmpCommandCatalog([
      { name: "help", source: "builtin" },
      { name: "deploy", source: "extension" },
    ]);
    expect(ompCommandDecision("/deploy now", withExtension)).toBe("mutator");
    expect(ompCommandDecision("/deploy\tnow", withExtension)).toBe("mutator");
    expect(ompCommandDecision("/deploy:prod", withExtension)).toBe("mutator");
  });
});
