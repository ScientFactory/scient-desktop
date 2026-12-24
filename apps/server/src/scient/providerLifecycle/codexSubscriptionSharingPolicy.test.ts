import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { rejectCodexSubscriptionSharing } from "./codexSubscriptionSharingPolicy.ts";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { newlyRequestedCodexSubscriptionSharing } from "./codexSubscriptionSharingPolicy.ts";

describe("deferred Codex subscription sharing", () => {
  const id = ProviderInstanceId.make("personal");
  const managed = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      [id]: { driver: ProviderDriverKind.make("codex"), config: { setupMode: "managed" } },
    },
  };
  it("blocks new default and named instance activation", () => {
    expect(newlyRequestedCodexSubscriptionSharing(DEFAULT_SERVER_SETTINGS, managed)).toBe(id);
    const managedDefault = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        ...DEFAULT_SERVER_SETTINGS.providerInstances,
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          config: { setupMode: "managed" },
        },
      },
    };
    expect(newlyRequestedCodexSubscriptionSharing(DEFAULT_SERVER_SETTINGS, managedDefault)).toBe(
      ProviderInstanceId.make("codex"),
    );
  });
  it("allows unrelated updates, native configuration, and recovery from a saved unsupported mode", () => {
    expect(
      newlyRequestedCodexSubscriptionSharing(managed, {
        ...managed,
        providerInstances: {
          [id]: {
            driver: ProviderDriverKind.make("codex"),
            config: { setupMode: "managed" },
            displayName: "Personal",
          },
        },
      }),
    ).toBeUndefined();
    expect(
      newlyRequestedCodexSubscriptionSharing(managed, DEFAULT_SERVER_SETTINGS),
    ).toBeUndefined();
    expect(
      newlyRequestedCodexSubscriptionSharing(DEFAULT_SERVER_SETTINGS, DEFAULT_SERVER_SETTINGS),
    ).toBeUndefined();
  });

  // regression: e434651620 merge(upstream): align T3 through 468ade3049
  it.effect.each(
    ["import", "install"].map((operation) => ({
      caseTitle: `rejects ${operation} before any side effect`,
      operation,
    })),
  )("$caseTitle", ({ operation }) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(rejectCodexSubscriptionSharing(id, operation));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
