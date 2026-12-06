import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderSession,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { enabledNativeProviderSkillNamesForCwd } from "@t3tools/shared/agentTools";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { validateProviderCurrentInput } from "../../orchestration-v2/ScientCurrentInput.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { scientToolProjectionForProvider } from "../../provider/ScientToolProjection.ts";
import { prepareScientSkillTurnVariants } from "./ScientSkillInvocation.ts";
import * as ScientSkillSession from "./ScientSkillSession.ts";

/**
 * The automatic skill index each thread's current provider session last accepted, bound to
 * catalog digest and context generation. Resets on new session, compaction, or uncertain resume.
 */
interface SkillIndexDelivery {
  readonly providerSessionId: string;
  readonly digest: string;
  /** The message that carried it: a retry of that same message sends the same full text. */
  readonly messageId: string | undefined;
}
interface ThreadSkillIndexState {
  readonly generation: number;
  readonly delivery?: SkillIndexDelivery;
}
const threadSkillIndexState = new Map<ThreadId, ThreadSkillIndexState>();
const DELIVERED_SKILL_INDEX_LIMIT = 2_000;

const setThreadSkillIndexState = (threadId: ThreadId, state: ThreadSkillIndexState) => {
  threadSkillIndexState.delete(threadId);
  threadSkillIndexState.set(threadId, state);
  if (threadSkillIndexState.size > DELIVERED_SKILL_INDEX_LIMIT) {
    const oldest = threadSkillIndexState.keys().next().value;
    if (oldest !== undefined) threadSkillIndexState.delete(oldest);
  }
};

const currentSkillIndexGeneration = (threadId: ThreadId): number =>
  threadSkillIndexState.get(threadId)?.generation ?? 0;

/**
 * Advance a thread's context generation and drop its cached skill-index delivery receipt.
 * Any `recordCatalogDelivered` callback prepared before this call will see a stale generation
 * and refuse to write back an outdated receipt.
 */
export function invalidateDeliveredSkillIndex(threadId: ThreadId): void {
  const nextGeneration = currentSkillIndexGeneration(threadId) + 1;
  setThreadSkillIndexState(threadId, { generation: nextGeneration });
}

const rememberSkillIndex = (
  threadId: ThreadId,
  expectedGeneration: number,
  delivery: SkillIndexDelivery,
) => {
  if (currentSkillIndexGeneration(threadId) !== expectedGeneration) return;
  setThreadSkillIndexState(threadId, { generation: expectedGeneration, delivery });
};

/**
 * Resolve enabled provider-native skill names proven for one exact provider instance and workspace,
 * using the same shared eligibility rule as the composer (pending/absent snapshot -> global only).
 */
export function enabledNativeSkillNamesFor(
  providers: ReadonlyArray<ServerProvider>,
  providerInstanceId: ProviderInstanceId | undefined,
  projectRoot: string | undefined,
): ReadonlyArray<string> {
  if (providerInstanceId === undefined) return [];
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  return enabledNativeProviderSkillNamesForCwd(provider, projectRoot);
}

/**
 * Explicit names on the persisted user message are the sole skill-selection authority; serialized
 * provider text cannot select skills. Prepare each turn from that one snapshot.
 */
export const prepareScientV2SkillScope = Effect.fnUntraced(function* (input: {
  readonly threadId: ThreadId;
  readonly driver: ProviderDriverKind;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly mcpSessionInjection?: boolean;
  readonly projectRoot: string | undefined;
  readonly text: string;
  readonly selectedScientSkillNames: ReadonlyArray<string>;
  /** Effective disabled skill names (environment -> project -> thread). Defaults to the session's resolved tools. */
  readonly disabledSkills?: ReadonlyArray<string>;
  /** Enabled native skill names for this instance and workspace. Defaults to the cached ProviderRegistry view. */
  readonly nativeSkillNames?: ReadonlyArray<string>;
  /** The persisted message this turn delivers; a retry of it repeats the same text. */
  readonly messageId?: string;
}) {
  const planner = yield* ScientSkillSession.ScientSkillSessionPlanner;
  // A token is authority, not proof the configured provider can receive it.
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const mcpSession = yield* mcpSessions.read(input.threadId);
  const preparedGeneration = currentSkillIndexGeneration(input.threadId);
  const disabledSkills = input.disabledSkills ?? mcpSession?.tools?.disabledSkills ?? [];
  const nativeSkillNames =
    input.nativeSkillNames ??
    (yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry).pipe(
      Effect.flatMap((registry) =>
        Option.isSome(registry) && input.providerInstanceId !== undefined
          ? registry.value.getProviders.pipe(
              Effect.map((providers) =>
                enabledNativeSkillNamesFor(providers, input.providerInstanceId, input.projectRoot),
              ),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            )
          : Effect.succeed<ReadonlyArray<string>>([]),
      ),
    ));
  const plan = yield* planner.resolve({
    provider: input.driver,
    ...(input.providerInstanceId === undefined
      ? {}
      : { providerInstanceId: input.providerInstanceId }),
    mcpSessionAvailable:
      input.mcpSessionInjection === true && mcpSession?.capabilities.has("skills:read") === true,
    disabledSkills,
    nativeSkillNames,
    selectedSkillNames: input.selectedScientSkillNames,
    ...(input.projectRoot === undefined ? {} : { projectRoot: input.projectRoot }),
  });
  yield* Effect.forEach(
    plan.diagnostics,
    (diagnostic) =>
      Effect.logWarning("Scient skill delivery was withheld", {
        code: diagnostic.code,
        message: diagnostic.message,
        provider: input.driver,
        ...(input.providerInstanceId === undefined
          ? {}
          : { providerInstanceId: input.providerInstanceId }),
        ...(plan.projectRoot === undefined ? {} : { projectRoot: plan.projectRoot }),
      }),
    { discard: true },
  );
  const tools = scientToolProjectionForProvider(input.driver);
  // An empty catalog has no release delivery, but still replaces the exact
  // authority of a supported MCP transport on this turn.
  const deliverable =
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
  const variants = prepareScientSkillTurnVariants(
    input.text,
    deliverable ? plan.skills : [],
    deliverable ? plan.releases : new Map(),
    projection,
    input.selectedScientSkillNames,
    plan.catalogStatus,
  );
  const digest = deliverable ? variants.catalogIndexDigest : undefined;
  const providerSessionId = mcpSession?.providerSessionId;
  const previous = threadSkillIndexState.get(input.threadId)?.delivery;
  const alreadyIndexed =
    plan.catalogStatus === "complete" &&
    digest !== undefined &&
    previous !== undefined &&
    previous.providerSessionId === providerSessionId &&
    previous.digest === digest &&
    (input.messageId === undefined || previous.messageId !== input.messageId);
  const skillTurn = variants.render({
    includeCatalogMarker: deliverable,
    catalogIndex: alreadyIndexed ? "unchanged" : "full",
  });
  const sendsIndex =
    deliverable &&
    !alreadyIndexed &&
    providerSessionId !== undefined &&
    digest !== undefined &&
    skillTurn.catalogIndexIncluded;
  const text = skillTurn.input ?? input.text;
  const withoutCatalog = variants.render({ includeCatalogMarker: false });
  const withoutCatalogMarker = withoutCatalog.input ?? input.text;
  const normalizedDisabled = new Set(
    disabledSkills.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0),
  );
  const publishedSkillScope =
    normalizedDisabled.size === 0
      ? variants.skillScope
      : { ...variants.skillScope, disabledSkillNames: normalizedDisabled };
  return {
    baseText: input.text,
    runtimeInstruction: skillTurn.runtimeInstruction,
    runtimeInstructionWithoutCatalogMarker: withoutCatalog.runtimeInstruction,
    text,
    textWithoutCatalogMarker: text === withoutCatalogMarker ? undefined : withoutCatalogMarker,
    // Preparation is inert: shared context validation owns when this scope
    // becomes visible to the provider's already-issued bearer credential.
    publish: deliverable
      ? McpSessionRegistry.replaceActiveMcpSkillScope(input.threadId, publishedSkillScope)
      : Effect.void,
    /**
     * Run after the provider accepted a turn that carried this text with its catalog note
     * (not the size fallback, a compaction or a promptless resume). Bound to the context
     * generation observed at prepare time so a concurrent compaction or recovery cannot be
     * overwritten by a stale receipt.
     */
    recordCatalogDelivered: Effect.sync(() => {
      if (sendsIndex && providerSessionId !== undefined && digest !== undefined)
        rememberSkillIndex(input.threadId, preparedGeneration, {
          providerSessionId,
          digest,
          messageId: input.messageId,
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
    readonly providerInstanceId?: ProviderInstanceId;
    readonly mcpSessionInjection?: boolean;
    readonly providerSession: Pick<OrchestrationV2ProviderSession, "cwd">;
  };
  readonly message: Pick<
    OrchestrationV2ConversationMessage,
    "id" | "text" | "context" | "selectedScientSkillNames"
  >;
  readonly disabledSkills?: ReadonlyArray<string>;
  readonly nativeSkillNames?: ReadonlyArray<string>;
  readonly skillPlanner: ScientSkillSession.ScientSkillSessionPlannerShape;
}) =>
  prepareScientV2SkillScope({
    threadId: input.threadId,
    driver: input.session.driver,
    ...(input.session.providerInstanceId === undefined
      ? {}
      : { providerInstanceId: input.session.providerInstanceId }),
    mcpSessionInjection: input.session.mcpSessionInjection === true,
    projectRoot: input.session.providerSession.cwd ?? undefined,
    text: projectComposerContextForProvider({
      text: input.message.text,
      records: input.message.context?.records ?? [],
    }),
    selectedScientSkillNames: input.message.selectedScientSkillNames ?? [],
    ...(input.disabledSkills === undefined ? {} : { disabledSkills: input.disabledSkills }),
    ...(input.nativeSkillNames === undefined ? {} : { nativeSkillNames: input.nativeSkillNames }),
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
