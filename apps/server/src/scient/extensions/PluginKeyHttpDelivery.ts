// oxlint-disable effecttsgo/node-builtin-import -- Non-secret registration identities bind source configuration and session scope.
import * as NodeCrypto from "node:crypto";
import {
  ConnectorId,
  isReservedConnectorServerName,
  ExtensionsError,
} from "@t3tools/contracts/scient/extensions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { McpPluginKeyPolicy } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { ProviderRegistryShape } from "../../provider/ProviderRegistry.ts";
import { boundAccountId } from "../accounts/AccountBoundRef.ts";
import type { ConnectorRuntimeShape, EligibleConnector } from "./ExtensionsServices.ts";
import type { PluginKeyBindings } from "./PluginKeyBindings.ts";
import { readLocalPluginContents, readLocalPluginKeyHttpServers } from "./LocalPluginContents.ts";
import { tryLocalPluginRead } from "./LocalPluginFiles.ts";
import { pluginKeyHttpOrigins } from "./PluginKeyHttpServers.ts";
import type { PluginKeyHttpServer } from "./PluginKeyHttpServers.ts";
import { listPluginKeyRoots } from "./PluginKeyStartup.ts";
const fingerprint = (input: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
const denied = () =>
  new ExtensionsError({
    reason: "state-unavailable",
    message: "This plugin server or its bound account is no longer available.",
  });

export const preparePluginKeyHttpDelivery = Effect.fn("PluginKeyHttpDelivery.prepare")(function* (
  providers: ProviderRegistryShape,
  runtime: Pick<ConnectorRuntimeShape, "registerPluginKeyHttp">,
  bindings: PluginKeyBindings["Service"],
  input: {
    readonly agent: ProviderInstanceId;
    readonly projectId: ProjectId | undefined;
    readonly cwd: string | undefined;
    readonly policies: ReadonlyArray<McpPluginKeyPolicy>;
  },
) {
  const provider = (yield* providers.getProviders).find(
    (provider) => provider.instanceId === input.agent,
  );
  const connectors: EligibleConnector[] = [];
  const serverNames: Record<string, string> = {};
  if (
    !runtime.registerPluginKeyHttp ||
    !provider ||
    (provider.driver !== "claudeAgent" && provider.driver !== "codex")
  )
    return { connectors, serverNames };
  for (const policy of input.policies) {
    if (!policy.path) continue;
    const root = policy.path;
    const target = {
      agent: input.agent,
      pluginId: policy.bindingPluginId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
    };
    const servers = yield* tryLocalPluginRead(() => readLocalPluginKeyHttpServers(root));
    const initialEligibility = yield* bindings.list(
      target,
      policy.requiredKeys,
      pluginKeyHttpOrigins(servers),
    );
    if (initialEligibility.status !== "ready") continue;
    const expectedRefs = new Map(
      initialEligibility.keys.map((key) => [key.envName, key.accountRef]),
    );
    // A setting the plugin no longer declares a key may still be bound and fill a header. It is
    // held to that binding too, so whose key a server sends is known and can't change under it.
    const undeclared = [...new Set(servers.flatMap((server) => server.envNames))].filter(
      (envName) => !expectedRefs.has(envName),
    );
    if (undeclared.length > 0)
      for (const key of (yield* bindings.list(target, undeclared)).keys)
        expectedRefs.set(key.envName, key.accountRef);
    // Every binding a server is held to: another key in a setting's place is another registration.
    const bindingIdentity = fingerprint([...expectedRefs]);
    for (const server of servers) {
      if (provider.driver === "codex" && isReservedConnectorServerName(server.name)) continue;
      // One bound only after it was read here would be sent as whatever it is bound to by then.
      if (server.envNames.some((envName) => expectedRefs.get(envName) === undefined)) continue;
      const origin = new URL(server.url).origin;
      const originAllowed = yield* Effect.forEach(server.envNames, (envName) =>
        bindings.resolveKey({
          ...target,
          envName,
          origin,
          expectedRef: expectedRefs.get(envName),
          auditAllowed: false,
        }),
      ).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!originAllowed) continue;
      const generation = fingerprint([
        input.agent,
        input.projectId ?? null,
        policy.bindingPluginId,
        bindingIdentity,
        root,
        server,
      ]);
      const alias = `pkey-${generation.slice(0, 24)}`;
      const nativeName =
        provider.driver === "claudeAgent"
          ? `plugin:${policy.pluginName}:${server.name}`
          : server.name;
      if (
        provider.driver === "codex" &&
        provider.mcpServers?.some(
          (native) => native.name === nativeName && native.pluginId !== policy.bindingPluginId,
        )
      )
        continue;
      if (Object.values(serverNames).includes(nativeName)) return yield* denied();
      const authorize = Effect.fn("PluginKeyHttpDelivery.authorize")(function* (
        scope: Parameters<
          Parameters<NonNullable<ConnectorRuntimeShape["registerPluginKeyHttp"]>>[0]["authorize"]
        >[0],
      ) {
        const thread = scope?.thread;
        if (!thread || thread.providerInstanceId !== input.agent) return yield* denied();
        const actions = yield* providers.getProviderPluginActionsForInstance(input.agent);
        if (!actions || (yield* actions.isRetired)) return yield* denied();
        const current = (yield* listPluginKeyRoots(actions, input.cwd, true)).find(
          (plugin) => plugin.id === policy.bindingPluginId && plugin.enabled,
        );
        if (current?.root !== root) return yield* denied();
        const contents = yield* tryLocalPluginRead(() => readLocalPluginContents(root));
        if (!(yield* bindings.checkBindings(target, contents.requiredKeys, expectedRefs)))
          return yield* denied();
        const fresh = (yield* tryLocalPluginRead(() => readLocalPluginKeyHttpServers(root))).find(
          (candidate) => candidate.name === server.name,
        );
        if (
          !fresh ||
          fingerprint([
            input.agent,
            input.projectId ?? null,
            policy.bindingPluginId,
            bindingIdentity,
            root,
            fresh,
          ]) !== generation
        )
          return yield* denied();
        // Check every required key, including declared settings not used by this server.
        // The session cache serves only Redacted values and checks a lock-free Accounts epoch.
        for (const envName of contents.requiredKeys ?? [])
          yield* bindings.resolveForSession(thread.providerSessionId, {
            ...target,
            envName,
            ...(fresh.envNames.includes(envName) ? { origin } : {}),
            expectedRef: expectedRefs.get(envName),
          });
        return yield* injectPluginKeyHeaders(fresh, (envName) =>
          bindings.resolveForSession(thread.providerSessionId, {
            ...target,
            envName,
            origin,
            expectedRef: expectedRefs.get(envName),
          }),
        );
      }, Effect.mapError(denied));
      connectors.push(
        yield* runtime.registerPluginKeyHttp({
          connectorId: ConnectorId.make(`con_pk${generation.slice(0, 32)}`),
          serverName: alias,
          displayName: `${policy.pluginName}: ${server.name}`,
          url: server.url,
          projectId: input.projectId,
          // By the setting each is for, as a stored connector's keys are.
          usesAccounts: server.envNames.toSorted().flatMap((envName) => {
            const ref = expectedRefs.get(envName);
            return ref === undefined ? [] : Option.toArray(boundAccountId(ref));
          }),
          authorize,
        }),
      );
      serverNames[alias] = nativeName;
    }
  }
  return { connectors, serverNames };
}, Effect.orDie);

const injectPluginKeyHeaders = Effect.fn("PluginKeyHttpDelivery.injectHeaders")(function* (
  server: PluginKeyHttpServer,
  resolve: (envName: string) => Effect.Effect<Redacted.Redacted<string>, ExtensionsError>,
) {
  const values = new Map<string, string>();
  for (const name of server.envNames) {
    const value = Redacted.value(yield* resolve(name));
    if (/[\r\n\0]/.test(value)) return yield* denied();
    values.set(name, value);
  }
  const headers = Object.fromEntries(
    Object.entries(server.headers).map(([name, template]) => [
      name,
      template.replace(
        /\$\{(?:user_config\.)?([A-Za-z_][A-Za-z0-9_]{0,127})\}/g,
        (_match, variable: string) => values.get(variable) ?? "",
      ),
    ]),
  );
  return { headers, secrets: [...values.values()] };
});
