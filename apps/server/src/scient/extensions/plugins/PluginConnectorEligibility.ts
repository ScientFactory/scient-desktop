/**
 * Deny plugin connectors outside committed enabled/verified ownership even if their own record
 * remains enabled; revocation cannot depend on a successful connector write. Before publication or
 * on unreadable registry state, deny all. Keep this lock-free seam below both owners to avoid
 * dependency cycles.
 */
import type { ConnectorId } from "@t3tools/contracts/scient/extensions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/** What a plugin declares for a connector: a server's address, or a program Scient runs. */
export const PLUGIN_PROGRAM = "program";

export interface PluginConnectorEligibilityShape {
  /**
   * `pluginId` is the connector record's `source.pluginId` when its source is
   * a plugin, otherwise `undefined`; connectors not sourced from a plugin are
   * always eligible here. With `isAt`, it must also be where the plugin has its server now: one
   * that could not be moved there yet would send what it holds to the server's old place.
   */
  readonly isEligible: (input: {
    readonly connectorId: ConnectorId;
    readonly pluginId: string | undefined;
    readonly isAt?: (declared: string) => boolean;
  }) => Effect.Effect<boolean>;
  /**
   * Called only by the plugin registry: each connector an enabled, verified plugin has, with what
   * the plugin declares for it. `undefined` means ownership is unknown (not yet loaded, or the
   * plugin state file is unreadable).
   */
  readonly publish: (eligible: ReadonlyMap<ConnectorId, string> | undefined) => Effect.Effect<void>;
}

export class PluginConnectorEligibility extends Context.Service<
  PluginConnectorEligibility,
  PluginConnectorEligibilityShape
>()("t3/scient/extensions/plugins/PluginConnectorEligibility") {}

const make = Effect.gen(function* () {
  const eligible = yield* Ref.make<ReadonlyMap<ConnectorId, string> | undefined>(undefined);
  return PluginConnectorEligibility.of({
    isEligible: Effect.fn("PluginConnectorEligibility.isEligible")(function ({
      connectorId,
      pluginId,
      isAt,
    }) {
      return pluginId === undefined
        ? Effect.succeed(true)
        : Ref.get(eligible).pipe(
            Effect.map((declared) => {
              const place = declared?.get(connectorId);
              return place !== undefined && isAt?.(place) !== false;
            }),
          );
    }),
    publish: Effect.fn("PluginConnectorEligibility.publish")(function (next) {
      return Ref.set(eligible, next);
    }),
  });
});

/** Provide once, beneath both `ConnectorRuntime` and `ScientPluginRegistry`. */
export const layer = Layer.effect(PluginConnectorEligibility, make);
