import { assert, describe, it } from "@effect/vitest";

import { t3AcpPromptWithInstructions, t3OrchestrationPrompt } from "./orchestrationInstructions.ts";

describe("host orchestration copy", () => {
  it("allows a host to rewrite the shared text without replacing prompt conditions", () => {
    const prompt = "Continue with T3 Code.";
    const injected = t3AcpPromptWithInstructions({
      prompt,
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
      },
      content: {
        wrapperElement: "host_instructions",
        rewrite: (text) => text.replaceAll("T3 Code", "Host"),
      },
    });
    assert.include(injected, "<host_instructions>");
    assert.include(injected, "Host interaction mode: Default");
    assert.include(injected, "Host browser");
    assert.include(injected, "Host devices");
    assert.include(injected, "acp-mcp-call");
    assert.include(injected, `<user_request>\n${prompt}\n</user_request>`);

    const hostPrompt = (orchestrationDelivered: boolean, deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt,
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: false,
        orchestrationDelivered,
        deviceInstructionsDelivered,
        browserInstructionsDelivered: false,
        instructions: "Host orchestration help",
        deviceInstructions: "Host device help",
        wrapperElement: "host_orchestration",
      });
    const firstRun = hostPrompt(false, false);
    assert.include(firstRun, "<host_orchestration>Host orchestration help\nHost device help");
    assert.notInclude(firstRun, "T3 Code orchestration");
    assert.equal(
      hostPrompt(true, false),
      `<host_orchestration>Host device help</host_orchestration>\n\n<user_request>\n${prompt}\n</user_request>`,
    );
    assert.equal(hostPrompt(true, true), prompt);
  });
});
