import * as NodeAssert from "node:assert/strict";

import { describe, it } from "vite-plus/test";
import type * as EffectCodexSchema from "effect-codex-app-server/schema";

import { describeMcpElicitation, toMcpElicitationResponse } from "./CodexMcpElicitation.ts";

describe("URL-mode MCP elicitations", () => {
  const signIn = (url: string) =>
    ({
      mode: "url",
      message: "Sign in to continue.",
      serverName: "crm",
      threadId: "provider-thread-1",
      turnId: "turn-1",
      elicitationId: "sign-in-1",
      url,
      // A server asking to remember the answer gets no way to.
      _meta: { persist: ["session", "always"] },
    }) satisfies EffectCodexSchema.McpServerElicitationRequestParams;

  // Which links are safe is parseMcpElicitationUrl's own test; this is the answer each gets.
  it("accepts a safe link once and cancels any other", () => {
    for (const url of ["https://auth.example.com/authorize?state=1", "http://localhost:4321/cb"]) {
      NodeAssert.deepStrictEqual(toMcpElicitationResponse(signIn(url), "accept"), {
        action: "accept",
      });
    }
    for (const url of ["javascript:alert(1)", "http://example.com/authorize"]) {
      NodeAssert.deepStrictEqual(toMcpElicitationResponse(signIn(url), "accept"), {
        action: "cancel",
      });
    }
  });

  it("never offers or honors a remembered answer", () => {
    const request = signIn("https://auth.example.com/authorize");
    NodeAssert.deepStrictEqual(
      describeMcpElicitation(request).options.map((option) => option.decision),
      ["cancel", "decline", "accept"],
    );
    for (const decision of ["acceptForSession", "acceptAlways"] as const) {
      NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, decision), {
        action: "cancel",
      });
    }
  });
});
