import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  ProviderConnectionOperation,
  ProviderConnectionStartInput,
  ProviderConnectionSubmitAuthorizationCodeInput,
  ProviderConnectionSummary,
  ProviderRuntimeSummary,
} from "./providerLifecycle.ts";

const decodeAuthorizationCode = Schema.decodeUnknownSync(
  ProviderConnectionSubmitAuthorizationCodeInput,
);
const decodeConnectionOperation = Schema.decodeUnknownSync(ProviderConnectionOperation);
const decodeRuntimeSummary = Schema.decodeUnknownSync(ProviderRuntimeSummary);
const decodeTypedRuntimeSummary = Schema.decodeSync(ProviderRuntimeSummary);
const encodeRuntimeSummary = Schema.encodeSync(ProviderRuntimeSummary);

describe("ProviderConnectionSubmitAuthorizationCodeInput", () => {
  it("rejects control characters before the value reaches a provider process", () => {
    expect(() =>
      decodeAuthorizationCode({
        instanceId: "claudeAgent",
        operationId: "connection-1",
        authorizationCode: `provider${String.fromCharCode(10)}code`,
      }),
    ).toThrow();
  });

  it("accepts a bounded OAuth redirect URL without widening provider-side validation", () => {
    const callbackUrl = `http://127.0.0.1:51234/?code=${"x".repeat(9_000)}`;
    expect(
      decodeAuthorizationCode({
        instanceId: "antigravity",
        operationId: "connection-1",
        authorizationCode: callbackUrl,
      }).authorizationCode,
    ).toBe(callbackUrl);
    expect(() =>
      decodeAuthorizationCode({
        instanceId: "antigravity",
        operationId: "connection-1",
        authorizationCode: "x".repeat(16_385),
      }),
    ).toThrow();
  });
});

describe("ProviderConnectionOperation", () => {
  it("round-trips complete native authorization URLs through the lifecycle handoff", () => {
    const encode = Schema.encodeSync(ProviderConnectionOperation);
    for (const length of [8_192, 8_193, 16_384]) {
      const prefix = "https://accounts.google.com/o/oauth2/v2/auth?state=";
      const authorizationUrl = `${prefix}${"x".repeat(length - prefix.length)}`;
      const operation = {
        operationId: "antigravity-connection-1",
        method: "antigravity_google",
        status: "waiting_for_browser",
        startedAt: "2026-10-12T08:00:00.000Z",
        finishedAt: null,
        message: "Finish sign in.",
        authorizationUrl,
        authorizationUrlKind: "primary",
      };
      expect(
        decodeConnectionOperation(encode(decodeConnectionOperation(operation))).authorizationUrl,
      ).toBe(authorizationUrl);
      expect(() =>
        decodeConnectionOperation({ ...operation, authorizationUrl: "x".repeat(16_385) }),
      ).toThrow();
    }
  });

  it("accepts Droid's provider-opened browser state without an invented URL", () => {
    const decoded = decodeConnectionOperation({
      operationId: "droid-connection-1",
      method: "droid_device_pairing",
      status: "waiting_for_browser",
      startedAt: "2026-08-23T08:00:00.000Z",
      finishedAt: null,
      message: "Finish signing in securely in your browser.",
    });

    expect(decoded.method).toBe("droid_device_pairing");
    expect(decoded).not.toHaveProperty("authorizationUrl");
    expect(decoded).not.toHaveProperty("userCode");
  });
});

describe("ProviderRuntimeSummary", () => {
  const summary = {
    source: "system",
    supportTier: "fully_assisted",
    target: "darwin-arm64",
    actions: ["install"],
    managedVersion: null,
    previousManagedVersion: null,
    operation: null,
    message: "Scient is using the system Codex runtime.",
  } as const;

  it.each(
    (["binary", "npx", "uvx"] as const).map((distribution) => ({
      caseTitle: `round-trips ${distribution} registry ownership without credentials or invented historical installers`,
      distribution,
    })),
  )("$caseTitle", ({ distribution }) => {
    const installation = {
      agentId: "example-agent",
      distribution,
      version: "1.2.3",
      installRoot: `/owned/example/${distribution}`,
      executablePath: `/owned/example/${distribution}/agent`,
      ...(distribution === "binary"
        ? {}
        : {
            installer: "/tools/package-manager",
            packageSpec: "example@1.2.3",
            packageVersion: "1.2.3",
          }),
    };
    const decoded = decodeRuntimeSummary({
      ...summary,
      source: "registry",
      actions: ["remove"],
      installation: { ...installation, credential: "must-not-cross-the-wire" },
    });
    expect(decoded.installation).toEqual(installation);
    expect(decodeTypedRuntimeSummary(encodeRuntimeSummary(decoded))).toEqual(decoded);
    if (distribution === "binary") expect(decoded.installation).not.toHaveProperty("installer");
    expect(() =>
      decodeRuntimeSummary({
        ...summary,
        source: "registry",
        installation: { ...installation, installer: "" },
      }),
    ).toThrow();
  });

  it("decodes display-only runtime diagnostics without credential fields", () => {
    expect(
      decodeRuntimeSummary({
        ...summary,
        diagnostics: {
          executable: "/opt/homebrew/bin/codex",
          version: "0.147.0",
          homePath: "/srv/scient/codex-home",
          backend: "macOS native",
          credential: "must-not-cross-the-wire",
        },
      }).diagnostics,
    ).toEqual({
      executable: "/opt/homebrew/bin/codex",
      version: "0.147.0",
      homePath: "/srv/scient/codex-home",
      backend: "macOS native",
    });
    expect(
      decodeRuntimeSummary({
        ...summary,
        diagnostics: {
          executable: "codex",
          version: null,
          homePath: null,
          backend: "macOS native",
          credential: "must-not-cross-the-wire",
        },
      }).diagnostics,
    ).not.toHaveProperty("credential");
  });
});

describe("provider sign-in lists", () => {
  const decodeSummary = Schema.decodeUnknownSync(ProviderConnectionSummary);
  const decodeStart = Schema.decodeUnknownSync(ProviderConnectionStartInput);
  const account = {
    id: "openai-codex",
    name: "ChatGPT Plus/Pro",
    kind: "account",
    connected: false,
    canDisconnect: false,
  };

  it("rejects an account id that is not a plain provider id", () => {
    for (const id of ["has space", "semi;colon", "../up", "x".repeat(129)]) {
      expect(() =>
        decodeStart({ instanceId: "scient", method: "scient_agent_account", account: id }),
      ).toThrow();
      expect(() =>
        decodeSummary({
          methods: [],
          canDisconnect: false,
          operation: null,
          accounts: [{ ...account, id }],
        }),
      ).toThrow();
    }
  });
});

describe("sign-in request ids", () => {
  const decodeStart = Schema.decodeUnknownSync(ProviderConnectionStartInput);
  const start = { instanceId: "antigravity", method: "antigravity_google" };

  // regression: 80dff32bf5 feat(providers): carry the client's sign-in request id on its operation
  it.each(["id/with/slashes", "line\nbreak"])("rejects %j", (signInRequestId) => {
    expect(() => decodeStart({ ...start, signInRequestId })).toThrow();
  });
});
