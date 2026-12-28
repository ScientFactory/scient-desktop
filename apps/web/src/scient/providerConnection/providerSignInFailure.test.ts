import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { providerSignInFailure } from "./providerSignInFailure";

const codex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "0.147.0",
  status: "ready",
  auth: { status: "authenticated", required: true },
  checkedAt: "2026-12-08T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: { methods: ["codex_browser"], canDisconnect: true, operation: null },
};

const failedOperation = (failedAfterSignIn?: boolean) =>
  ({
    operationId: "connect-1",
    method: "codex_browser",
    status: "failed",
    startedAt: "2026-12-08T00:00:00.000Z",
    finishedAt: "2026-12-08T00:01:00.000Z",
    message: "The sign-in page closed before it finished.",
    ...(failedAfterSignIn ? { failedAfterSignIn } : {}),
  }) as const;

describe("providerSignInFailure", () => {
  it("names each sign-in failure with a closed code and the words the person saw", () => {
    expect(providerSignInFailure(codex)).toBeNull();
    expect(
      providerSignInFailure({
        ...codex,
        status: "warning",
        auth: { status: "unauthenticated", required: true, rejected: true },
        message: "Codex sign-in expired. Sign in again.",
      }),
    ).toEqual({
      reason: "sign-in-expired",
      error: { message: "Codex sign-in expired. Sign in again.", code: "codex/sign-in-expired" },
    });
    // Claude, Droid and Grok report a plain sign-out as a warning: only `rejected` means refused.
    expect(
      providerSignInFailure({
        ...codex,
        status: "warning",
        auth: { status: "unauthenticated", required: true },
        message: "Not signed in.",
      })?.error.code,
    ).toBe("codex/signed-out");
    expect(providerSignInFailure(codex, failedOperation())?.error).toEqual({
      message: "The sign-in page closed before it finished.",
      code: "codex/sign-in-failed",
    });
    expect(providerSignInFailure(codex, failedOperation(true))?.reason).toBe(
      "sign-in-failed-after-sign-in",
    );
    // Muse's own sign-in flow arrives as a bare attempt while its auth stays unknown.
    expect(
      providerSignInFailure(
        { ...codex, driver: ProviderDriverKind.make("muse"), auth: { status: "unknown" } },
        { status: "failed", message: "Meta refused the sign-in." },
      )?.error,
    ).toEqual({ message: "Meta refused the sign-in.", code: "muse/sign-in-failed" });
    // A model account's Reconnect reports what was shown for it, under its own reason.
    expect(
      providerSignInFailure({ ...codex, driver: ProviderDriverKind.make("scient-agent") }, null, {
        message: "Anthropic is signed out",
      }),
    ).toEqual({
      reason: "account-signed-out",
      error: { message: "Anthropic is signed out", code: "scient-agent/account-signed-out" },
    });
  });
});
