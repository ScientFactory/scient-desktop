import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import * as T3ChatAccounts from "../t3chat/T3ChatAccounts.ts";
import * as AccountDeletion from "./AccountDeletion.ts";
import * as AccountEmails from "./AccountEmails.ts";

const signingKey = new TextEncoder().encode("clerk-webhook-test-signing-key");
const signingSecret = `whsec_${Base64.encode(signingKey)}`;

const config = {
  clerkWebhookSigningSecret: Redacted.make(signingSecret),
  managedEndpointNamespace: "dev",
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
} as unknown as RelayConfiguration.RelayConfiguration["Service"];

const layerAccountDeletionTest = (
  fakeDb: RelayDb.RelayDb["Service"],
  calls: Array<string>,
  emailEnabled = true,
) =>
  AccountDeletion.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        emailEnabled
          ? Layer.mock(AccountEmails.AccountEmails, {
              sendDeletionNotice: ({ to }) =>
                to.startsWith("bounce")
                  ? Effect.fail(
                      new AccountEmails.AccountEmailFailed({ cause: new Error("rejected") }),
                    )
                  : Effect.sync(() => void calls.push(`notice ${to}`)),
            })
          : AccountEmails.layerDisabled,
        Layer.succeed(RelayDb.RelayDb, fakeDb),
        Layer.succeed(RelayDb.RelayTransactions, { withTransaction: (effect) => effect }),
        Layer.succeed(RelayConfiguration.RelayConfiguration, config),
        Layer.mock(T3ChatAccounts.T3ChatAccounts, {
          available: true,
          getLink: () => Effect.succeed({} as never),
          unlink: ({ userId }) =>
            userId === "user_broken"
              ? Effect.fail(
                  new T3ChatAccounts.T3ChatRequestFailed({
                    operation: "unlink",
                    cause: new Error("unavailable"),
                  }),
                )
              : Effect.sync(() => void calls.push(`unlink-t3chat ${userId}`)),
        }),
        Layer.mock(EnvironmentLinks.EnvironmentLinks, {
          getForUser: () => Effect.succeed(null),
        }),
        Layer.mock(EnvironmentCredentials.EnvironmentCredentials, {}),
        Layer.mock(HookInbox.HookInbox, {
          clear: ({ endpointKey }) => Effect.sync(() => void calls.push(`clear ${endpointKey}`)),
        }),
        Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {
          prepareDeprovision: () => Effect.succeed(null),
          deprovision: ({ environmentId }) =>
            Effect.sync(() => {
              calls.push(`deprovision ${environmentId}`);
              return true;
            }),
        }),
      ),
    ),
  );

describe("AccountDeletion", () => {
  it.effect("stores no address for a deletion notice while sending is off", () => {
    const inserted: Array<unknown> = [];
    const fakeDb = {
      insert: () => ({
        values: (row: unknown) => ({
          onConflictDoNothing: () => Effect.sync(() => void inserted.push(row)),
        }),
      }),
    } as unknown as RelayDb.RelayDb["Service"];

    return Effect.gen(function* () {
      const accounts = yield* AccountDeletion.AccountDeletion;
      yield* accounts.request({ userId: "user_1", notifyEmail: "primary@example.com" });
      expect(inserted).toEqual([expect.objectContaining({ userId: "user_1", notifyEmail: null })]);
    }).pipe(Effect.provide(layerAccountDeletionTest(fakeDb, [], false)));
  });
});
