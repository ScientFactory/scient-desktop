/**
 * Moves an MCP server from the environment's settings to a connector of the same name, on the
 * person's request. The connector is added first and the settings entry then turned off, never
 * deleted, so its keys stay for going back. See "Moving a settings server" in the extensions guide.
 */
import {
  type ConnectorAddInput,
  type ConnectorAddResult,
  ExtensionsError,
  type SettingsServerMoveInput,
} from "@t3tools/contracts/scient/extensions";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { ServerProviders } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { settingsMoveReach } from "@t3tools/shared/settingsServerDelivery";
import * as Equal from "effect/Equal";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

import { settingsServerIdentity } from "./ConnectorIdentity.ts";
import { connectorProviderSupport } from "./ConnectorProviderSupport.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import { hostedAccessOf, isImportedKey, isKeyHeader } from "./connectors/LocalConnectorImport.ts";
import type { ConnectorRuntimeShape } from "./ExtensionsServices.ts";
import { mcpServerUnchanged } from "./mcpServersPrecondition.ts";

type MovedServer = Pick<ConnectorAddInput, "target" | "credential" | "headers" | "oauthClient">;

const refused = (message: string) => new ExtensionsError({ reason: "unsupported", message });

const isKey = ({ name, value }: { readonly name: string; readonly value: string }) =>
  isImportedKey(name, { value, names: [] });

/** The connector a settings server becomes, or why it has to stay where it is. */
const connectorOfSettingsServer = (
  name: string,
  settings: Pick<
    ServerSettings,
    "mcpServers" | "projectSettingsOverrides" | "disabledAgentMcpServers"
  >,
): MovedServer | { readonly stays: string } => {
  const { transport } = settings.mcpServers[name]!;
  const values = transport.type === "stdio" ? transport.env : transport.headers;
  const oauth = transport.type === "http" ? transport.oauth : undefined;
  const texts = [
    ...(transport.type === "stdio" ? [transport.command, ...transport.args] : [transport.url]),
    ...values.map(({ value }) => value),
    oauth?.clientId ?? "",
    oauth?.clientSecret?.value ?? "",
  ];
  if (texts.some((text) => text.includes("${")))
    return {
      stays: `${name} takes a value from an environment variable (\${NAME}), which connectors don't do. It keeps working from settings.`,
    };
  if (
    Object.values(settings.projectSettingsOverrides).some(
      (project) => project?.mcpServers?.[name] !== undefined,
    )
  )
    return {
      stays: `A project has its own setting for ${name}. Remove that from the project's settings first.`,
    };
  if (settings.disabledAgentMcpServers.includes(name))
    return {
      stays: `An agent’s own server named ${name} is turned off in settings, which could keep this one from your agents. It stays in settings.`,
    };
  if (oauth?.issuer !== undefined || oauth?.tokenEndpoint !== undefined)
    return {
      stays: `${name} names its own sign-in server, which connectors can't. It keeps working from settings.`,
    };
  if (
    values.some(({ value, sensitive }) => sensitive && value === "") ||
    oauth?.clientSecret?.value === ""
  )
    return { stays: `A saved key of ${name} is missing. Edit the server and enter it again.` };
  if (transport.type === "stdio") {
    if (
      texts.some((text) => text.trim() !== text) ||
      // The launcher rewrites proxy exclusions and may replace the lookup proxy.
      values.some(
        ({ name }) =>
          name === "__proto__" ||
          /^(?:NO|ALL|HTTPS)_PROXY$/iu.test(name) ||
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(name),
      )
    )
      return {
        stays: "Moving this command could change its spaces or variables. It stays in settings.",
      };
    if (values.some((entry) => entry.sensitive || isKey(entry)))
      return {
        stays: "As a connector, agents could read this command’s key. It stays in settings.",
      };
    return {
      target: {
        type: "local-command",
        command: transport.command,
        args: transport.args,
        environment: values.map((entry) => ({
          name: entry.name,
          value: entry.value,
          secret: false,
        })),
      },
    };
  }
  const identity = settingsServerIdentity({ name, transport });
  if (identity !== undefined) {
    const others = [
      settings.mcpServers,
      ...Object.values(settings.projectSettingsOverrides).map(
        (project) => project.mcpServers ?? {},
      ),
    ];
    for (const servers of others) {
      for (const [other, entry] of Object.entries(servers)) {
        if (
          other !== name &&
          entry.transport &&
          settingsServerIdentity({ name: other, transport: entry.transport }) === identity
        )
          return {
            stays: `Another server in settings already connects to this service. ${name} stays in settings.`,
          };
      }
    }
  }
  const access = hostedAccessOf(
    values.map((entry) => ({
      name: entry.name,
      value: entry.value,
      secret: entry.sensitive || isKeyHeader(entry.name) || isKey(entry),
    })),
  );
  if (oauth && (access.credential || access.headers?.some((header) => header.secret)))
    return {
      stays: "This server has both a key and a sign-in app. Moving it could lose the sign-in app.",
    };
  return {
    target: { type: "url", url: transport.url },
    ...access,
    ...(oauth === undefined
      ? {}
      : {
          oauthClient: {
            clientId: oauth.clientId,
            ...(oauth.clientSecret === undefined ? {} : { clientSecret: oauth.clientSecret.value }),
          },
        }),
  };
};

export const moveSettingsServer = Effect.fn("SettingsServerMove.move")(function* (
  input: SettingsServerMoveInput,
  services: {
    readonly settings: Pick<
      ServerSettingsService["Service"],
      "getSettings" | "updateSettings" | "managedPolicy"
    >;
    readonly connectors: Pick<ConnectorRuntimeShape, "add">;
    readonly providers: Effect.Effect<ServerProviders>;
    readonly sql: SqlClient.SqlClient;
  },
): Effect.fn.Return<ConnectorAddResult, ExtensionsError> {
  const { settings, connectors, sql } = services;
  const { name } = input;
  const changed = () =>
    new ExtensionsError({
      reason: "invalid-input",
      message: `${name} changed in settings since you opened this. Look at it again, then move it.`,
    });
  if (isManagedSettingPath(settings.managedPolicy, "mcpServers"))
    return yield* refused("These servers are managed by your organization. They stay in settings.");
  const current = yield* settings.getSettings.pipe(
    Effect.tapError((error) => Effect.logWarning("settings could not be read for a move", error)),
    Effect.mapError(
      () =>
        new ExtensionsError({
          reason: "state-unavailable",
          message: "Scient couldn't read this environment's settings.",
        }),
    ),
  );
  const source = current.mcpServers[name];
  if (!source || !mcpServerUnchanged(current, name, input.server)) return yield* changed();

  // Include archived and child threads. Either switch would change what that thread gets.
  const checkThreads = Effect.gen(function* () {
    const rows = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND json_type(payload_json, ${`$.toolOverrides.mcpServers."${name}"`}) IS NOT NULL LIMIT 1`.pipe(
      Effect.mapError(() => refused("Scient couldn't check the server switches in your threads.")),
    );
    if (rows.length)
      return yield* refused(
        `A thread has its own switch for ${name}. The server stays in settings.`,
      );
  });
  const eligible = (snapshot: ServerSettings, providers: ServerProviders) => {
    const moved = connectorOfSettingsServer(name, snapshot);
    if ("stays" in moved) return moved;
    const conflict = providers.find((provider) =>
      provider.mcpServers?.some((server) => server.name === name),
    );
    if (conflict)
      return {
        stays: `${conflict.displayName ?? conflict.instanceId} already has a server named ${name}.`,
      };
    const reach = settingsMoveReach(
      source,
      snapshot,
      providers,
      connectorProviderSupport(providers),
    );
    if (reach.stops.length)
      return {
        stays: `${reach.stops.join(", ")} would lose access to ${name}. It stays in settings.`,
      };
    if (!Equal.equals(reach.newAgents, input.newAgents ?? []))
      return { stays: "Your agents changed. Check who will get this server and try again." };
    return moved;
  };
  const moved = eligible(current, yield* services.providers);
  if ("stays" in moved) return yield* refused(moved.stays);
  yield* checkThreads;

  // Saving an inline key for the first time adds a storage marker. Rollback must match
  // the materialized entry actually written, not a prediction based on the old entry.
  let switchedOff: McpServerConfig | undefined;
  const turnOff = Effect.gen(function* () {
    yield* checkThreads;
    const providers = yield* services.providers;
    // A rejected guard returns the current snapshot without applying the patch.
    let accepted = false;
    const written = yield* settings
      .updateSettings(
        { mcpServers: { [name]: { ...input.server, enabled: false } } },
        (snapshot) => {
          accepted =
            Equal.equals(snapshot.mcpServers[name], source) &&
            !("stays" in eligible(snapshot, providers));
          return accepted;
        },
      )
      .pipe(Effect.mapError(() => refused(`Scient couldn't turn off ${name} in settings.`)));
    const off = written.mcpServers[name];
    if (!accepted || off?.enabled !== false) return yield* changed();
    if (source.enabled) switchedOff = off;
  });
  return yield* connectors
    .add({ ...moved, displayName: name, serverName: name }, { enabled: source.enabled, turnOff })
    .pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          const off = switchedOff;
          if (!off) return;
          const failed = () =>
            new ExtensionsError({
              reason: "state-unavailable",
              message: `${error.message} Scient couldn't turn ${name} back on. Check it in settings.`,
            });
          const restored = yield* settings
            .updateSettings({ mcpServers: { [name]: input.server } }, (snapshot) =>
              Equal.equals(snapshot.mcpServers[name], off),
            )
            .pipe(Effect.mapError(failed));
          if (!Equal.equals(restored.mcpServers[name], { ...off, enabled: true }))
            return yield* failed();
        }),
      ),
    );
}, Effect.uninterruptible);
