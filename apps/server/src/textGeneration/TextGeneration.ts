import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  OMP_DEFAULT_TEXT_GENERATION_MODEL,
  PI_DEFAULT_TEXT_GENERATION_MODEL,
  SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
} from "@t3tools/contracts/model";
import { TextGenerationError } from "@t3tools/contracts/git";
import { isProviderAvailable, isProviderTextGenerationCapable } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { resolveAutomaticModel, resolveInstanceAutomaticModel } from "@t3tools/shared/model";
import { publishProviderSnapshot } from "../provider/publishProviderSnapshot.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Option from "effect/Option";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as DateTime from "effect/DateTime";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { fallbackTextGenerationModelSelection } from "@t3tools/shared/serverSettings";
import * as ServerSettings from "../serverSettings.ts";

import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings as ServerSettingsData } from "@t3tools/contracts/settings";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import {
  encodeAgentModelSlug,
  splitAgentModelSlug,
} from "@t3tools/provider-core/server/agentModel";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Deferred from "effect/Deferred";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  PrContentGenerationInput,
  PrContentGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
} from "@t3tools/provider-core/server/textGeneration";

export class TextGeneration extends Context.Service<TextGeneration, ProviderTextGeneration>()(
  "t3/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateReviewGuide"
  | "generatePodcastText"
  | "generateTranscriptionPostProcessing";

// SCIENT-FORK: what the model picker reads; settings are absent when they can't be read.
interface PickerView {
  /**
   * The catalog the registry publishes once it takes in this snapshot: merged with what it
   * published before, as its refresh does, then published. A refresh still pending publication
   * resolves as it will once published.
   */
  readonly publish: (snapshot: ServerProvider) => ServerProvider;
  readonly settings: Pick<ServerSettingsData, "providerModelPreferences" | "favorites"> | undefined;
}

const resolveGeneration = Effect.fn("TextGeneration.resolveGeneration")(function* (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  selection: ModelSelection,
  // SCIENT-FORK: the picker's view, so automatic generation matches what Settings shows.
  picker: Effect.Effect<PickerView>,
): Effect.fn.Return<
  { textGeneration: ProviderInstance["textGeneration"]; modelSelection: ModelSelection },
  TextGenerationError
> {
  const instanceId = selection.instanceId;
  const instance = yield* registry.getInstance(instanceId);
  if (!instance) {
    return yield* new TextGenerationError({
      operation,
      detail: `No provider instance registered for id '${instanceId}'.`,
    });
  }
  const automatic =
    (instance.driverKind === "pi" && selection.model === PI_DEFAULT_TEXT_GENERATION_MODEL) ||
    (instance.driverKind === "omp" && selection.model === OMP_DEFAULT_TEXT_GENERATION_MODEL) ||
    (instance.driverKind === "scient" && selection.model === SCIENT_DEFAULT_TEXT_GENERATION_MODEL);
  if (!automatic) return { textGeneration: instance.textGeneration, modelSelection: selection };

  // Read the catalog already owned by discovery. Metadata generation must not
  // launch another probe or silently replace an explicit model selection.
  const snapshot = yield* instance.snapshot.getSnapshot;
  const models = snapshot.models.filter((model) => {
    // Extension-only models cannot run text generation.
    if (model.supportsTextGeneration === false) return false;
    const decoded = splitAgentModelSlug(model.slug);
    return decoded && encodeAgentModelSlug(decoded.provider, decoded.modelId) === model.slug;
  });
  // SCIENT-FORK:START — dispatch the model Settings shows when it is one of these; otherwise
  // (Pi's synthetic default row, or nothing shown) choose from the catalog as before.
  const view = yield* picker;
  const shown = resolveInstanceAutomaticModel({
    driver: instance.driverKind,
    models: view.publish(snapshot).models,
    preferences: view.settings?.providerModelPreferences?.[instanceId],
    favoriteSlugs: (view.settings?.favorites ?? []).flatMap((favorite) =>
      favorite.provider === instanceId ? [favorite.model] : [],
    ),
    accepts: (model) => model.supportsTextGeneration !== false,
  });
  const automaticModel =
    shown !== undefined && models.some((model) => model.slug === shown)
      ? shown
      : resolveAutomaticModel(instance.driverKind, models, {});
  // SCIENT-FORK:END
  const model =
    models.length > 0 &&
    instance.enabled &&
    snapshot.instanceId === instanceId &&
    snapshot.driver === instance.driverKind &&
    snapshot.enabled &&
    snapshot.installed &&
    snapshot.status === "ready" &&
    !snapshot.probePending &&
    snapshot.availability !== "unavailable" &&
    snapshot.supportsTextGeneration !== false
      ? automaticModel // SCIENT-FORK
      : undefined;
  if (!model) {
    return yield* new TextGenerationError({
      operation,
      detail: `No supported automatic text-generation model is available for '${instanceId}'. Check this provider in Settings or select a supported text-generation model.`,
    });
  }
  return {
    textGeneration: instance.textGeneration,
    modelSelection: { ...selection, model },
  };
});

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const textGenerators = yield* TextGenerators.TextGenerators;
  // SCIENT-FORK:START — the registry's catalogs when the server has one, and the manifest's
  // curated lists or the bundled ones.
  const manifest = yield* Effect.serviceOption(ModelManifest.ModelManifest);
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const pickerView: Effect.Effect<PickerView> = Effect.gen(function* () {
    const currentManifest = Option.isSome(manifest)
      ? yield* manifest.value.current
      : ModelManifest.BUNDLED_MODEL_MANIFEST;
    const providers = Option.isSome(providerRegistry)
      ? yield* providerRegistry.value.getProviders
      : [];
    const settings = Option.getOrUndefined(yield* Effect.option(serverSettings.getSettings));
    const publish = (provider: ServerProvider) =>
      publishProviderSnapshot(provider, currentManifest);
    return {
      publish: (snapshot) =>
        publish(
          ProviderRegistry.mergeProviderSnapshot(
            providers.find((provider) => provider.instanceId === snapshot.instanceId),
            snapshot,
            publish,
          ),
        ),
      settings,
    };
  });
  // SCIENT-FORK:END
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    selection: ModelSelection,
    projectId: ProjectId | null | undefined,
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
    // SCIENT-FORK: podcast scripts stay with the writer the person chose, which gets their excerpts.
    fallback = true,
  ) {
    const textGenerator = yield* textGenerators.runner(selection.instanceId);
    const rejectedId = selection.instanceId;
    if (textGenerator !== undefined && operation !== "generateReviewGuide") {
      return yield* invoke(
        TextGenerationOperations.fromRunner("TextGenerator", textGenerator),
        selection,
      );
    }
    const instances = yield* registry.listInstances;
    const snapshots = yield* Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot);
    const investigates = (instanceId: string) =>
      instances.some(
        (instance) => instance.instanceId === instanceId && instance.investigatesCheckout === true,
      );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
    const selectedDisabled = selected?.enabled === false;
    // A review guide reaches a text generator or non-investigating agent only through a fallback.
    const cannotInvestigate =
      operation === "generateReviewGuide" &&
      (textGenerator !== undefined ||
        (selected !== undefined && !investigates(selected.instanceId)));
    // Only a failed probe counts: a pending one is also not installed yet.
    const unusable =
      cannotInvestigate ||
      selectedDisabled ||
      (selected?.enabled === true &&
        (!isProviderTextGenerationCapable(selected) ||
          selected.models.find((model) => model.slug === selection.model)
            ?.supportsTextGeneration === false ||
          (selected.status === "error" &&
            (!selected.installed || selected.auth.status === "unauthenticated"))));
    if (unusable || exhaustedUsageWindow(selected, now, selection.model)) {
      if (!fallback) {
        return yield* new TextGenerationError({
          operation,
          detail:
            "The selected writing model can't be used right now. It may be signed out, disabled or out of usage. Choose another writing model.",
        });
      }
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Could not read fallback model settings.",
              cause,
            }),
        ),
      );
      const rejected = selection;
      const fallbackWhere = (sameInstance: boolean) =>
        fallbackTextGenerationModelSelection(
          settings.providerInstances,
          (instanceId, _driver, model) => {
            const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
            return (
              (sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) &&
              provider?.enabled === true &&
              resolveProjectProviderInstanceEnabled(settings, projectId ?? null, instanceId) &&
              provider.installed &&
              provider.auth.status !== "unauthenticated" &&
              provider.status !== "error" &&
              isProviderAvailable(provider) &&
              isProviderTextGenerationCapable(provider) &&
              provider.models.find((candidate) => candidate.slug === model)
                ?.supportsTextGeneration !== false &&
              (operation !== "generateReviewGuide" || investigates(instanceId)) &&
              !exhaustedUsageWindow(provider, now, model)
            );
          },
          { defaultModelSelection: settings.defaultModelSelection },
        );
      // Another instance first; the rejected instance's other models only when none qualifies.
      selection = fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
    }
    if (cannotInvestigate && selection.instanceId === rejectedId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "Review guides need a coding agent that can read the checkout. None is ready. Pick Codex, Claude or Grok Build as the review guide model in Settings → Source control & issues.",
      });
    }
    if (selectedDisabled && selection.instanceId === selected.instanceId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "No text generation provider is available. Enable a provider that can generate text in Settings → Providers.",
      });
    }
    return yield* installationGate.execute(
      selection.instanceId,
      // SCIENT-FORK: resolve Pi/OMP/Scient automatic text-generation models after the fallback.
      resolveGeneration(registry, operation, selection, pickerView).pipe(
        Effect.flatMap(({ textGeneration, modelSelection }) =>
          invoke(textGeneration, modelSelection),
        ),
      ),
    );
  });
  return TextGeneration.of({
    generatePodcastText: Effect.fn("TextGeneration.generatePodcastText")(function (input) {
      return generate(
        "generatePodcastText",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) =>
          service.generatePodcastText?.({ ...input, modelSelection }) ??
          Effect.fail(
            new TextGenerationError({
              operation: "generatePodcastText",
              detail: "The selected model does not support standalone podcast conversations.",
            }),
          ),
        false,
      );
    }),
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return generate(
        "generateCommitMessage",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateCommitMessage({ ...input, modelSelection }),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return generate(
        "generatePrContent",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generatePrContent({ ...input, modelSelection }),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function* (input) {
      // The provider starts its own limit only once the installation gate lets the call in, so the
      // wait for a provider update needs one too.
      const admitted = yield* Deferred.make<void>();
      const admissionTimeout = Deferred.await(admitted).pipe(
        TextGenerationOperations.timeoutResponse({
          operation: "generateBranchName",
          responseTimeout: input.responseTimeout,
        }),
        Effect.andThen(Effect.never),
      );
      return yield* generate(
        "generateBranchName",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) =>
          Deferred.succeed(admitted, undefined).pipe(
            Effect.andThen(service.generateBranchName({ ...input, modelSelection })),
          ),
      ).pipe(Effect.raceFirst(admissionTimeout));
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return generate(
        "generateReviewGuide",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateReviewGuide({ ...input, modelSelection }),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return generate(
        "generateTranscriptionPostProcessing",
        input.modelSelection,
        null,
        (service, modelSelection) =>
          service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
        // SCIENT-FORK: a background WhatsApp review cannot change providers.
        input.allowFallback ?? true,
      );
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return generate(
        "generateThreadTitle",
        input.modelSelection,
        input.projectId,
        (textGeneration, modelSelection) =>
          Effect.gen(function* () {
            const linkedContext =
              input.linkedContext ??
              (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
                Effect.provideService(
                  SourceControlProviderRegistry.SourceControlProviderRegistry,
                  sourceControl,
                ),
              ));
            return yield* textGeneration.generateThreadTitle({
              ...input,
              linkedContext,
              modelSelection,
            });
          }),
      );
    }),
  });
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
