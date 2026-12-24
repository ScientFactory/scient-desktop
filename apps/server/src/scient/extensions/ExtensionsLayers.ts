/**
 * Server composition of Scient Extensions: every owner's service layer plus the
 * shared change feed. Provided to the runtime dependencies so provider session
 * preparation, the HTTP routes and the WebSocket RPCs share one instance each.
 */
import * as Layer from "effect/Layer";

// SCIENT-FORK:START — Scient Accounts: migrate and encrypt connector envelopes through the shared vault.
import * as AccountsConnectorCredentials from "../accounts/AccountsConnectorCredentials.ts";
import { AccountVaultLive } from "../accounts/AccountsLayers.ts";
import * as MailboxCodeSource from "../accounts/mailboxCodeSource.ts";
// SCIENT-FORK:END
import * as ConnectorRuntime from "./connectors/ConnectorRuntime.ts";
import * as GitHubSourceControlCredential from "./connectors/GitHubSourceControlCredential.ts";
import * as ExtensionsDiscover from "./discover/ExtensionsDiscover.ts";
import * as ExtensionDeliveryReceipts from "./ExtensionDeliveryReceipts.ts";
import { changeFeedLayer } from "./ExtensionsRpcHandlers.ts";
import * as AgentPluginRouting from "./plugins/AgentPluginRouting.ts";
import * as PluginConnectorEligibility from "./plugins/PluginConnectorEligibility.ts";
import { optionalToolkitsLayer } from "./plugins/BuiltInPluginContents.ts";
import * as ScientPluginRegistry from "./plugins/ScientPluginRegistry.ts";
import * as PluginKeyBindings from "./PluginKeyBindings.ts";
import * as ProviderPluginManagement from "./ProviderPluginManagement.ts";
import * as ScientThreadMcpStatusBridge from "./ScientThreadMcpStatusBridge.ts";

// One eligibility instance beneath both the runtime (which checks it) and the
// plugin registry (which publishes it); likewise one Agent Plugins routing, read by session
// preparation.
const ConnectorCoreLive = Layer.merge(
  ConnectorRuntime.layer.pipe(
    Layer.provide(AccountsConnectorCredentials.layer.pipe(Layer.provide(AccountVaultLive))),
    Layer.provide(GitHubSourceControlCredential.layer),
  ),
  ExtensionDeliveryReceipts.layer,
).pipe(Layer.provideMerge(Layer.merge(PluginConnectorEligibility.layer, AgentPluginRouting.layer)));

const ExtensionOwnersLive = Layer.mergeAll(
  ScientPluginRegistry.layer.pipe(Layer.provide(optionalToolkitsLayer)),
  PluginKeyBindings.layer,
  ExtensionsDiscover.layer,
  ProviderPluginManagement.layer,
).pipe(Layer.provideMerge(ConnectorCoreLive));

export const ScientExtensionsLayerLive = Layer.mergeAll(
  changeFeedLayer,
  ScientThreadMcpStatusBridge.layer,
  MailboxCodeSource.layer,
).pipe(Layer.provideMerge(ExtensionOwnersLive));
