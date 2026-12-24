/**
 * The daily credential inventory's Source Control and dictation counts, read from state Scient
 * already keeps: the last discovery of each forge's sign-in, and the configured cloud speech
 * engines with the Accounts status of the key each names. Nothing is probed or read for this alone.
 *
 * @module CredentialInventories
 */
import type { AccountKeyRefusal, AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { CustomModelConnection } from "@t3tools/contracts/customModels";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ServerConfig } from "../config.ts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import { ScientServerSettings } from "../scientServerSettings.ts";
import {
  cloudEngineEndpoint,
  readCloudEngineConfigs,
  type CloudEngineConfig,
} from "../transcription/CloudEngines.ts";
import { CredentialAnalytics, type CredentialState } from "./CredentialAnalytics.ts";
import { discoveredSourceControl } from "./SourceControlCredentials.ts";

type EngineBinding = Pick<
  CloudEngineConfig,
  "id" | "provider" | "model" | "baseUrl" | "accountId" | "customModelConnectionId"
>;

/**
 * Cloud speech engines with a key, by provider and the host they send audio to. One works while
 * the Accounts key it names, directly or through its custom-model connection, is saved, not
 * refused, and not refused to this engine itself. A key never seen working (unused or mistyped)
 * and a connection's own key, which has no status, leave their engine out rather than guessed.
 */
export function dictationStates(
  engines: ReadonlyArray<EngineBinding>,
  accounts: ReadonlyArray<Pick<AccountSummary, "accountId" | "signIn">>,
  connections: ReadonlyArray<Pick<CustomModelConnection, "id" | "accountId">>,
  refusals: ReadonlyArray<Pick<AccountKeyRefusal, "accountId" | "use">>,
): ReadonlyArray<CredentialState> {
  return engines.flatMap((engine): ReadonlyArray<CredentialState> => {
    const accountId =
      engine.accountId ??
      connections.find(({ id }) => id === engine.customModelConnectionId)?.accountId;
    if (accountId === undefined) return [];
    const key = accounts.find((account) => account.accountId === accountId);
    if (key !== undefined && key.signIn === undefined) return [];
    const site = cloudEngineEndpoint(engine)?.host;
    return [
      {
        credential: {
          kind: "dictation",
          id: engine.id,
          owner: engine.provider,
          ...(site === undefined ? {} : { site }),
        },
        working:
          key !== undefined &&
          key.signIn?.state !== "failed" &&
          !refusals.some(
            ({ accountId: refused, use }) =>
              refused === accountId && use.kind === "voice" && use.id === engine.id,
          ),
      },
    ];
  });
}

/** Adds the Source Control and dictation sources, when the server counts credentials at all. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const credentials = yield* Effect.serviceOption(CredentialAnalytics);
    if (Option.isNone(credentials)) return;
    const { stateDir } = yield* ServerConfig;
    const accounts = yield* AccountsService;
    const settings = yield* ScientServerSettings;
    // Before any discovery this run the source can't list, so the ledger keeps what it has.
    yield* credentials.value.inventorySource(
      ["source_control"],
      Effect.sync(discoveredSourceControl),
    );
    // Locked or unreadable Accounts can't say which keys work, so the ledger keeps what it has.
    yield* credentials.value.inventorySource(
      ["dictation"],
      Effect.all([readCloudEngineConfigs(stateDir), accounts.snapshot]).pipe(
        Effect.map(([engines, snapshot]) =>
          dictationStates(
            engines,
            snapshot.accounts,
            settings.committedCustomModels().connections,
            snapshot.keyRefusals ?? [],
          ),
        ),
        Effect.orElseSucceed(() => undefined),
      ),
    );
  }),
);
