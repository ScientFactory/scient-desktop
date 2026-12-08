/**
 * The daily credential inventory's Source Control and dictation counts, read from state Scient
 * already keeps: the last discovery of each forge's sign-in, and the configured cloud speech
 * engines. Nothing is probed or read for this alone.
 *
 * @module CredentialInventories
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ServerConfig } from "../config.ts";
import { cloudEngineEndpoint, readCloudEngineConfigs } from "../transcription/CloudEngines.ts";
import { CredentialAnalytics, type CredentialState } from "./CredentialAnalytics.ts";
import { discoveredSourceControl } from "./SourceControlCredentials.ts";

/** Cloud speech engines with a key, by provider and the host they send audio to. */
const dictationStates = (stateDir: string) =>
  readCloudEngineConfigs(stateDir).pipe(
    Effect.map((engines) =>
      engines.flatMap((engine): ReadonlyArray<CredentialState> => {
        if (engine.accountId === undefined && engine.customModelConnectionId === undefined)
          return [];
        const site = cloudEngineEndpoint(engine)?.host;
        return [
          {
            credential: {
              kind: "dictation",
              id: engine.id,
              owner: engine.provider,
              ...(site === undefined ? {} : { site }),
            },
            working: true,
          },
        ];
      }),
    ),
    Effect.orElseSucceed(() => undefined),
  );

/** Adds the Source Control and dictation sources, when the server counts credentials at all. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const credentials = yield* Effect.serviceOption(CredentialAnalytics);
    if (Option.isNone(credentials)) return;
    const { stateDir } = yield* ServerConfig;
    // Before any discovery this run the source can't list, so the ledger keeps what it has.
    yield* credentials.value.inventorySource(
      ["source_control"],
      Effect.sync(discoveredSourceControl),
    );
    yield* credentials.value.inventorySource(["dictation"], dictationStates(stateDir));
  }),
);
