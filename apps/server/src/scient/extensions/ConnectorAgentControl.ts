// oxlint-disable effecttsgo/node-builtin-import -- Resolves a bundle path against the chat's folder.
/**
 * Agents see, add and run the user's connectors, hosted and local, through the same runtime calls
 * the Extensions page makes: Discover's entries, the add, turning on and off, restarting, the test
 * and the sign-in. Nothing here installs or signs in on its own.
 */
import * as NodePath from "node:path";

import {
  type ConnectorAccountLabel,
  type ConnectorAddInput,
  type ConnectorSummary,
  type DiscoverEntry,
  ExtensionsError,
  isConnectorAvailableIn,
  resolveConnectorReference,
} from "@t3tools/contracts/scient/extensions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { VaultSecretRef } from "@t3tools/contracts/scient/secrets";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerConfig from "../../config.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import {
  agentStatusOf,
  oneLine,
  setupAdvice,
  type AgentConnectorStatus,
} from "./connectors/agentStatus.ts";
import { connectorHostOf } from "./connectors/ConnectorDiscovery.ts";
import { observeFeature } from "./connectors/observedFeature.ts";
import {
  type ConnectorLocation,
  ConnectorRuntime,
  ExtensionsDiscover,
  type ExtensionsDiscoverShape,
} from "./ExtensionsServices.ts";

const MAX_FOUND = 10;
const CURATED_ONLY_PREFIX = "scient.curated/";
/** GitHub's own server connects with Source Control's account, set up on the page. */
const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp/";

const invalid = (message: string) => new ExtensionsError({ reason: "invalid-input", message });
const notFound = (message: string) => new ExtensionsError({ reason: "not-found", message });

const services = Effect.gen(function* () {
  const runtime = yield* Effect.serviceOption(ConnectorRuntime);
  if (Option.isNone(runtime))
    return yield* new ExtensionsError({
      reason: "unsupported",
      message: "Connectors are unavailable here.",
    });
  return {
    runtime: runtime.value,
    discover: yield* Effect.serviceOption(ExtensionsDiscover),
    observed: observeFeature(Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService))),
  };
});

/** Whether the person gave this connector to the calling agent; every agent when none were chosen. */
const forThisAgent = (
  summary: Pick<ConnectorSummary, "agents">,
  caller: ProviderInstanceId | undefined,
) => summary.agents === undefined || caller === undefined || summary.agents.includes(caller);

/** Said with the name the agent asked for, so it learns nothing it did not already say. */
const notForThisAgent = (asked: string) =>
  `${asked} is not available to this agent. The person can choose this agent on its page in Settings → Extensions.`;

/**
 * What a name an agent gave picks out. A server name or connector id is exact, among every
 * connector. Otherwise `resolveConnectorReference` reads it among those this agent may use: a
 * display name or account label several share, as two accounts of one service may, is `ambiguous`,
 * never a guess. `hidden` means only other agents' connectors match.
 */
export type ConnectorMatch =
  | { readonly type: "found"; readonly summary: ConnectorSummary }
  | { readonly type: "ambiguous"; readonly candidates: ReadonlyArray<ConnectorSummary> }
  | { readonly type: "hidden"; readonly summary: ConnectorSummary }
  | { readonly type: "none" };

export const matchConnector = (
  connectors: ReadonlyArray<ConnectorSummary>,
  name: string,
  caller: ProviderInstanceId | undefined,
): ConnectorMatch => {
  const wanted = name.trim();
  const exact = connectors.find(
    (item) => item.serverName === wanted || item.connectorId === wanted,
  );
  if (exact !== undefined)
    return forThisAgent(exact, caller)
      ? { type: "found", summary: exact }
      : { type: "hidden", summary: exact };
  const mine = resolveConnectorReference(
    connectors.filter((item) => forThisAgent(item, caller)),
    wanted,
  );
  if (mine.type === "found") return { type: "found", summary: mine.connector };
  if (mine.type === "ambiguous") return { type: "ambiguous", candidates: mine.candidates };
  const others = resolveConnectorReference(connectors, wanted);
  if (others.type === "found") return { type: "hidden", summary: others.connector };
  if (others.type === "ambiguous") return { type: "hidden", summary: others.candidates[0]! };
  return { type: "none" };
};

/** Several connectors this agent may use share the name it gave; their server names tell them apart. */
export const ambiguousName = (asked: string, candidates: ReadonlyArray<ConnectorSummary>) =>
  invalid(
    `Several connections match ${asked}, including ${candidates
      .map((item) =>
        item.accountLabel === undefined
          ? item.serverName
          : `${item.serverName} (${item.accountLabel})`,
      )
      .join(
        ", ",
      )}. If the request doesn't identify one, ask the user which to use. Pass its exact server name.`,
  );

const byId = (connectors: ReadonlyArray<ConnectorSummary>, connectorId: string) =>
  connectors.find((item) => item.connectorId === connectorId);

/**
 * The one connector a name picks out for this agent. One given to other agents only comes back
 * marked, so each caller says so in its own way without learning more of it.
 */
const requireSummary = Effect.fn("ConnectorAgentControl.find")(function* (
  name: string,
  caller: ProviderInstanceId | undefined,
) {
  const { runtime } = yield* services;
  const match = matchConnector((yield* runtime.list()).connectors, name, caller);
  switch (match.type) {
    case "none":
      return yield* notFound(`No connector is named ${name}. scient_connector_list shows them.`);
    case "ambiguous":
      return yield* ambiguousName(name, match.candidates);
    case "hidden":
      return { summary: match.summary, forThisAgent: false };
    case "found":
      return { summary: match.summary, forThisAgent: true };
  }
});

/** Whether a Scient connector goes by this name; false where Scient has no connectors. */
export const isScientConnector = Effect.fn("ConnectorAgentControl.isScientConnector")(
  function* (name: string) {
    const { runtime } = yield* services;
    return matchConnector((yield* runtime.list()).connectors, name, undefined).type !== "none";
  },
  Effect.orElseSucceed(() => false),
);

/**
 * The server name an installed connector's name picks out for this agent, for runtime calls that
 * look a name up themselves: a shared display name is refused here rather than guessed there.
 * Names that match nothing this agent may use pass through, so the runtime's own answer stands.
 */
export const resolveConnectorName = Effect.fn("ConnectorAgentControl.resolveName")(function* (
  name: string,
  caller: ProviderInstanceId | undefined,
  options?: { readonly preferLocal?: boolean },
) {
  const { runtime } = yield* services;
  const match = matchConnector((yield* runtime.list()).connectors, name, caller);
  if (match.type === "found") return match.summary.serverName;
  if (match.type !== "ambiguous") return name;
  const local = match.candidates.filter((item) => item.local !== undefined);
  if (options?.preferLocal === true && local.length === 1) return local[0]!.serverName;
  return yield* ambiguousName(name, match.candidates);
});

const rowOf = (summary: ConnectorSummary, projectId?: ProjectId | undefined) => {
  const host = summary.local === undefined ? connectorHostOf(summary.url) : undefined;
  const missing = [
    ...(summary.local?.missing ?? []),
    ...(summary.status === "needs-credential" ? ["its key"] : []),
  ];
  const problem = summary.local?.missingProgram ?? summary.lastError;
  return {
    connector: summary.serverName,
    name: summary.displayName,
    ...(summary.accountLabel === undefined ? {} : { account: summary.accountLabel }),
    kind: summary.local === undefined ? ("hosted" as const) : ("local" as const),
    ...(host === undefined ? {} : { host }),
    scope: summary.availability.type,
    // Delivery's own rule for the chat's project, a project's choice of another account included.
    here: isConnectorAvailableIn(summary, projectId),
    on: summary.enabled,
    status: agentStatusOf(summary),
    ...(problem === undefined ? {} : { lastError: oneLine(problem) }),
    ...(missing.length === 0 ? {} : { missing }),
  };
};

/** What the private card asks for a hosted entry: its API key, or the user's own sign-in app. */
type Needs = "key" | "sign-in-app";

/** What `connectors.add` gets for an entry an agent adds, or why the user must add it. */
const agentAddTarget = (
  entry: DiscoverEntry,
):
  | { readonly target: ConnectorAddInput["target"]; readonly needs?: Needs }
  | { readonly reason: string } => {
  if (!entry.installable) return { reason: entry.unsupportedReason ?? "Scient can't run it." };
  const remote = entry.remotes.find(
    (item) => item.type === "streamable-http" && !item.requiresInput,
  );
  const onPage = "the user adds it from its page in Settings → Extensions → Discover";
  if (remote !== undefined) {
    if (remote.url === GITHUB_MCP_URL)
      return { reason: `It connects with the user's GitHub account: ${onPage}` };
    return {
      target: entry.name.startsWith(CURATED_ONLY_PREFIX)
        ? { type: "catalog", name: entry.name, url: remote.url }
        : { type: "registry", name: entry.name, version: entry.version, url: remote.url },
      ...(entry.apiKey !== undefined
        ? { needs: "key" as const }
        : entry.oauthClientRequired === true
          ? { needs: "sign-in-app" as const }
          : {}),
    };
  }
  if (entry.localPackage !== undefined)
    return {
      target: {
        type: "local-package",
        name: entry.name,
        version: entry.version,
        package: entry.localPackage,
        environment: [],
      },
    };
  if (entry.localBundle !== undefined)
    return {
      target: {
        type: "registry-bundle",
        name: entry.name,
        version: entry.version,
        bundle: entry.localBundle,
      },
    };
  if (entry.address !== undefined)
    return { reason: `It needs the address of its server: ${onPage}` };
  return { reason: entry.unsupportedReason ?? "Scient can't run it." };
};

/**
 * `connectors` are the ones this agent may use. One added for other agents only is named neither
 * as added nor as addable: adding it again would make a second copy.
 */
const foundRow = (
  entry: DiscoverEntry,
  connectors: ReadonlyArray<ConnectorSummary>,
  elsewhere: ReadonlySet<string>,
) => {
  const choice = agentAddTarget(entry);
  const added = connectors.find((item) => item.connectorId === entry.installedConnectorId);
  const forOthers =
    entry.installedConnectorId !== undefined && elsewhere.has(entry.installedConnectorId);
  const description = entry.tagline ?? entry.description;
  const host =
    "target" in choice && "url" in choice.target ? connectorHostOf(choice.target.url) : undefined;
  return {
    name: entry.name,
    ...(entry.title === undefined ? {} : { title: entry.title }),
    ...(description === undefined ? {} : { description: oneLine(description, 200) }),
    ...(host === undefined ? {} : { host }),
    // Only Scient's picks carry hosting; a Registry server is a third party's listing.
    hosting: entry.hosting ?? "Not checked by Scient",
    addable: "target" in choice && added === undefined && !forOthers,
    ...(forOthers
      ? {
          reason:
            "Already added for other agents. The person can choose this agent on its page in Settings → Extensions.",
        }
      : "reason" in choice
        ? { reason: choice.reason }
        : {}),
    ...(added === undefined ? {} : { added: added.serverName }),
  };
};

/** Scient's picks, then the Registry's, for a query; each name once. */
const searchEntries = Effect.fn("ConnectorAgentControl.search")(function* (
  discover: ExtensionsDiscoverShape,
  query: string,
) {
  const [curated, registry] = yield* Effect.all(
    [
      discover.search({ scope: "curated", query }),
      discover.search({ scope: "registry", query, limit: MAX_FOUND }).pipe(Effect.result),
    ],
    { concurrency: 2 },
  );
  const byName = new Map<string, DiscoverEntry>();
  const published = registry._tag === "Success" ? registry.success.entries : [];
  // Picks for the subject only follow the Registry's best, which name what was asked for.
  const leading = curated.bySubject ? published.slice(0, MAX_FOUND / 2) : [];
  for (const entry of [...leading, ...curated.entries, ...published])
    if (!byName.has(entry.name)) byName.set(entry.name, entry);
  return { entries: [...byName.values()], registry };
});

/** How many names a missed add offers in its place. */
const MAX_CANDIDATES = 3;

/**
 * An add names a connector exactly. A miss offers the closest names this agent may add, for
 * the agent to choose from: a guess is never added for it.
 */
const missedName = Effect.fn("ConnectorAgentControl.missedName")(function* (
  discover: ExtensionsDiscoverShape,
  from: string,
  elsewhere: ReadonlySet<string>,
) {
  const { entries } = yield* searchEntries(discover, from).pipe(
    Effect.orElseSucceed(() => ({ entries: [] as ReadonlyArray<DiscoverEntry> })),
  );
  const names = entries
    .filter(
      (entry) =>
        entry.installedConnectorId === undefined || !elsewhere.has(entry.installedConnectorId),
    )
    .slice(0, MAX_CANDIDATES)
    .map((entry) => entry.name);
  return notFound(
    names.length === 0
      ? `Discover has nothing named ${from}. scient_connector_list {"query":"…"} finds its name.`
      : `Discover has nothing named exactly ${from}. Closest: ${names.join(", ")}. Add one by that name, or scient_connector_list {"query":"${from.replaceAll('"', "")}"} shows more.`,
  );
});

/** The user's connectors and, for a query, ones Scient can add (its own picks, then the Registry). */
export const listConnectors = Effect.fn("ConnectorAgentControl.list")(function* (input: {
  readonly query?: string | undefined;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  /** The chat's project, so each row says whether it reaches this chat. */
  readonly projectId?: ProjectId | undefined;
}) {
  const { runtime, discover, observed } = yield* services;
  // A blank query is no query.
  const query = input.query?.trim() || undefined;
  return yield* observed("connectors.agent.list", { searched: query !== undefined })(
    Effect.gen(function* () {
      const { connectors } = yield* runtime.list();
      const mine = connectors.filter((connector) =>
        forThisAgent(connector, input.providerInstanceId),
      );
      const elsewhere = new Set(
        connectors.filter((item) => !mine.includes(item)).map((item) => item.connectorId),
      );
      const rows = mine.map((summary) => rowOf(summary, input.projectId));
      if (query === undefined) return { connectors: rows };
      if (Option.isNone(discover))
        return { connectors: rows, found: [], message: "Discover is unavailable here." };
      const { entries, registry } = yield* searchEntries(discover.value, query);
      const cut =
        entries.length > MAX_FOUND ||
        (registry._tag === "Success" && registry.success.message !== undefined);
      return {
        connectors: rows,
        found: entries.slice(0, MAX_FOUND).map((entry) => foundRow(entry, mine, elsewhere)),
        ...(registry._tag === "Failure"
          ? {
              message: "The MCP Registry could not be searched just now; these are Scient's picks.",
            }
          : cut
            ? { message: `Showing the first ${MAX_FOUND} matches. Narrow the query to see others.` }
            : {}),
      };
    }),
    (listed) => ({
      connectors: listed.connectors.length,
      found: "found" in listed ? listed.found.length : 0,
    }),
  );
});

/** What the agent does next with a connector in this state. */
export const nextStep = (summary: ConnectorSummary, status: AgentConnectorStatus) => {
  const name = summary.displayName;
  const server = summary.serverName;
  switch (status) {
    case "needs-setup":
    case "needs-sign-in":
      return setupAdvice(summary);
    case "error":
      return `${name} has a problem: ${oneLine(summary.local?.problem ?? summary.lastError ?? "it did not start")} scient_connector_check {"connector":"${server}"} shows more${summary.local === undefined ? "" : "; scient_connector_copy fixes it"}.`;
    case "off":
      return `${name} is off: scient_connector_control {"connector":"${server}","action":"on"} turns it on.`;
    case "ready":
      return `New chats get its tools (they appear under ${server}). In this chat, call them through scient_connector_check {"connector":"${server}","calls":[{"tool":"…","arguments":{…}}]}.`;
  }
};

/** Where an added or saved connector is on, as its report says it. */
const reachOf = (summary: ConnectorSummary, projectId?: ProjectId) => {
  if (!summary.enabled) return "";
  if (summary.availability.type === "all-projects")
    return summary.withheldIn?.length
      ? ", on except where another account is selected"
      : ", on for every project";
  const ids = summary.availability.projectIds;
  if (ids.length === 0) return ", with no projects selected";
  if (projectId && ids.length === 1 && ids[0] === projectId)
    return summary.chosenIn?.includes(projectId)
      ? ", selected as this project's account for this service"
      : ", on for this project only";
  return ", on for selected projects";
};

/** How a connector stands after an agent added or saved it, and what is left to do. */
export const changeReport = (
  verb: "Added" | "Saved",
  summary: ConnectorSummary,
  tools: ReadonlyArray<string>,
  projectId?: ProjectId,
) => {
  const status = agentStatusOf(summary);
  const reach = reachOf(summary, projectId);
  const undo =
    verb === "Saved" ? " The user can undo this on its page in Settings → Extensions." : "";
  return {
    connector: summary.serverName,
    status,
    tools,
    missing: rowOf(summary).missing ?? [],
    message: `${verb} ${summary.displayName}${reach}. ${nextStep(summary, status)}${undo}`,
  };
};

const testedTools = Effect.fn("ConnectorAgentControl.testedTools")(function* (
  summary: ConnectorSummary,
  location: ConnectorLocation | undefined,
) {
  const { runtime } = yield* services;
  const tested = yield* runtime.test({ connectorId: summary.connectorId, location });
  return tested.outcome === "ok"
    ? { tools: tested.tools.map((tool) => tool.name) }
    : { tools: [], problem: tested.message ?? `Its test ended with ${tested.outcome}.` };
});

/**
 * The user's answers in Scient's private card, which never pass through the chat: an API key
 * (kept in Accounts, returned as its reference), or their own sign-in app's ID and secret.
 */
export interface AddAsks {
  readonly key: (request: {
    readonly name: string;
    readonly reason: string;
    readonly site: string;
    readonly header?: string;
  }) => Effect.Effect<{ readonly secretRef: VaultSecretRef } | { readonly problem: string }>;
  readonly signInApp: (request: {
    readonly name: string;
    readonly redirectUri: string | undefined;
  }) => Effect.Effect<
    { readonly clientId: string; readonly clientSecret?: string } | { readonly problem: string }
  >;
}

const isPath = (from: string) => /\.(mcpb|zip)$/iu.test(from) && !/^https?:\/\//iu.test(from);

/** Where an agent's add puts the connector: every project (the default), or the chat's own. */
export type AddScope = "project" | "all";

const isHostedTarget = (target: ConnectorAddInput["target"]) =>
  target.type === "url" || target.type === "registry" || target.type === "catalog";

/**
 * Adds a Discover or Registry entry by name, a hosted connector by https address, a `.mcpb`
 * file or a command, as the Extensions page would; it is on for every project unless `scope` is "project".
 */
export const addConnector = Effect.fn("ConnectorAgentControl.add")(function* (input: {
  readonly from: string;
  /** Runs `from` as a program with these arguments. */
  readonly args?: ReadonlyArray<string> | undefined;
  /** A command's variables or an address's request headers; null has the user enter a key. */
  readonly values?: AskedValues | undefined;
  /** Where a relative bundle path is read from: the chat's folder. */
  readonly workingFolder?: string | undefined;
  /** The chat's project: the add's own test uses only what that project may use. */
  readonly location?: ConnectorLocation | undefined;
  /** Asks the user for a hosted connector's key or sign-in app; absent where no one can answer. */
  readonly asks?: AddAsks | undefined;
  /** "all" (the default) as before; "project" puts it on for `projectId` only. */
  readonly scope?: AddScope | undefined;
  /** The authenticated chat's own project, never one the agent named. */
  readonly projectId?: ProjectId | undefined;
  /** Names a further connection to a hosted service already added, with its own sign-in. */
  readonly accountLabel?: ConnectorAccountLabel | undefined;
}) {
  const { runtime, discover, observed } = yield* services;
  const from = input.from.trim();
  const variant =
    input.args !== undefined
      ? "command"
      : /^https?:\/\//iu.test(from)
        ? "url"
        : isPath(from)
          ? "bundle"
          : "discover";
  const scope = input.scope ?? "all";
  const accountLabel = input.accountLabel?.trim() || undefined;
  return yield* observed("connectors.agent.add", { variant })(
    Effect.gen(function* () {
      const caller = input.location?.providerInstanceId;
      // A project-only add never falls back to every project.
      if (scope === "project" && input.projectId === undefined)
        return yield* invalid(
          "Open a chat in the project to add a connector just for that project. Nothing was added.",
        );
      const hereProject = input.projectId ?? input.location?.projectId;
      if (input.values !== undefined && variant !== "command" && variant !== "url")
        return yield* invalid("values are for a web address, or for a program run with args.");
      let request: ConnectorAddInput;
      if (variant === "url")
        request = {
          target: { type: "url", url: from },
          ...(input.values === undefined
            ? {}
            : yield* askedHeaders(from, input.values, input.asks)),
        };
      else if (variant === "command")
        request = {
          target: {
            type: "local-command",
            command: from,
            args: input.args ?? [],
            // A key left empty here is asked for by scient_connector_setup.
            environment: Object.entries(input.values ?? {}).map(([name, value]) => ({
              name,
              value: value ?? "",
              secret: value === null,
            })),
          },
        };
      else if (variant === "bundle") {
        if (accountLabel !== undefined)
          return yield* invalid("Local bundles do not support account labels.");
        if (!NodePath.isAbsolute(from) && input.workingFolder === undefined)
          return yield* invalid("Give the bundle's full path.");
        const path = NodePath.isAbsolute(from)
          ? from
          : NodePath.resolve(input.workingFolder!, from);
        request = { target: { type: "local-bundle", path, settings: {}, keys: {} } };
      } else {
        if (Option.isNone(discover)) return yield* invalid("Discover is unavailable here.");
        const { connectors } = yield* runtime.list();
        const elsewhere = new Set(
          connectors.flatMap((item) => (forThisAgent(item, caller) ? [] : [item.connectorId])),
        );
        const found = yield* discover.value.entry({ name: from }).pipe(Effect.result);
        if (found._tag === "Failure")
          return yield* found.failure.reason === "not-found"
            ? yield* missedName(discover.value, from, elsewhere)
            : found.failure;
        const entry = found.success;
        // A further account is a new connection, whatever is already added.
        const existing =
          entry.installedConnectorId === undefined || accountLabel !== undefined
            ? undefined
            : byId(connectors, entry.installedConnectorId);
        // Given to other agents only: this agent learns no more than that, and adds no second copy.
        if (existing !== undefined && !forThisAgent(existing, caller))
          return yield* invalid(
            `${entry.title ?? entry.name} is already added for other agents. The person can choose this agent on its page in Settings → Extensions.`,
          );
        // Added, but not for this chat's project: "already added" would promise tools it won't get.
        if (
          existing !== undefined &&
          hereProject !== undefined &&
          !isConnectorAvailableIn(existing, hereProject)
        )
          return yield* invalid(
            existing.withheldIn?.includes(hereProject)
              ? "This project has a different account selected. Check scient_connector_list for connections available here."
              : `${existing.displayName} (${existing.serverName}) is unavailable in this project. The user can grant access in Settings → Extensions.`,
          );
        if (existing !== undefined) {
          const status = agentStatusOf(existing);
          return {
            connector: existing.serverName,
            status,
            tools: [],
            missing: rowOf(existing).missing ?? [],
            message: `${existing.displayName} is already added. For another hosted account, add it with a distinct accountLabel. For this connection, ${nextStep(existing, status)}`,
          };
        }
        const choice = agentAddTarget(entry);
        if ("reason" in choice)
          return yield* invalid(
            `Scient can't add ${entry.title ?? entry.name} for you: ${choice.reason}. To build one instead, use the connector-authoring skill.`,
          );
        if (accountLabel !== undefined && !isHostedTarget(choice.target))
          return yield* invalid(
            `${entry.title ?? entry.name} runs locally. Only hosted connections support account labels.`,
          );
        const description = entry.description?.trim().slice(0, 1_000);
        const displayName = entry.title ?? entry.name.split("/").pop() ?? entry.name;
        request = {
          target: choice.target,
          displayName,
          ...(description ? { description } : {}),
          ...(choice.needs === undefined
            ? {}
            : yield* askedSetup(entry, choice.target, choice.needs, displayName, input.asks)),
        };
      }
      request = {
        ...request,
        ...(scope === "project" ? { projectId: input.projectId! } : {}),
        ...(accountLabel === undefined ? {} : { accountLabel }),
      };
      const added = yield* runtime.add({ ...request, changedBy: "agent" }).pipe(
        Effect.mapError((error) =>
          error.reason === "sign-in-failed" && request.credential?.type === "bound"
            ? rejectedKey(request.displayName ?? "The service", request.credential.secretRef)
            : error,
        ),
        // The runtime names the connector an address already belongs to; one given to other
        // agents only is not named to this one.
        Effect.catch((error) =>
          Effect.flatMap(runtime.list(), ({ connectors }) =>
            connectors.some(
              (item) => !forThisAgent(item, caller) && error.message.includes(item.displayName),
            )
              ? invalid(
                  "That service is already added for other agents. The person can choose this agent on its page in Settings → Extensions.",
                )
              : Effect.fail(error),
          ),
        ),
      );
      const summary = added.connector;
      if (agentStatusOf(summary) !== "ready")
        return changeReport("Added", summary, [], hereProject);
      const tested = yield* testedTools(summary, input.location);
      if (tested.problem === undefined)
        return changeReport("Added", summary, tested.tools, hereProject);
      return {
        connector: summary.serverName,
        status: "error" as const,
        tools: tested.tools,
        missing: [],
        message: `Added ${summary.displayName}${reachOf(summary, hereProject)}, but its check failed: ${oneLine(tested.problem)} scient_connector_check {"connector":"${summary.serverName}"} shows more.`,
      };
    }),
    (result) => ({ status: result.status, tools: result.tools.length }),
  );
});

/** Plain values, or null for a key the user enters privately. */
type AskedValues = Readonly<Record<string, string | null>>;

/** An address's headers as the add takes them, with its key asked in the private card. */
const askedHeaders = Effect.fn("ConnectorAgentControl.askedHeaders")(function* (
  url: string,
  headers: AskedValues,
  asks: AddAsks | undefined,
) {
  const entries = Object.entries(headers);
  const [asked, ...more] = entries.filter(([, value]) => value === null);
  const plain = entries.flatMap(([name, value]) =>
    value === null ? [] : [{ name, value, secret: false }],
  );
  const extra = plain.length === 0 ? {} : { headers: plain };
  if (asked === undefined) return extra;
  const name = URL.canParse(url) ? new URL(url).host : url;
  if (more.length > 0 || asks === undefined || !URL.canParse(url))
    return yield* invalid(
      `${name} was not added: Scient can ask for one key here. The user adds it with Add → Add from a file, folder or link in Settings → Extensions, where Advanced takes more headers.`,
    );
  const [header] = asked;
  const bearer = header.toLowerCase() === "authorization";
  const key = yield* asks.key({
    name,
    reason: `${name} needs it to connect.`,
    site: new URL(url).origin,
    ...(bearer ? {} : { header }),
  });
  if ("problem" in key) return yield* invalid(`${name} was not added: ${key.problem}`);
  return {
    ...extra,
    credential: {
      type: "bound" as const,
      secretRef: key.secretRef,
      ...(bearer
        ? { strategy: "bearer" as const }
        : { strategy: "header" as const, headerName: header }),
    },
  };
});

/** A key the user entered that the service turned down, and how the agent has it replaced. */
const rejectedKey = (name: string, secretRef: string) => {
  const accountId = /^account:(.+):token$/u.exec(secretRef)?.[1];
  const replace =
    accountId === undefined
      ? "Ask the user to replace it in Settings → Accounts & secrets"
      : `scient_accounts_list shows it; scient_account_add {"accountId":"${accountId}","name":"${name}","reason":"${name} turned down the last key."} asks the user for a new one in the private card`;
  return invalid(
    `${name} turned down the API key the user entered in the private card; it is kept in Accounts. ${replace}, then call scient_connector_add again. Never ask for the key in chat.`,
  );
};

/** A hosted entry's key or sign-in app, asked in the private card, as the add takes it. */
const askedSetup = Effect.fn("ConnectorAgentControl.askedSetup")(function* (
  entry: DiscoverEntry,
  target: ConnectorAddInput["target"],
  needs: Needs,
  name: string,
  asks: AddAsks | undefined,
) {
  const what = needs === "key" ? "an API key" : "the user's own sign-in app (its client ID)";
  if (asks === undefined || !("url" in target))
    return yield* invalid(
      `${name} needs ${what}, which Scient asks for in a private card, and no one can answer one here. The user adds it from its page in Settings → Extensions → Discover.`,
    );
  if (needs === "key") {
    const key = entry.apiKey!;
    const asked = yield* asks.key({
      name,
      reason: `${name} needs it to connect. Where to get it: ${key.helpUrl}`,
      site: new URL(target.url).origin,
      ...(key.strategy === "header" && key.headerName !== undefined
        ? { header: key.headerName }
        : {}),
    });
    if ("problem" in asked) return yield* invalid(`${name} was not added: ${asked.problem}`);
    return {
      credential: {
        type: "bound" as const,
        secretRef: asked.secretRef,
        strategy: key.strategy,
        ...(key.headerName === undefined ? {} : { headerName: key.headerName }),
      },
    };
  }
  const origin = yield* callbackOrigin;
  const asked = yield* asks.signInApp({
    name,
    redirectUri: origin === undefined ? undefined : `${origin}/oauth/connectors/callback`,
  });
  if ("problem" in asked) return yield* invalid(`${name} was not added: ${asked.problem}`);
  return { oauthClient: asked };
});

/** Scient's own address, for a sign-in that comes back to it on this computer. */
const callbackOrigin = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(config) || config.value.port === 0) return undefined;
  const host = config.value.host;
  const loopback =
    host === undefined || ["127.0.0.1", "localhost", "::1", "0.0.0.0", "::"].includes(host);
  return loopback ? `http://127.0.0.1:${config.value.port}` : undefined;
});

export type ControlAction = "on" | "off" | "restart" | "sign-in" | "remove";

/** Whether the caller's project receives it, the rule delivery uses; any project when unknown. */
const forThisProject = (
  summary: Pick<ConnectorSummary, "availability" | "withheldIn">,
  location: ConnectorLocation | undefined,
) => location === undefined || isConnectorAvailableIn(summary, location.projectId);

/**
 * Turns a connector on or off, restarts a local one, or opens a sign-in for the user to finish:
 * `open` shows a page to the user and says whether it could.
 */
export const controlConnector = Effect.fn("ConnectorAgentControl.control")(function* (
  input: { readonly connector: string; readonly action: ControlAction },
  open: (url: string) => Effect.Effect<boolean>,
  /** The caller: its agent choice, and its project for a restart's start check. */
  location?: ConnectorLocation | undefined,
) {
  const { runtime, observed } = yield* services;
  return yield* observed("connectors.agent.control", { variant: input.action })(
    Effect.gen(function* () {
      const named = yield* requireSummary(input.connector, location?.providerInstanceId);
      if (!named.forThisAgent) return yield* invalid(notForThisAgent(input.connector));
      const summary = named.summary;
      // SCIENT-FORK: plan review fix 11 (2026-12-07): changes stay within the chat's project.
      if (!forThisProject(summary, location))
        return yield* invalid(
          `${input.connector} isn't available in this chat's project, so it can't be changed from here. The user can change it in Settings → Extensions.`,
        );
      const name = summary.displayName;
      const server = summary.serverName;
      const now = Effect.map(
        runtime.list(),
        ({ connectors }) => byId(connectors, summary.connectorId) ?? summary,
      );
      const result = (current: ConnectorSummary, message: string, signInUrl?: string) => ({
        connector: current.serverName,
        status: agentStatusOf(current),
        message,
        ...(signInUrl === undefined ? {} : { signInUrl }),
      });
      switch (input.action) {
        case "on":
        case "off": {
          yield* runtime.update({
            connectorId: summary.connectorId,
            enabled: input.action === "on",
          });
          const current = yield* now;
          return result(
            current,
            input.action === "off"
              ? `${name} is off. Agents stop getting it from the user's next message.`
              : `${name} is on. ${nextStep(current, agentStatusOf(current))}`,
          );
        }
        case "remove": {
          yield* runtime.remove({ connectorId: summary.connectorId, removedBy: "agent" });
          return {
            connector: server,
            status: "off" as const,
            message: `${name} is removed. Agents stop getting it from the user's next message. The user can bring it back${summary.local === undefined ? ", with its sign-in or key," : ""} for 30 days from Recently removed in Settings → Extensions.`,
          };
        }
        case "restart": {
          if (summary.local === undefined)
            return yield* invalid(
              `${name} runs online, so there is nothing to restart. scient_connector_check {"connector":"${server}"} tests it.`,
            );
          yield* runtime.update({ connectorId: summary.connectorId, restart: true });
          // Start it once, so "restarted" reports whether its current files actually start.
          const before = yield* now;
          if (agentStatusOf(before) !== "ready")
            return result(before, `${name} restarted. ${nextStep(before, agentStatusOf(before))}`);
          const started = yield* testedTools(before, location);
          const current = yield* now;
          if (started.problem !== undefined)
            return {
              ...result(current, ""),
              status: "error" as const,
              message: `${name} restarted, but it did not start: ${oneLine(started.problem)} scient_connector_check {"connector":"${server}"} shows more; scient_connector_copy fixes it.`,
            };
          return result(
            current,
            `${name} restarted and started with ${started.tools.length} tool${started.tools.length === 1 ? "" : "s"}${started.tools.length === 0 ? "" : ` (${started.tools.slice(0, 8).join(", ")}${started.tools.length > 8 ? ", …" : ""})`}.`,
          );
        }
        case "sign-in": {
          const local = summary.local;
          if (local !== undefined) {
            if (local.signIn === undefined)
              return yield* invalid(
                `${name} doesn't sign in to a site. Its keys and settings: scient_connector_setup {"connector":"${server}"}.`,
              );
            return result(
              summary,
              local.signIn.accountId === undefined
                ? `${name} needs an Accounts sign-in for ${local.signIn.site}: scient_connector_setup {"connector":"${server}","signIn":"…"} links one.`
                : `${name} uses the user's “${local.signIn.account ?? local.signIn.accountId}” sign-in for ${local.signIn.site}. Call scient_account_sign_in {"accountId":"${local.signIn.accountId}"}; the user finishes in the tab it opens. Then scient_connector_control {"connector":"${server}","action":"restart"}.`,
            );
          }
          if (summary.auth.type === "credential")
            return yield* invalid(
              `${name} uses a key, not a sign-in. The user changes it on its page in Settings → Extensions.`,
            );
          if (summary.auth.type === "source-control")
            return yield* invalid(
              `${name} uses the user's GitHub account from Source Control. They sign in again in Settings → Source Control.`,
            );
          const origin = yield* callbackOrigin;
          if (origin === undefined)
            return yield* invalid(
              `Ask the user to press Sign in on ${name}'s page in Settings → Extensions.`,
            );
          const started = yield* runtime
            .startSignIn({ connectorId: summary.connectorId, callbackOrigin: origin })
            .pipe(Effect.result);
          if (started._tag === "Failure") {
            // A server that turned out not to need a sign-in is connected by the attempt.
            const current = yield* now;
            if (agentStatusOf(current) === "ready") return result(current, started.failure.message);
            return yield* started.failure;
          }
          const url = started.success.authorizationUrl;
          return (yield* open(url))
            ? result(
                summary,
                `Opened ${name}'s sign-in as the user's own tab in this chat's browser, in its default profile; your preview tools don't see the user's tabs, by design. Tell the user it is open: they finish it there, logging in to ${name} first if it asks, and Scient keeps the sign-in. Then scient_connector_check {"connector":"${server}"} lists its tools.`,
              )
            : result(
                summary,
                `Give the user this link to sign in to ${name}: ${url} Scient keeps the sign-in. Then scient_connector_check {"connector":"${server}"} lists its tools.`,
                url,
              );
        }
      }
    }),
    (controlled) => ({ status: controlled.status }),
  );
});

/**
 * The installed connector's own test, hosted or local: it starts (or is reached), lists its tools
 * and makes the agent's calls, so a connector added in this chat can be used in it.
 */
export const testConnector = Effect.fn("ConnectorAgentControl.test")(function* (
  name: string,
  location: ConnectorLocation | undefined,
  calls?: ReadonlyArray<{ readonly tool: string; readonly arguments?: unknown }>,
) {
  const { runtime, observed } = yield* services;
  return yield* observed("connectors.agent.check", { variant: "installed" })(
    Effect.gen(function* () {
      const named = yield* requireSummary(name, location?.providerInstanceId);
      // Before anything of its own is read: its setup and sign-in are not this agent's to learn.
      if (!named.forThisAgent)
        return { ok: false, tools: [], calls: [], missing: [], error: notForThisAgent(name) };
      const summary = named.summary;
      const tested = yield* runtime.test({
        connectorId: summary.connectorId,
        location,
        ...(calls === undefined ? {} : { calls }),
      });
      const missing = rowOf(summary).missing ?? [];
      const why =
        tested.outcome === "needs-auth"
          ? `It needs the user to sign in: scient_connector_control {"connector":"${summary.serverName}","action":"sign-in"}.`
          : tested.outcome === "needs-setup"
            ? `It needs setup: scient_connector_setup {"connector":"${summary.serverName}"}.`
            : undefined;
      return {
        ok: tested.outcome === "ok",
        tools: tested.tools.map((tool) => ({
          name: tool.name,
          ...(tool.description === undefined ? {} : { description: tool.description }),
        })),
        calls: tested.calls ?? [],
        missing,
        ...(tested.outcome === "ok"
          ? {}
          : {
              error:
                [tested.message, why].filter((part) => part !== undefined).join(" ") ||
                `Its test ended with ${tested.outcome}.`,
            }),
      };
    }),
    (checked) => ({ checked: checked.ok, tools: checked.tools.length }),
  );
});
