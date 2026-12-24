/**
 * Which of Scient's connectors a Claude query registers, and what the thread's delivery receipt
 * says afterwards. The Claude query runner keeps the CLI calls, their deadlines and its retries.
 *
 * Claude replaces a native server when a client registers the same name, so a connector gives way to
 * a server the user configured. Only the running CLI knows those.
 */
import type { ExtensionDeliverySkipReason } from "@t3tools/contracts/scient/extensions";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  McpConnectorRegistrationReporter,
  McpProviderSessionConfig,
} from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";

export interface ClaudeConnectors {
  /** Connectors that give way to a native server of the same name. */
  readonly yielding: ReadonlyArray<string>;
  /**
   * Connectors that stand in for a plugin's own server, by the plugin's server name they register
   * under. They replace that server on purpose, so they never give way.
   */
  readonly pluginServers: Readonly<Record<string, string>>;
  /** The native servers the CLI last listed in this folder, for when it can't list them now. */
  readonly lastNativeServerNames: ReadonlyArray<string>;
  /** Taken when the query starts, so the query that started last owns the receipt. */
  readonly beginRegistration: Effect.Effect<McpConnectorRegistrationReporter>;
}

export function claudeConnectors(
  session: McpProviderSessionConfig | undefined,
  lastNativeServerNames: ReadonlyArray<string>,
): ClaudeConnectors | undefined {
  if (session === undefined || session.connectors.length === 0) return undefined;
  const pluginServers = session.pluginKeyServerNames ?? {};
  const names = session.connectors.map((connector) => connector.serverName);
  return {
    yielding: names.filter((name) => pluginServers[name] === undefined),
    pluginServers: Object.fromEntries(
      names.flatMap((name) => {
        const server = pluginServers[name];
        return server === undefined ? [] : [[name, server]];
      }),
    ),
    lastNativeServerNames,
    beginRegistration: session.beginConnectorRegistration ?? Effect.succeed(() => Effect.void),
  };
}

export const beginClaudeConnectorRegistration = Effect.fn("ClaudeConnectorRegistration.begin")(
  function* <Server>(input: {
    readonly connectors: ClaudeConnectors | undefined;
    readonly threadId: ThreadId;
    readonly mcpServers: Readonly<Record<string, Server>>;
  }) {
    const { connectors, threadId, mcpServers } = input;
    const yielding = connectors?.yielding ?? [];
    // The name each receipt entry registers under.
    const registeredNames = new Map([
      ...yielding.map((name) => [name, name] as const),
      ...Object.entries(connectors?.pluginServers ?? {}),
    ]);
    const report =
      connectors === undefined || registeredNames.size === 0
        ? undefined
        : yield* connectors.beginRegistration;
    let withheld = new Map<string, ExtensionDeliverySkipReason>();

    const settle = (delivered: (registeredName: string) => boolean) =>
      report === undefined
        ? Effect.void
        : report({
            withheld: [...registeredNames].flatMap(([serverName, registeredName]) => {
              const reason = withheld.get(serverName);
              if (reason !== undefined) return [{ serverName, reason }];
              return delivered(registeredName)
                ? []
                : [{ serverName, reason: "registration-failed" as const }];
            }),
          });

    return {
      /**
       * The servers to register, without the connectors a native server's name takes. Every server
       * the CLI lists before anything is registered is the user's own. When it can't list them, a
       * connector named like one it last listed is withheld too.
       */
      choose: Effect.fn("ClaudeConnectorRegistration.choose")(function* <E>(
        nativeServerNames: Effect.Effect<Iterable<string>, E>,
      ) {
        if (yielding.length === 0) return mcpServers;
        const native = yield* nativeServerNames.pipe(
          Effect.map((names) => ({ names, reason: "name-collision" as const })),
          Effect.catch(() =>
            Effect.logWarning("orchestration-v2.claude-native-mcp-status-unavailable", {
              threadId,
            }).pipe(
              Effect.as({
                names: connectors?.lastNativeServerNames ?? [],
                reason: "native-servers-unknown" as const,
              }),
            ),
          ),
        );
        const taken = new Set(native.names);
        withheld = new Map(
          yielding.filter((name) => taken.has(name)).map((name) => [name, native.reason]),
        );
        if (withheld.size === 0) return mcpServers;
        yield* Effect.logInfo("orchestration-v2.claude-connectors-withheld", {
          threadId,
          servers: [...withheld.keys()],
          reason: native.reason,
        });
        return Object.fromEntries(
          Object.entries(mcpServers).filter(([name]) => !withheld.has(name)),
        );
      }),
      /** Registration never finished, so it delivered nothing. */
      abandoned: Effect.suspend(() => settle(() => false)),
      /** A fallback reopen registers fewer servers, so a missing one failed too. */
      settled: (failed: ReadonlyArray<string>) =>
        settle((name) => Object.hasOwn(mcpServers, name) && !failed.includes(name)),
    };
  },
);
