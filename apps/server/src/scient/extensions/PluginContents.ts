import {
  ExtensionsError,
  type ExtensionPluginContents,
  type ExtensionPluginContentsInput,
  type ExtensionSkillDocumentInput,
} from "@t3tools/contracts/scient/extensions";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ProviderRegistryShape } from "../../provider/ProviderRegistry.ts";
import type { ProviderPluginActions } from "../../provider/ScientProviderInstanceSeams.ts";
import type { ScientPluginRegistryShape } from "./ExtensionsServices.ts";
import { readLocalPluginContents, readLocalPluginSkill } from "./LocalPluginContents.ts";
import { tryLocalPluginRead } from "./LocalPluginFiles.ts";

const isExtensionsError = Schema.is(ExtensionsError);
const decodePath = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String }));
const unavailable = (message: string) =>
  new ExtensionsError({ reason: "state-unavailable", message });

export function makePluginContents(
  providers: ProviderRegistryShape,
  plugins: ScientPluginRegistryShape,
) {
  const target = Effect.fn("PluginContents.target")(function* (
    input: ExtensionPluginContentsInput,
  ) {
    if (Boolean(input.pluginId) === Boolean(input.entryId))
      return yield* unavailable("Choose one plugin.");
    if (!input.instanceId) return undefined;
    const provider = (yield* providers.getProviders).find(
      (item) => item.instanceId === input.instanceId,
    );
    if (!provider?.enabled || !provider.installed)
      return yield* unavailable("This agent is not available.");
    const actions = yield* providers.getProviderPluginActionsForInstance(input.instanceId);
    if (!actions || (yield* actions.isRetired))
      return yield* unavailable("This agent is no longer available.");
    return { provider, actions };
  });
  /**
   * The folder Codex keeps for this installed plugin in this workspace: it lists folders apart.
   * Unless `fresh`, the answer may be its last listing, from before an upgrade made outside Scient.
   */
  const reportedRoot = (
    input: ExtensionPluginContentsInput,
    actions: ProviderPluginActions,
    fresh: boolean,
  ) =>
    (actions.listPluginRoots?.({ cwd: input.cwd, fresh }) ?? Effect.succeed([])).pipe(
      Effect.map((roots) => roots.find((item) => item.id === input.pluginId)?.root),
    );
  const localRoot = Effect.fn("PluginContents.localRoot")(function* (
    input: ExtensionPluginContentsInput,
    actions: ProviderPluginActions,
  ) {
    const listing = yield* actions.listPlugins({ cwd: input.cwd });
    const plugin = listing.plugins.find((item) => item.id === input.pluginId);
    const parsed = decodePath(plugin);
    if (parsed._tag === "Some") return parsed.value.path;
    // The listing above has just renewed the folders.
    const root = yield* reportedRoot(input, actions, false);
    if (root === undefined) return yield* unavailable("This plugin has no local contents.");
    return root;
  });
  /**
   * Codex's store answers for the machine and says nothing of a folder's format. Its installed
   * copy's folder does, found as Add to Scient finds it, and stands in for a plugin the store
   * does not list, such as one installed for a workspace only. Codex's skill documents come from
   * that store, so the folder's are not offered.
   */
  const withInstalledFolder = (
    listed: Effect.Effect<ExtensionPluginContents, { readonly message: string }>,
    input: ExtensionPluginContentsInput,
    actions: ProviderPluginActions,
  ) =>
    Effect.all(
      [
        Effect.result(listed),
        reportedRoot(input, actions, true).pipe(
          Effect.flatMap((root) =>
            root === undefined
              ? Effect.undefined
              : tryLocalPluginRead(() => readLocalPluginContents(root)),
          ),
          Effect.orElseSucceed(() => undefined),
        ),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.flatMap(([store, folder]) =>
        store._tag === "Failure"
          ? folder === undefined
            ? Effect.fail(store.failure)
            : Effect.succeed({
                ...folder,
                skills: folder.skills.map((skill) => ({ ...skill, documentAvailable: false })),
              })
          : Effect.succeed(
              folder?.agentPlugin === undefined
                ? store.success
                : { ...store.success, agentPlugin: folder.agentPlugin },
            ),
      ),
    );
  const read = Effect.fn("PluginContents.read")(
    function* (input: ExtensionPluginContentsInput) {
      const resolved = yield* target(input);
      if (!resolved) {
        if (!input.pluginId || !plugins.contents)
          return yield* unavailable("This plugin has no contents to show.");
        return yield* plugins.contents(input.pluginId);
      }
      const { actions, provider } = resolved;
      const listed =
        input.entryId || provider.driver === "codex"
          ? actions.store?.contents?.(input.entryId ?? input.pluginId!)
          : localRoot(input, actions).pipe(
              Effect.flatMap((root) => tryLocalPluginRead(() => readLocalPluginContents(root))),
            );
      if (!listed) return yield* unavailable("This agent does not expose plugin contents.");
      const operation =
        input.pluginId && provider.driver === "codex"
          ? withInstalledFolder(listed, input, actions)
          : listed;
      return yield* Effect.raceFirst(
        operation,
        actions.whenRetired.pipe(
          Effect.andThen(Effect.fail(unavailable("The agent changed. Open the plugin again."))),
        ),
      );
    },
    Effect.mapError(() => unavailable("Could not read this plugin's contents.")),
  );
  const document = Effect.fn("PluginContents.document")(
    function* (input: ExtensionSkillDocumentInput) {
      const resolved = yield* target(input);
      if (!resolved) {
        if (!input.pluginId || !plugins.skillDocument)
          return yield* unavailable("This skill has no document to show.");
        return yield* plugins.skillDocument(input.pluginId, input.skillId);
      }
      const { actions, provider } = resolved;
      const operation =
        input.entryId || provider.driver === "codex"
          ? actions.store?.skillDocument?.(input.entryId ?? input.pluginId!, input.skillId)
          : localRoot(input, actions).pipe(
              Effect.flatMap((root) =>
                tryLocalPluginRead(() => readLocalPluginSkill(root, input.skillId)),
              ),
            );
      if (!operation) return yield* unavailable("This agent does not expose skill documents.");
      return yield* Effect.raceFirst(
        operation,
        actions.whenRetired.pipe(
          Effect.andThen(Effect.fail(unavailable("The agent changed. Open the skill again."))),
        ),
      );
    },
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () =>
        Effect.fail(
          unavailable("The skill document did not respond. Close the card and try again."),
        ),
    }),
    Effect.mapError((cause) =>
      isExtensionsError(cause)
        ? cause
        : unavailable(
            "Could not read this skill. Its file must stay inside the plugin and be at most 256 KB.",
          ),
    ),
  );
  /**
   * The folder of a plugin an agent has installed, when it is an Agent Plugins package: what
   * **Add to Scient** copies into Scient's layer.
   */
  const agentPluginRoot = Effect.fn("PluginContents.agentPluginRoot")(
    function* (input: {
      readonly instanceId: ProviderInstanceId;
      readonly pluginId: string;
      readonly cwd?: string | undefined;
    }) {
      const resolved = yield* target(input);
      if (!resolved) return yield* unavailable("Choose an agent's plugin.");
      const root = yield* localRoot(input, resolved.actions);
      const contents = yield* tryLocalPluginRead(() => readLocalPluginContents(root));
      if (contents.agentPlugin === undefined)
        return yield* new ExtensionsError({
          reason: "unsupported",
          message:
            "This plugin is not an Agent Plugins package, so other agents cannot load it from Scient.",
        });
      return root;
    },
    Effect.mapError((cause) =>
      isExtensionsError(cause) ? cause : unavailable("Could not read this plugin's folder."),
    ),
  );
  return { read, document, agentPluginRoot };
}
