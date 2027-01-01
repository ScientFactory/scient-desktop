// oxlint-disable effecttsgo/node-builtin-import -- Native keyring and metadata-only OS commands are lazy adapters.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import {
  AccountsError,
  type AccountCustomModelKey,
  type CodeSourceAvailability,
  type AccountId,
  type AccountKeyConsumer,
  type AccountDetails,
  type AccountValueSource,
  type OnePasswordConnectInput,
} from "@t3tools/contracts/scient/accounts";
import {
  BUILT_IN_BROWSER_PROFILES,
  type BrowserProfileId,
} from "@t3tools/contracts/browserProfile";
import type { CustomModelConnection } from "@t3tools/contracts/customModels";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ServerConfig } from "../../config.ts";
import { readCloudEngineConfigs } from "../../transcription/CloudEngines.ts";
import { ScientServerSettings } from "../../scientServerSettings.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AccountsSecretStore } from "./AccountsSecretStore.ts";
import {
  customModelSecretName,
  resolveCustomModelKey,
  type CustomModelAccountResolver,
} from "../../customModels.ts";
import {
  parseMacKeychain,
  parseWindowsKeychain,
  selectKeychainCandidates,
} from "./KeychainCandidates.ts";

import { makeCliPasswordStores } from "./CliPasswordStores.ts";
import { makeSettledQueue } from "./settledQueue.ts";
import { checkMacCodeSources, lastCodeSourcesCheck } from "./signIn/codeSourcesHelper.ts";
import { pwnedRange } from "./passwordHealth.ts";

const requireKeyring = NodeModule.createRequire(import.meta.url);
const PROMPT_TIMEOUT = Duration.minutes(2);

export const onePasswordWriteFailure = (cause: unknown) =>
  new AccountsError({
    reason:
      cause instanceof Error && /permission|forbidden|not authorized/i.test(cause.message)
        ? "denied"
        : "unavailable",
    message: "1Password copy could not be written.",
  });
const unavailable = (message: string) => new AccountsError({ reason: "unavailable", message });
/** The Keychain and 1Password can wait on their own prompt: long enough to answer, never forever. */
const withinPrompt = (message: string) =>
  Effect.timeoutOrElse({
    duration: PROMPT_TIMEOUT,
    orElse: () => Effect.fail(unavailable(message)),
  });

export interface OnePasswordClient {
  readonly resolve: (reference: string) => Effect.Effect<Redacted.Redacted<string>, AccountsError>;
  readonly label: string;
  readonly vaults?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly readOnly: boolean;
  }>;
  readonly createLogin?: (input: {
    readonly vaultId: string;
    readonly copyId: string;
    readonly title: string;
    readonly details: AccountDetails;
    readonly field: string;
    readonly value: Redacted.Redacted<string>;
  }) => Effect.Effect<Extract<AccountValueSource, { type: "1password" }>, AccountsError>;
  readonly write?: (
    reference: string,
    value: Redacted.Redacted<string>,
  ) => Effect.Effect<void, AccountsError>;
}

export class AccountSources extends Context.Service<
  AccountSources,
  {
    readonly passwordStores: ReturnType<typeof makeCliPasswordStores>;
    readonly platform: "macos" | "windows" | "linux";
    /** On a Mac: its name, and whether macOS lets Scient read Messages and Mail there. */
    readonly codesHost?: Effect.Effect<{
      readonly computer: string;
      readonly readable: boolean;
      readonly availability?: CodeSourceAvailability;
      readonly messages?: boolean;
      readonly mail?: boolean;
    }>;
    /**
     * Have I Been Pwned's range answer for a 5-hex SHA-1 prefix (padded): the only thing a leak
     * check sends. Absent: leaks aren't checked.
     */
    readonly pwnedRange?: (prefix: string) => Effect.Effect<string, AccountsError>;
    readonly profiles: Effect.Effect<ReadonlyArray<BrowserProfileId>, AccountsError>;
    readonly transcriptionKeyConsumers?: Effect.Effect<
      readonly AccountKeyConsumer[],
      AccountsError
    >;
    readonly customModelKeys: Effect.Effect<ReadonlyArray<AccountCustomModelKey>, AccountsError>;
    readonly keychain: (
      source: Extract<AccountValueSource, { type: "keychain" }>,
    ) => Effect.Effect<Redacted.Redacted<string>, AccountsError>;
    readonly writeKeychain: (
      source: Extract<AccountValueSource, { type: "keychain" }>,
      value: Redacted.Redacted<string>,
    ) => Effect.Effect<void, AccountsError>;
    readonly modelCatalog?: {
      readonly connections: Effect.Effect<readonly CustomModelConnection[], AccountsError>;
      readonly requiresDedicated?: (
        connection: CustomModelConnection,
      ) => Effect.Effect<boolean, AccountsError>;
      readonly readLegacy: (
        connection: CustomModelConnection,
      ) => Effect.Effect<Redacted.Redacted<string> | undefined, AccountsError>;
      readonly removeLegacy: (id: string) => Effect.Effect<void, AccountsError>;
      readonly setBinding: (
        expected: CustomModelConnection,
        binding: Pick<CustomModelConnection, "accountId" | "credentialId">,
      ) => Effect.Effect<boolean, AccountsError>;
      readonly invalidate?: (ids: ReadonlySet<AccountId>, version: string) => Effect.Effect<void>;
      readonly installResolver: (
        resolve: CustomModelAccountResolver,
        migrate: Effect.Effect<void>,
      ) => Effect.Effect<void>;
    };
    readonly customModel: (
      connectionId: string,
    ) => Effect.Effect<Redacted.Redacted<string>, AccountsError>;
    readonly onePassword: (
      input: Redacted.Redacted<OnePasswordConnectInput>,
    ) => Effect.Effect<OnePasswordClient, AccountsError>;
    readonly candidates: (query: string | undefined) => Effect.Effect<
      {
        listed: boolean;
        candidates: ReadonlyArray<import("@t3tools/contracts/scient/accounts").KeychainCandidate>;
      },
      AccountsError
    >;
  }
>()("t3/scient/accounts/AccountSources") {}

export const layer = Layer.effect(
  AccountSources,
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const scient = yield* ScientServerSettings;
    const secrets = yield* AccountsSecretStore;
    const { stateDir } = yield* ServerConfig;
    const catalog = (
      scient.customModelAccounts?.read ??
      settings.getSettings.pipe(Effect.map(({ customModels }) => customModels))
    ).pipe(Effect.mapError(() => unavailable("Custom models settings could not be read.")));
    const hostPlatform = yield* HostProcess.Platform;
    const platform =
      hostPlatform === "darwin" ? "macos" : hostPlatform === "win32" ? "windows" : "linux";
    const passwordStores = makeCliPasswordStores({
      env: yield* HostProcess.Environment,
      platform: hostPlatform,
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => passwordStores.dispose()));
    // 1Password writes whole items, which aliases can name differently: one at a time, across
    // every client, so a reconnect never writes while an earlier call is still settling.
    const writes = makeSettledQueue();
    // Asked of a new process, as snapshots come: soon after a denial, so a grant shows at once
    // when the person comes back, and seldom once readable. One check at a time.
    const codesCheck = yield* Semaphore.make(1);
    const codesReadable = codesCheck.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const known = lastCodeSourcesCheck();
        if (known && now - known.at < (known.readable ? 60_000 : 2_000)) return known;
        yield* checkMacCodeSources();
        return lastCodeSourcesCheck()!;
      }),
    );
    return AccountSources.of({
      passwordStores,
      platform,
      ...(platform === "macos"
        ? {
            codesHost: Effect.map(codesReadable, ({ readable, messages, mail, availability }) => ({
              availability,
              computer: NodeOS.hostname().replace(/\.local$/u, ""),
              readable,
              messages,
              mail,
            })),
          }
        : {}),
      profiles: Effect.succeed(BUILT_IN_BROWSER_PROFILES.map((profile) => profile.id)),
      pwnedRange,
      transcriptionKeyConsumers: readCloudEngineConfigs(stateDir).pipe(
        Effect.map((engines) => {
          const connections = scient.committedCustomModels().connections;
          return engines.flatMap(({ accountId, customModelConnectionId, id, model }) => {
            const linked =
              accountId ?? connections.find(({ id }) => id === customModelConnectionId)?.accountId;
            return linked
              ? [{ accountId: linked, id, name: model, kind: "transcription" as const }]
              : [];
          });
        }),
        Effect.mapError(() => unavailable("Transcription key dependencies could not be read.")),
      ),
      customModelKeys: catalog.pipe(
        Effect.flatMap((value) =>
          Effect.filter(
            value.connections.filter(
              (connection) => connection.credentialId && !connection.accountId,
            ),
            (connection) =>
              (
                scient.customModelAccounts?.requiresDedicated(connection) ?? Effect.succeed(false)
              ).pipe(
                Effect.map((dedicated) => !dedicated),
                Effect.mapError(() => unavailable("Could not check the configured model agents.")),
              ),
          ),
        ),
        Effect.map((connections) =>
          connections.map((connection) => ({
            connectionId: connection.id,
            name: connection.name,
            origin: new URL(connection.baseUrl).origin,
          })),
        ),
      ),
      keychain: Effect.fn("AccountSources.keychain")((source) =>
        Effect.tryPromise({
          try: async () => {
            const { AsyncEntry } = requireKeyring(
              "@napi-rs/keyring",
            ) as typeof import("@napi-rs/keyring");
            const value = await new AsyncEntry(source.service, source.account).getPassword();
            if (value == null) throw unavailable("Keychain item not found.");
            return Redacted.make(value);
          },
          catch: () => unavailable("Keychain item not found or unavailable."),
        }).pipe(
          // macOS asks the user before an app reads another app's item.
          withinPrompt(
            "The Keychain did not answer. Ask the user to allow Scient in the Keychain prompt, then try again.",
          ),
        ),
      ),
      writeKeychain: Effect.fn("AccountSources.writeKeychain")((source, value) =>
        Effect.tryPromise({
          try: async () => {
            const { AsyncEntry } = requireKeyring(
              "@napi-rs/keyring",
            ) as typeof import("@napi-rs/keyring");
            await new AsyncEntry(source.service, source.account).setPassword(Redacted.value(value));
          },
          catch: () => unavailable("System keychain copy could not be written."),
        }),
      ),
      ...(scient.customModelAccounts
        ? {
            modelCatalog: {
              connections: catalog.pipe(Effect.map((value) => value.connections)),
              requiresDedicated: (connection) =>
                scient
                  .customModelAccounts!.requiresDedicated(connection)
                  .pipe(
                    Effect.mapError(() =>
                      unavailable("Could not check the configured model agents."),
                    ),
                  ),
              readLegacy: Effect.fn("AccountSources.readLegacyModelKey")(function* (connection) {
                if (!connection.credentialId) return undefined;
                const stored = yield* secrets
                  .get(customModelSecretName(connection.credentialId))
                  .pipe(
                    Effect.mapError(() => unavailable("Could not read the old Custom models key.")),
                  );
                const key = Option.isSome(stored)
                  ? new TextDecoder().decode(stored.value).trim()
                  : "";
                return key ? Redacted.make(key) : undefined;
              }),
              removeLegacy: (id) =>
                secrets
                  .remove(customModelSecretName(id))
                  .pipe(
                    Effect.mapError(() =>
                      unavailable("Could not retire the old Custom models key."),
                    ),
                  ),
              setBinding: (expected, binding) =>
                scient
                  .customModelAccounts!.setBinding(expected, binding)
                  .pipe(
                    Effect.mapError(() =>
                      unavailable("Could not update the Custom models connection."),
                    ),
                  ),
              invalidate: scient.customModelAccounts.invalidate,
              installResolver: scient.customModelAccounts.install,
            },
          }
        : {}),
      customModel: Effect.fn("AccountSources.customModel")(function* (connectionId) {
        const connection = (yield* catalog).connections.find((entry) => entry.id === connectionId);
        if (!connection) return yield* unavailable("Custom models connection not found.");
        if (connection.accountId)
          return yield* unavailable("Use the saved API key directly in Accounts.");
        const dedicated = yield* (
          scient.customModelAccounts?.requiresDedicated(connection) ?? Effect.succeed(false)
        ).pipe(Effect.mapError(() => unavailable("Could not check the configured model agents.")));
        if (dedicated) return yield* unavailable("This key is kept for its model connection.");
        const resolved = yield* resolveCustomModelKey(connection, secrets);
        if (!resolved.apiKey) return yield* unavailable("Custom models key is unavailable.");
        return resolved.apiKey;
      }),
      onePassword: Effect.fn("AccountSources.onePassword")((hidden) =>
        Effect.tryPromise({
          try: async () => {
            const input = Redacted.value(hidden);
            const sdk = await import("@1password/sdk");
            const client = await sdk.createClient({
              auth:
                input.mode === "service-account"
                  ? input.token
                  : new sdk.DesktopAuth(input.accountName),
              integrationName: "Scient Accounts",
              integrationVersion: "1.0.0",
            });
            const vaults = (await client.vaults.list()).map((vault) => ({
              id: vault.id,
              name: vault.title,
              readOnly: false,
            }));
            const label =
              input.mode === "desktop"
                ? input.accountName
                : vaults.map((vault) => vault.name).join(", ") || "1Password";
            return {
              label,
              vaults,
              createLogin: Effect.fn("AccountSources.onePassword.createLogin")(
                (input: Parameters<NonNullable<OnePasswordClient["createLogin"]>>[0]) =>
                  Effect.tryPromise({
                    try: () =>
                      writes(async () => {
                        const tag = `scient:${input.copyId}`;
                        const previous = (await client.items.list(input.vaultId)).filter((item) =>
                          item.tags.includes(tag),
                        );
                        if (previous.length > 1) throw new Error("Copy identity is ambiguous");
                        if (previous[0]) {
                          const item = await client.items.get(input.vaultId, previous[0].id);
                          const field = item.fields.find((field) => field.id === input.field);
                          if (!field) throw new Error("Copy field is missing");
                          field.value = Redacted.value(input.value);
                          await client.items.put(item);
                          return {
                            type: "1password" as const,
                            reference: `op://${item.vaultId}/${item.id}/${input.field}`,
                          };
                        }
                        const item = await client.items.create({
                          tags: [tag],
                          vaultId: input.vaultId,
                          title: input.title,
                          category: sdk.ItemCategory.Login,
                          fields: [
                            ...(input.details.kind === "website" &&
                            input.details.username !== undefined
                              ? [
                                  {
                                    id: "username",
                                    title: "username",
                                    fieldType: sdk.ItemFieldType.Text,
                                    value: input.details.username,
                                  },
                                ]
                              : []),
                            {
                              id: input.field,
                              title: input.field,
                              fieldType:
                                input.field === "totp"
                                  ? sdk.ItemFieldType.Totp
                                  : sdk.ItemFieldType.Concealed,
                              value: Redacted.value(input.value),
                            },
                          ],
                          websites:
                            "sites" in input.details
                              ? input.details.sites.map((site) => ({
                                  url: site.startsWith("https://") ? site : `https://${site}`,
                                  label: "",
                                  autofillBehavior: site.startsWith("https://")
                                    ? sdk.AutofillBehavior.ExactDomain
                                    : sdk.AutofillBehavior.AnywhereOnWebsite,
                                }))
                              : [],
                        });
                        return {
                          type: "1password" as const,
                          reference: `op://${item.vaultId}/${item.id}/${input.field}`,
                        };
                      }),
                    catch: onePasswordWriteFailure,
                  }).pipe(
                    withinPrompt("1Password did not answer. Unlock 1Password, then try again."),
                  ),
              ),
              write: Effect.fn("AccountSources.onePassword.write")((reference, value) =>
                Effect.tryPromise({
                  try: () =>
                    writes(async () => {
                      const parts = reference.slice(5).split("/");
                      if (parts.length < 3 || reference.includes("?"))
                        throw new Error("Unsupported field reference");
                      const vaultMatches = vaults.filter(
                        (vault) => vault.id === parts[0] || vault.name === parts[0],
                      );
                      if (vaultMatches.length !== 1) throw new Error("Vault not found");
                      const vaultId = vaultMatches[0]!.id;
                      const items = await client.items.list(vaultId);
                      const matches = items.filter(
                        (item) => item.id === parts[1] || item.title === parts[1],
                      );
                      if (matches.length !== 1) throw new Error("Item not found");
                      const item = await client.items.get(vaultId, matches[0]!.id);
                      const section =
                        parts.length === 4
                          ? item.sections.find(
                              (section) => section.id === parts[2] || section.title === parts[2],
                            )
                          : undefined;
                      const fields = item.fields.filter(
                        (field) =>
                          (field.id === parts.at(-1) || field.title === parts.at(-1)) &&
                          (parts.length !== 4 ||
                            (section !== undefined && field.sectionId === section.id)),
                      );
                      if (fields.length !== 1) throw new Error("Field not found");
                      fields[0]!.value = Redacted.value(value);
                      await client.items.put(item);
                    }),
                  catch: onePasswordWriteFailure,
                }).pipe(
                  withinPrompt("1Password did not answer. Unlock 1Password, then try again."),
                ),
              ),
              resolve: Effect.fn("AccountSources.onePassword.resolve")((reference: string) =>
                Effect.tryPromise({
                  try: async () => Redacted.make(await client.secrets.resolve(reference)),
                  catch: () => unavailable("1Password secret could not be resolved."),
                }).pipe(
                  withinPrompt("1Password did not answer. Unlock 1Password, then try again."),
                ),
              ),
            };
          },
          catch: () =>
            unavailable("1Password could not connect. Check the connection in 1Password."),
        }).pipe(withinPrompt("1Password did not answer. Unlock 1Password, then try again.")),
      ),
      candidates: Effect.fn("AccountSources.candidates")(function* (query) {
        if (platform === "linux") return { listed: false, candidates: [] };
        const output = yield* Effect.tryPromise({
          try: () =>
            new Promise<string>((resolve, reject) =>
              NodeChildProcess.execFile(
                platform === "macos" ? "/usr/bin/security" : "cmdkey",
                platform === "macos" ? ["dump-keychain"] : ["/list"],
                { maxBuffer: 16 * 1024 * 1024, timeout: 15_000 },
                (error, stdout) => (error ? reject(error) : resolve(stdout)),
              ),
            ),
          catch: () => unavailable("Keychain item names could not be listed."),
        });
        return {
          listed: true,
          candidates: selectKeychainCandidates(
            platform === "macos" ? parseMacKeychain(output) : parseWindowsKeychain(output),
            query,
          ),
        };
      }),
    });
  }),
);
