import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderSession,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
  ThreadId,
  ThreadToolOverrides,
} from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { enabledNativeSkillNamesForCwd } from "@t3tools/shared/scientNativeSkills";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { resolveAgentTools } from "../../mcp/resolveAgentTools.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { validateProviderCurrentInput } from "../../orchestration-v2/ScientCurrentInput.ts";
import type * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { scientToolProjectionForProvider } from "../../provider/ScientToolProjection.ts";
import { SkillDiscovery } from "../../telemetry/SkillDiscovery.ts";
import { prepareScientSkillTurn } from "./ScientSkillInvocation.ts";
import * as ScientSkillSession from "./ScientSkillSession.ts";
import * as AgentPluginRouting from "../extensions/plugins/AgentPluginRouting.ts";

/**
 * The automatic skill index each thread's current provider session last accepted, by catalog
 * digest. A new provider session (restart, resume in a new process, provider switch) or a changed
 * catalog sends the index again; otherwise the turn points back to it. Server memory only, and
 * bounded: after a server restart or eviction a session simply gets the index once more.
 */
interface SkillIndexDelivery {
  readonly providerSessionId: string;
  readonly digest: string;
  /** The message that carried it: a retry of that same message sends the same full text. */
  readonly messageId: string | undefined;
}
// `generation` moves when the model may have lost an earlier index; older receipts are dropped.
const deliveredSkillIndex = new Map<
  ThreadId,
  { readonly generation: number; readonly delivery?: SkillIndexDelivery }
>();
const THREAD_STATE_LIMIT = 2_000;

const remember = <V>(map: Map<ThreadId, V>, threadId: ThreadId, value: V) => {
  map.delete(threadId);
  map.set(threadId, value);
  if (map.size > THREAD_STATE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
};

/** The next turn sends the full skill index; receipts prepared before this call are dropped. */
export const invalidateDeliveredSkillIndex = (threadId: ThreadId): void =>
  remember(deliveredSkillIndex, threadId, {
    generation: (deliveredSkillIndex.get(threadId)?.generation ?? 0) + 1,
  });

/**
 * Skills turned off now in Settings, the thread's project or the thread, read for every turn
 * start and steer alike; none without a settings service, undefined when it cannot be read.
 */
export const currentDisabledSkills = <SettingsError, ThreadError>(
  settings: Option.Option<{ readonly getSettings: Effect.Effect<ServerSettings, SettingsError> }>,
  thread: Effect.Effect<
    {
      readonly projectId: ProjectId | null;
      readonly toolOverrides?: ThreadToolOverrides | undefined;
    },
    ThreadError
  >,
): Effect.Effect<ReadonlyArray<string> | undefined> =>
  Option.match(settings, {
    onNone: () => Effect.succeed([]),
    onSome: ({ getSettings }) =>
      Effect.all([getSettings, thread]).pipe(
        Effect.map(
          ([settings, thread]) =>
            resolveAgentTools(settings, thread.projectId, thread.toolOverrides).disabledSkills,
        ),
        Effect.orElseSucceed(() => undefined),
      ),
  });

/**
 * Enabled native skill names of this provider instance in this workspace; none without a registry.
 * They include the skills of Scient's plugins this agent has itself (its own copy, or the whole
 * package loaded), so Scient does not send them a second time.
 */
export const nativeSkillNamesFor = (
  registry: Option.Option<ProviderRegistry.ProviderRegistryShape>,
  providerInstanceId: ProviderInstanceId,
  cwd: string | null | undefined,
): Effect.Effect<ReadonlyArray<string>> =>
  Option.match(registry, {
    onNone: () => Effect.succeed([]),
    onSome: (registry) =>
      Effect.flatMap(registry.getProviders, (providers) => {
        const provider = providers.find((item) => item.instanceId === providerInstanceId);
        return Effect.map(AgentPluginRouting.planFor(provider), (routing) => [
          ...enabledNativeSkillNamesForCwd(provider, cwd),
          ...routing.withheldSkillNames,
        ]);
      }),
  });

/**
 * Explicit names on the persisted user message are the sole skill-selection authority; serialized
 * provider text cannot select skills. Prepare each turn from that one snapshot.
 */
export const prepareScientV2SkillScope = Effect.fnUntraced(function* (input: {
  readonly threadId: ThreadId;
  readonly driver: ProviderDriverKind;
  readonly mcpSessionInjection?: boolean;
  readonly projectRoot: string | undefined;
  readonly text: string;
  readonly selectedScientSkillNames: ReadonlyArray<string>;
  /**
   * `currentDisabledSkills`. Unreadable keeps the skills last published as off to the active
   * credential; with none published, no skill is delivered.
   */
  readonly disabledSkills: ReadonlyArray<string> | undefined;
  /** See `nativeSkillNamesFor`. */
  readonly nativeSkillNames?: ReadonlyArray<string>;
  /** The persisted message this turn delivers; a retry of it repeats the same text. */
  readonly messageId?: string;
}) {
  const planner = yield* ScientSkillSession.ScientSkillSessionPlanner;
  // A token is authority, not proof the configured provider can receive it.
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const mcpSession = yield* mcpSessions.read(input.threadId);
  const generation = deliveredSkillIndex.get(input.threadId)?.generation ?? 0;
  const published =
    input.disabledSkills === undefined && mcpSession !== undefined
      ? yield* McpSessionRegistry.publishedActiveMcpDisabledSkills(mcpSession.providerSessionId)
      : undefined;
  const policy = input.disabledSkills ?? (published === undefined ? undefined : [...published]);
  const disabledSkills = policy ?? [];
  const plan = yield* planner.resolve({
    provider: input.driver,
    mcpSessionAvailable:
      input.mcpSessionInjection === true && mcpSession?.capabilities.has("skills:read") === true,
    ...(input.projectRoot === undefined ? {} : { projectRoot: input.projectRoot }),
    disabledSkills,
    nativeSkillNames: input.nativeSkillNames ?? [],
    selectedSkillNames: input.selectedScientSkillNames,
  });
  yield* Effect.forEach(
    plan.diagnostics,
    (diagnostic) =>
      Effect.logWarning("Scient skill delivery was withheld", {
        code: diagnostic.code,
        message: diagnostic.message,
        provider: input.driver,
        ...(plan.projectRoot === undefined ? {} : { projectRoot: plan.projectRoot }),
      }),
    { discard: true },
  );
  const tools = scientToolProjectionForProvider(input.driver);
  // An empty catalog has no release delivery, but still replaces the exact
  // authority of a supported MCP transport on this turn.
  const deliverable =
    policy !== undefined &&
    ScientSkillSession.scientSkillDeliveryForProvider(input.driver) === "mcp" &&
    plan.delivery !== "unsupported" &&
    input.mcpSessionInjection === true &&
    mcpSession?.capabilities.has("skills:read") === true;
  const projection = {
    skillListToolName: tools.name("scient_skills_list"),
    skillLoadToolName: tools.name("scient_skill_load"),
    providerNativeSkillTool: tools.providerNativeSkillTool,
    deferred: tools.deferred,
  };
  const prepare = (includeCatalogMarker: boolean, catalogIndex?: "full" | "unchanged") =>
    prepareScientSkillTurn(
      input.text,
      deliverable ? plan.skills : [],
      deliverable ? plan.releases : new Map(),
      { ...projection, includeCatalogMarker, ...(catalogIndex ? { catalogIndex } : {}) },
      input.selectedScientSkillNames,
      plan.catalogStatus,
    );
  const fullTurn = prepare(deliverable, "full");
  const digest = deliverable ? fullTurn.catalogIndexDigest : undefined;
  const providerSessionId = mcpSession?.providerSessionId;
  const previous = deliveredSkillIndex.get(input.threadId)?.delivery;
  const alreadyIndexed =
    plan.catalogStatus === "complete" &&
    digest !== undefined &&
    previous !== undefined &&
    previous.providerSessionId === providerSessionId &&
    previous.digest === digest &&
    (input.messageId === undefined || previous.messageId !== input.messageId);
  const skillTurn = alreadyIndexed ? prepare(deliverable, "unchanged") : fullTurn;
  const sendsIndex =
    deliverable &&
    !alreadyIndexed &&
    providerSessionId !== undefined &&
    digest !== undefined &&
    skillTurn.catalogIndexIncluded;
  const text = skillTurn.input ?? input.text;
  const withoutCatalog = prepare(false);
  const withoutCatalogMarker = withoutCatalog.input ?? input.text;
  const discovery =
    deliverable && skillTurn.catalogMode
      ? new SkillDiscovery(
          skillTurn.catalogMode,
          plan.catalogStatus !== "complete",
          skillTurn.skillScope.skills,
          input.selectedScientSkillNames,
        )
      : undefined;
  return {
    discovery,
    baseText: input.text,
    runtimeInstruction: skillTurn.runtimeInstruction,
    runtimeInstructionWithoutCatalogMarker: withoutCatalog.runtimeInstruction,
    text,
    textWithoutCatalogMarker: text === withoutCatalogMarker ? undefined : withoutCatalogMarker,
    // Preparation is inert: shared context validation owns when this scope
    // becomes visible to the provider's already-issued bearer credential.
    publish: deliverable
      ? McpSessionRegistry.replaceActiveMcpSkillScope(input.threadId, {
          ...skillTurn.skillScope,
          ...(discovery ? { discovery } : {}),
          disabledSkillNames: new Set(disabledSkills.map((name) => name.toLowerCase())),
        })
      : Effect.void,
    /**
     * Run after the provider accepted a turn that carried this text with its catalog note
     * (not the size fallback, a compaction or a promptless resume). A receipt prepared before
     * `invalidateDeliveredSkillIndex` is dropped.
     */
    recordCatalogDelivered: Effect.sync(() => {
      if (
        sendsIndex &&
        providerSessionId !== undefined &&
        digest !== undefined &&
        (deliveredSkillIndex.get(input.threadId)?.generation ?? 0) === generation
      )
        remember(deliveredSkillIndex, input.threadId, {
          generation,
          delivery: { providerSessionId, digest, messageId: input.messageId },
        });
    }),
  };
});

/** A steering message's skill scope, prepared from its persisted selection but not
 * published; the caller publishes after its recheck. Built synchronously and
 * returned unevaluated, so the steer yields exactly the preparation it always did. */
export const prepareScientV2SkillScopeForSteer = (input: {
  readonly threadId: ThreadId;
  readonly session: {
    readonly driver: ProviderDriverKind;
    readonly mcpSessionInjection?: boolean;
    readonly providerSession: Pick<OrchestrationV2ProviderSession, "cwd">;
  };
  readonly message: Pick<
    OrchestrationV2ConversationMessage,
    "id" | "text" | "context" | "selectedScientSkillNames"
  >;
  readonly disabledSkills: ReadonlyArray<string> | undefined;
  readonly nativeSkillNames: ReadonlyArray<string>;
  readonly skillPlanner: ScientSkillSession.ScientSkillSessionPlannerShape;
}) =>
  prepareScientV2SkillScope({
    threadId: input.threadId,
    driver: input.session.driver,
    mcpSessionInjection: input.session.mcpSessionInjection === true,
    projectRoot: input.session.providerSession.cwd ?? undefined,
    text: projectComposerContextForProvider({
      text: input.message.text,
      records: input.message.context?.records ?? [],
    }),
    selectedScientSkillNames: input.message.selectedScientSkillNames ?? [],
    disabledSkills: input.disabledSkills,
    nativeSkillNames: input.nativeSkillNames,
    messageId: input.message.id,
  }).pipe(Effect.provideService(ScientSkillSession.ScientSkillSessionPlanner, input.skillPlanner));

/** Validates a steer's prepared text as current input, falling back to the
 * catalog-marker-free text when the marked text does not fit; `useFallback` receives
 * that text. Filesystem reads remain inside the returned validation effect. */
export const validateScientV2SteerInput = (input: {
  readonly prepared: {
    readonly text: string;
    readonly textWithoutCatalogMarker: string | undefined;
  };
  readonly attachments: OrchestrationV2ConversationMessage["attachments"];
  readonly attachmentsDir: string;
  readonly useFallback: (text: string) => void;
}) => {
  const validateCurrent = (text: string) =>
    validateProviderCurrentInput({
      text,
      attachments: input.attachments,
      attachmentsDir: input.attachmentsDir,
    });
  return validateCurrent(input.prepared.text).pipe(
    Effect.catchTags({
      ProviderCurrentInputError: (cause) => {
        const fallback = input.prepared.textWithoutCatalogMarker;
        if (fallback === undefined) return Effect.fail(cause);
        input.useFallback(fallback);
        return validateCurrent(fallback);
      },
    }),
  );
};
