import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import type * as EffectCodexSchema from "effect-codex-app-server/schema";

import {
  describeMcpElicitation,
  toMcpElicitationResponse,
  validateMcpElicitationUrl,
} from "./CodexMcpElicitation.ts";

describe("URL-mode MCP elicitation validation", () => {
  it("allows https and loopback http URLs and extracts the real host", () => {
    NodeAssert.deepStrictEqual(
      validateMcpElicitationUrl("https://auth.example.com/login?next=/app"),
      {
        url: "https://auth.example.com/login?next=/app",
        host: "auth.example.com",
      },
    );
    NodeAssert.deepStrictEqual(
      validateMcpElicitationUrl("https://auth.example.com/login?email=user@example.com"),
      {
        url: "https://auth.example.com/login?email=user@example.com",
        host: "auth.example.com",
      },
    );
    NodeAssert.deepStrictEqual(validateMcpElicitationUrl("http://localhost:8080/callback"), {
      url: "http://localhost:8080/callback",
      host: "localhost:8080",
    });
    NodeAssert.deepStrictEqual(validateMcpElicitationUrl("http://127.0.0.1:4321/auth"), {
      url: "http://127.0.0.1:4321/auth",
      host: "127.0.0.1:4321",
    });
    NodeAssert.deepStrictEqual(validateMcpElicitationUrl("http://[::1]:4321/auth"), {
      url: "http://[::1]:4321/auth",
      host: "[::1]:4321",
    });
  });

  it("rejects non-https non-loopback schemes, userinfo, control characters, and malformed URLs", () => {
    for (const bad of [
      "",
      "http://example.com/auth",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "https://user:pass@example.com/auth",
      "https://user@example.com/auth",
      "https://@example.com/auth",
      "https://example.com/auth\r\nX-Injected: 1",
      "https://example.com/auth\tfoo",
      " https://example.com/auth",
      "not-a-url",
      undefined,
      null,
      123,
    ]) {
      NodeAssert.equal(
        validateMcpElicitationUrl(bad),
        undefined,
        `Expected rejection for ${String(bad)}`,
      );
    }
  });

  it("never advertises or honors persistence options for URL-mode elicitations", () => {
    const request = {
      mode: "url",
      message: "Finish signing in.",
      serverName: "crm",
      threadId: "thread-1",
      turnId: "turn-1",
      elicitationId: "elicit-1",
      url: "https://auth.example.com/oauth",
      _meta: {
        app_name: "CRM",
        persist: ["session", "always"],
        allowPersistentApproval: true,
      },
    } satisfies EffectCodexSchema.McpServerElicitationRequestParams;

    NodeAssert.deepStrictEqual(describeMcpElicitation(request), {
      appName: "CRM",
      options: [
        { decision: "cancel", label: "Cancel" },
        { decision: "decline", label: "Decline" },
        { decision: "accept", label: "Approve" },
      ],
    });
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "accept"), { action: "accept" });
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "decline"), { action: "decline" });
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "cancel"), { action: "cancel" });
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "acceptForSession"), {
      action: "cancel",
    });
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "acceptAlways"), {
      action: "cancel",
    });
  });
});
