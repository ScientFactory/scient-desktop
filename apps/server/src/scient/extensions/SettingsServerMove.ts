/**
 * Moves an MCP server from the environment's settings to a connector of the same name, on the
 * person's request. The connector is added first and the settings entry then turned off, never
 * deleted, so its keys stay for going back. Anything a connector would do differently is refused
 * and the entry keeps working: docs/internals/scient-extensions.md, "Moving a settings server".
 */
import {
  type ConnectorAddInput,
  type ConnectorAddResult,
  ExtensionsError,
  type McpServerConfig,
  type ServerSettings,
  type SettingsServerMoveInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { REFERENCE } from "../../mcp/mcpEnvironmentReferences.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import { hostedAccessOf, isImportedKey, isKeyHeader } from "./connectors/LocalConnectorImport.ts";
import type { ConnectorRuntimeShape } from "./ExtensionsServices.ts";
import { mcpServerUnchanged } from "./mcpServersPrecondition.ts";

type MovedServer = Pick<ConnectorAddInput, "target" | "credential" | "headers" | "oauthClient">;

const refused = (message: string) => new ExtensionsError({ reason: "unsupported", message });

const isKey = ({ name, value }: { readonly name: string; readonly value: string }) =>
  isImportedKey(name, { value, names: [] });

/** The connector a settings server becomes, or why it has to stay where it is. */
export const connectorOfSettingsServer = (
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
  if (texts.some((text) => text.search(REFERENCE) >= 0))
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
      stays: `Your agents' own server named ${name} is turned off, which would turn this one off too. Turn it back on under Found in your agents first.`,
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
  if (transport.type === "stdio")
    return {
      target: {
        type: "local-command",
        command: transport.command,
        args: transport.args,
        environment: values.map((entry) => ({
          name: entry.name,
          value: entry.value,
          secret: entry.sensitive || isKey(entry),
        })),
      },
    };
  return {
    target: { type: "url", url: transport.url },
    ...hostedAccessOf(
      values.map((entry) => ({
        name: entry.name,
        value: entry.value,
        secret: entry.sensitive || isKeyHeader(entry.name) || isKey(entry),
      })),
    ),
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
    readonly settings: Pick<ServerSettingsService["Service"], "getSettings" | "updateSettings">;
    readonly connectors: Pick<ConnectorRuntimeShape, "add" | "remove" | "update">;
  },
): Effect.fn.Return<ConnectorAddResult, ExtensionsError> {
  const { settings, connectors } = services;
  const { name } = input;
  const changed = () =>
    new ExtensionsError({
      reason: "invalid-input",
      message: `${name} changed in settings since you opened this. Look at it again, then move it.`,
    });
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
  if (current.mcpServers[name] === undefined || !mcpServerUnchanged(current, name, input.server))
    return yield* changed();
  const moved = connectorOfSettingsServer(name, current);
  if ("stays" in moved) return yield* refused(moved.stays);
  const added = yield* connectors.add({ ...moved, displayName: name, serverName: name });
  const { connectorId } = added.connector;
  // Agents get one of the two: while the entry is on, its name wins over the connector's.
  const off: McpServerConfig = { ...input.server, enabled: false };
  yield* Effect.gen(function* () {
    if (!input.server.enabled) yield* connectors.update({ connectorId, enabled: false });
    yield* settings
      .updateSettings({
        mcpServers: { [name]: off },
        mcpServersExpected: { [name]: input.server },
      })
      .pipe(
        Effect.mapError((error) =>
          error.operation === "mcp-server-changed"
            ? changed()
            : new ExtensionsError({
                reason: "state-unavailable",
                message: `Scient couldn't turn off ${name} in settings, so nothing was moved.`,
              }),
        ),
      );
  }).pipe(Effect.tapError(() => connectors.remove({ connectorId }).pipe(Effect.ignore)));
  return added;
}, Effect.uninterruptible);
