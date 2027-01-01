import { getDroidModelSection } from "@t3tools/client-runtime/droid-model-presentation";
import { T, useGT, useLocale, useMessages, plural, part } from "gt-react";
import { useLegendListRef } from "~/hooks/useLegendListRef";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ResolvedKeybindingsConfig,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts/keybindings";
import { resolveSelectableModel } from "@t3tools/shared/model";
import { useAtomValue } from "@effect/atom-react";
import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
} from "@t3tools/client-runtime/providerUpdateRequiredModels";
import { groupModelsBySubProvider } from "@t3tools/client-runtime/providerSubProviders";
import { useNavigate } from "@tanstack/react-router";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  memo,
  useContext,
  useState,
  useEffect,
  useEffectEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";

import { ModelPickerOverlayContext } from "../../scient/providerConnection/ModelPickerOverlayContext";
import { ModelPickerNewChatFooter } from "./ModelPickerNewChatFooter";
import { ModelListDisclosureContent } from "./ModelListDisclosureContent";
import { ChevronRightIcon } from "lucide-react";
import { ModelListRow } from "./ModelListRow";
import { ModelPickerSidebar } from "./ModelPickerSidebar";
import {
  adjacentModelPickerProvider,
  prioritizeActiveProviderInstance,
} from "./modelPickerProviderOrder";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { getProviderStatusMessage, hasProviderSetup } from "./ProviderStatusBanner";
import {
  modelPickerLegacySectionKey,
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
  parseModelPickerLegacySectionKey,
  parseModelPickerModelKey,
} from "./modelPickerKeys";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
} from "../ui/combobox";
import { ModelEsque } from "./providerIconUtils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import {
  useEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import {
  hasModelSourceSections,
  modelSourceSectionKey,
  modelSourceSectionLabel,
  parseModelSourceSectionKey,
} from "~/scient/modelPicker/modelSourceSections";
import {
  useModelSourceSectionState,
  deriveScientModelPickerGroups,
} from "~/scient/modelPicker/useScientModelPickerGroups";
import { cn } from "~/lib/utils";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import { TooltipProvider } from "../ui/tooltip";
import { InlineButton } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { providerModelKey, sortProviderModelItems } from "@t3tools/client-runtime/model-ordering";
import { isActiveProviderConnectionOperation } from "~/scient/providerConnection/providerConnectionPresentation";
import { hasRuntimeModelCatalog } from "../../providerModels";
// SCIENT-FORK:START — Only the provider on this desktop can offer its app update.
import { ProviderAppUpdateButton } from "../../scient/desktopUpdate/ProviderAppUpdateButton";
// SCIENT-FORK:END
// SCIENT-FORK:START
import { readingArrowKey } from "~/scient/bidi/readingArrowKey";
// SCIENT-FORK:END

export type ModelPickerItem = {
  isDefault?: boolean | undefined;
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  badge?: "new";
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  instanceAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  continuationGroupKey?: string | undefined;
  isLegacy?: boolean | undefined;
  /** Provider-reported compact cost label (e.g. `"0.5×"`); absent when unknown. */
  providerCostLabel?: string | undefined;
  notice?: string;
  isUnavailable?: boolean | undefined;
};

export function resolveModelPickerSelectedModel(input: {
  driverKind: ProviderDriverKind | undefined;
  model: string;
  options: ReadonlyArray<ModelEsque>;
}) {
  if (input.driverKind === "antigravity" && input.model === ANTIGRAVITY_DEFAULT_MODEL) {
    const availableModels = input.options.filter(
      (option) => option.slug !== ANTIGRAVITY_DEFAULT_MODEL && !option.isUnavailable,
    );
    return (
      availableModels.find((option) => option.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL)) ??
      availableModels.find((option) => option.isDefault)
    );
  }
  return input.options.find((option) => option.slug === input.model);
}

function shouldIncludeModelPickerOption(input: {
  readonly entry: ProviderInstanceEntry;
  readonly option: ModelEsque;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
}): boolean {
  if (input.entry.driverKind === "antigravity" && input.option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
    return false;
  }
  if (isProviderInstancePickerReady(input.entry)) return true;
  return (
    input.entry.enabled &&
    hasRuntimeModelCatalog(input.entry.driverKind) &&
    input.entry.instanceId === input.activeInstanceId &&
    input.option.slug === input.activeModel &&
    input.option.isUnavailable === true
  );
}

function shouldOfferModelPickerSetup(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
  setupAvailable = hasProviderSetup(entry.snapshot),
): boolean {
  return (
    entry.enabled &&
    entry.status !== "disabled" &&
    setupAvailable &&
    (entry.snapshot.probePending === true ||
      !isProviderInstancePickerReady(entry) ||
      !entry.installed ||
      entry.snapshot.auth.status === "unauthenticated" ||
      isActiveProviderConnectionOperation(entry.snapshot.connection?.operation) ||
      isActiveProviderConnectionOperation(entry.snapshot.connection?.accountOperation) ||
      (!entry.models.some((model) => !model.unavailableReason) &&
        !options.some((option) => !option.isUnavailable)))
  );
}

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
const MODEL_LIST_ESTIMATED_ITEM_SIZE = 32;
// Rendered heights in `--spacing` units. Chrome is the search box and list padding, plus a 1px border.
const ROW_UNITS = 8;
const SUB_PROVIDER_ROW_UNITS = 11;
const ROW_SEPARATOR_UNITS = 0.5;
const LIST_CHROME_UNITS = 15.5;

function ModelListSeparator() {
  return <div className="h-0.5" />;
}

function modelJumpLabelsByKey(
  modelKeys: ReadonlyArray<string>,
  keybindings: ResolvedKeybindingsConfig,
  terminalOpen: boolean,
): ReadonlyMap<string, string> {
  const shortcutLabelOptions = {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen, modelPickerOpen: true },
  };
  const mapping = new Map<string, string>();
  for (const [index, modelKey] of modelKeys.entries()) {
    const command = modelPickerJumpCommandForIndex(index);
    const label = command && shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(modelKey, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
}

function ModelPickerProviderNotices({
  setupEntries,
  // SCIENT-FORK:START — Only the provider on this desktop can offer its app update.
  environmentId,
  // SCIENT-FORK:END
  updateRequiredNotices,
  onRequestClose,
  onOpenProviderSetup,
}: {
  setupEntries: ReadonlyArray<ProviderInstanceEntry>;
  // SCIENT-FORK:START — Only the provider on this desktop can offer its app update.
  environmentId: EnvironmentId | null;
  // SCIENT-FORK:END
  updateRequiredNotices: ReadonlyArray<{
    instanceId: ProviderInstanceId;
    notice: string;
    canUpdateInSettings: boolean;
  }>;
  onRequestClose: (() => void) | undefined;
  onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  return (
    <>
      {setupEntries.length > 0 ? (
        <div className="max-h-44 shrink-0 overflow-y-auto border-t border-border/70 p-2">
          {setupEntries.map((entry) => (
            <div key={entry.instanceId} className="px-1 py-1.5 text-xs leading-snug">
              <p className="line-clamp-3 text-muted-foreground">
                {getProviderStatusMessage(entry.snapshot, messages)}
              </p>
              {/* SCIENT-FORK:START — Only the provider on this desktop can offer its app update. */}
              <ProviderAppUpdateButton
                environmentId={environmentId}
                requiresAppUpdate={entry.snapshot.requiresAppUpdate}
              />
              {/* SCIENT-FORK:END */}
              <InlineButton
                className="mt-1"
                onClick={() => {
                  onRequestClose?.();
                  onOpenProviderSetup?.(entry.instanceId);
                }}
              >
                {setupEntries.length > 1
                  ? gt`Set up ${{ provider: entry.displayName }}`
                  : gt`Open provider setup`}
              </InlineButton>
            </div>
          ))}
        </div>
      ) : null}
      {updateRequiredNotices.map(({ instanceId, notice, canUpdateInSettings }) => (
        <p
          key={instanceId}
          className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground"
        >
          {notice}
          {canUpdateInSettings ? (
            <>
              {" "}
              <InlineButton
                onClick={() => {
                  onRequestClose?.();
                  void navigate({ to: "/settings/providers" });
                }}
              >
                <T>Provider settings</T>
              </InlineButton>
            </>
          ) : null}
        </p>
      ))}
    </>
  );
}

function ModelPickerList({
  listRef,
  itemKeys,
  extraData,
  renderItem,
}: {
  listRef: RefObject<LegendListRef | null>;
  itemKeys: ReadonlyArray<string>;
  extraData: unknown;
  renderItem: (props: { item: string; index: number }) => ReactNode;
}) {
  const gt = useGT();
  const [showTopScrollFade, setShowTopScrollFade] = useState(false);
  const [showBottomScrollFade, setShowBottomScrollFade] = useState(false);
  const updateScrollFades = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    setShowTopScrollFade(!metrics.isAtStart);
    setShowBottomScrollFade(!metrics.isAtEnd);
  };
  const scrollRef = useLegendListRef(listRef, updateScrollFades);

  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden pe-px",
        itemKeys.length > 0 ? "flex-1" : "h-0",
      )}
      // SCIENT-FORK: the model list region the provider setup replaces.
      data-model-picker-models="true"
    >
      <ComboboxListVirtualized aria-label={gt`Models`}>
        <LegendList<string>
          ref={scrollRef}
          data={itemKeys}
          extraData={extraData}
          keyExtractor={(modelKey) => modelKey}
          renderItem={renderItem}
          estimatedItemSize={MODEL_LIST_ESTIMATED_ITEM_SIZE}
          drawDistance={480}
          recycleItems
          contentContainerClassName="ps-2 pe-px"
          ItemSeparatorComponent={ModelListSeparator}
          onLayout={updateScrollFades}
          onScroll={updateScrollFades}
          onReady={updateScrollFades}
          className={cn(
            "scrollbar-gutter-stable h-full overflow-x-hidden overscroll-y-contain py-1.5 [&::-webkit-scrollbar-track]:my-2",
            getVirtualizedScrollFadeClassName({
              top: showTopScrollFade,
              bottom: showBottomScrollFade,
            }),
          )}
        />
      </ComboboxListVirtualized>
    </div>
  );
}

// Capture gives picker shortcuts priority over the composer.
function WindowKeyDownListener({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => void }) {
  const view = useOwnerWindow();
  const handleKeyDown = useEffectEvent(onKeyDown);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for the picker's lifetime
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    view.addEventListener("keydown", listener, true);
    return () => {
      view.removeEventListener("keydown", listener, true);
    };
  }, [view]);
  return null;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  preparing?: boolean;
  environmentId: EnvironmentId | null;
  /** Keeps the open provider tab's catalog fresh for this directory. */
  workspaceCwd?: string | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  onRequestClose?: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  /** Keep a not-ready provider selectable when Scient can render its setup flow inline. */
  isProviderSetupAvailable?: (entry: ProviderInstanceEntry) => boolean;
  renderProviderSetup?: (entry: ProviderInstanceEntry) => ReactNode;
  /** Optional context row beneath the selected provider's model list. */
  renderProviderFooter?: (entry: ProviderInstanceEntry) => ReactNode;
  onContinueInNewChat?: () => void;
  continueInNewChatDisabled?: boolean;
  /** The owning popup moves focus here when it opens (its `initialFocus`). */
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Sits beside an effort column: fills the shared row, and stacks above it on narrow screens. */
  docked?: boolean;
  /** Right at the end of the search text moves into the popup's effort column. */
  onFocusEffort?: () => void;
  /** Closes the list column, inside the popup's fixed height. */
  listFooter?: ReactNode;
  onAddProvider?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const {
    searchInputRef,
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries,
    getModelDisabledReason,
    onInstanceModelChange,
    onToggleModel,
  } = props;
  const [searchQuery, setSearchQuery] = useState("");
  const modelListRef = useRef<LegendListRef | null>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this picker's mount to global keydown handlers
  useLayoutEffect(
    () => (props.preparing ? undefined : registerModelPickerContent(view.document)),
    [view, props.preparing],
  );
  const highlightedModelKeyRef = useRef<string | null>(null);
  const { favorites } = useEnvironmentModelPreferences(props.environmentId);
  const activeEntry = props.instanceEntries.find(
    (entry) => entry.instanceId === props.activeInstanceId,
  );
  const activeModel = resolveModelPickerSelectedModel({
    driverKind: activeEntry?.driverKind,
    model: props.model,
    options: modelOptionsByInstance.get(props.activeInstanceId) ?? [],
  });
  const activeModelSlug =
    activeModel?.slug ?? (props.model === ANTIGRAVITY_DEFAULT_MODEL ? "" : props.model);
  const activeModelKey = activeModelSlug
    ? modelPickerModelKey(props.activeInstanceId, activeModelSlug)
    : null;
  const selectedModelKeys = (() =>
    props.selectedModels?.map((selection) => {
      const entry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
      const model = resolveModelPickerSelectedModel({
        driverKind: entry?.driverKind,
        model: selection.model,
        options: modelOptionsByInstance.get(selection.instanceId) ?? [],
      });
      return modelPickerModelKey(selection.instanceId, model?.slug ?? selection.model);
    }))();
  const selectedModelKeySet = (() =>
    new Set(selectedModelKeys ?? (activeModelKey ? [activeModelKey] : [])))();
  const activeInstanceHasSelectableUnavailableModel =
    activeEntry !== undefined &&
    (modelOptionsByInstance.get(props.activeInstanceId) ?? []).some((option) =>
      shouldIncludeModelPickerOption({
        entry: activeEntry,
        option,
        activeInstanceId: props.activeInstanceId,
        activeModel: activeModelSlug,
      }),
    ) &&
    !isProviderInstancePickerReady(activeEntry);
  const activeInstanceNeedsSetup =
    (props.onOpenProviderSetup !== undefined || props.renderProviderSetup !== undefined) &&
    activeEntry !== undefined &&
    shouldOfferModelPickerSetup(
      activeEntry,
      modelOptionsByInstance.get(props.activeInstanceId) ?? [],
      props.isProviderSetupAvailable?.(activeEntry) ?? hasProviderSetup(activeEntry.snapshot),
    );
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | "favorites">(
    () => {
      if (
        props.lockedProvider !== null ||
        activeInstanceHasSelectableUnavailableModel ||
        activeInstanceNeedsSetup
      ) {
        return props.activeInstanceId;
      }
      const hasPickableFavorite = favorites.some((favorite) => {
        const entry = instanceEntries.find((entry) => entry.instanceId === favorite.provider);
        return (
          entry !== undefined &&
          (modelOptionsByInstance.get(favorite.provider) ?? []).some(
            (option) =>
              option.slug === favorite.model &&
              shouldIncludeModelPickerOption({
                entry,
                option,
                activeInstanceId: props.activeInstanceId,
                activeModel: activeModelSlug,
              }),
          )
        );
      });
      return hasPickableFavorite ? "favorites" : props.activeInstanceId;
    },
  );
  const { scanning: workspaceModelsScanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.workspaceCwd ?? null,
    instanceId: selectedInstanceId === "favorites" ? undefined : selectedInstanceId,
  });
  const favoritesSet = new Set(favorites.map((fav) => providerModelKey(fav.provider, fav.model)));
  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState(
    () =>
      new Set<ProviderInstanceId>(
        modelOptionsByInstance
          .get(props.activeInstanceId)
          ?.some(
            (model) =>
              model.slug === activeModelSlug &&
              (activeEntry?.driverKind === "droid"
                ? getDroidModelSection(model) === "more"
                : model.isLegacy),
          ) && !favoritesSet.has(providerModelKey(props.activeInstanceId, activeModelSlug))
          ? [props.activeInstanceId]
          : [],
      ),
  );
  // SCIENT-FORK:START — model source sections remember what the user collapsed
  const sourceSectionState = useModelSourceSectionState({
    activeInstanceId: props.activeInstanceId,
    activeModelSlug,
    activeDriverKind: activeEntry?.driverKind,
  });
  // SCIENT-FORK:END
  // The thread's backend opens expanded, so its models show without a click.
  const [expandedSubProviderKeys, setExpandedSubProviderKeys] = useState(
    () =>
      new Set<string>(
        activeModel?.subProvider
          ? [modelPickerSubProviderSectionKey(props.activeInstanceId, activeModel.subProvider)]
          : [],
      ),
  );
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = providedKeybindings ?? serverKeybindings;
  const toggleFavorite = useToggleEnvironmentModelFavorite(props.environmentId);

  const focusSearchInput = () => {
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const handleSelectInstance = (instanceId: ProviderInstanceId | "favorites") => {
    setSearchQuery("");
    setSelectedInstanceId(instanceId);
    // Focusing the search on touch raises the on-screen keyboard on every provider tap.
    if (view.matchMedia("(pointer: coarse)").matches) return;
    view.requestAnimationFrame(() => {
      focusSearchInput();
    });
  };

  const entryByInstanceId = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));
  const matchesLockedProvider = (
    entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">,
  ): boolean => {
    if (props.lockedProvider === null) return true;
    if (entry.driverKind !== props.lockedProvider) return false;
    if (!props.lockedContinuationGroupKey) return true;
    return entry.continuationGroupKey === props.lockedContinuationGroupKey;
  };

  const selectableUnavailableInstanceIds = (() => {
    const instanceIds = new Set<ProviderInstanceId>();
    if (activeInstanceHasSelectableUnavailableModel) {
      instanceIds.add(props.activeInstanceId);
    }
    if (props.onOpenProviderSetup) {
      for (const entry of instanceEntries) {
        if (
          shouldOfferModelPickerSetup(entry, modelOptionsByInstance.get(entry.instanceId) ?? [])
        ) {
          instanceIds.add(entry.instanceId);
        }
      }
    }
    return instanceIds.size > 0 ? instanceIds : undefined;
  })();

  const flatModels = (() => {
    const out: ModelPickerItem[] = [];
    const seenKeys = new Set<string>();
    for (const [instanceId, models] of modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        continue;
      }
      for (const model of models) {
        const key = modelPickerModelKey(instanceId, model.slug);
        if (
          seenKeys.has(key) ||
          !shouldIncludeModelPickerOption({
            entry,
            option: model,
            activeInstanceId: props.activeInstanceId,
            activeModel: activeModelSlug,
          })
        ) {
          continue;
        }
        seenKeys.add(key);
        out.push({
          slug: model.slug,
          name: model.name,
          ...(model.isDefault ? { isDefault: true } : {}),
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          ...(model.badge ? { badge: model.badge } : {}),
          ...(model.isLegacy ? { isLegacy: true } : {}),
          ...(model.providerCostLabel ? { providerCostLabel: model.providerCostLabel } : {}),
          ...(model.notice ? { notice: model.notice } : {}),
          ...(model.isUnavailable ? { isUnavailable: true } : {}),
          instanceId,
          driverKind: entry.driverKind,
          instanceDisplayName: entry.displayName,
          ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
          ...(entry.acpRegistryAgentId ? { acpRegistryAgentId: entry.acpRegistryAgentId } : {}),
          ...(entry.acpRegistryIconUrl ? { acpRegistryIconUrl: entry.acpRegistryIconUrl } : {}),
          ...(entry.continuationGroupKey
            ? { continuationGroupKey: entry.continuationGroupKey }
            : {}),
        });
      }
    }
    return out;
  })();

  const subProvidersByInstance = new Map(
    instanceEntries.flatMap((entry) =>
      entry.snapshot.subProviders?.length
        ? [[entry.instanceId, entry.snapshot.subProviders] as const]
        : [],
    ),
  );
  const isLocked = props.lockedProvider !== null;
  const isSearching = searchQuery.trim().length > 0;
  // Fit the tallest tab so switching tabs never resizes the popup and moves the rail under the cursor.
  const tallestTabUnits = (() => {
    if (props.docked) return 0;
    const unitsByTab = new Map<ProviderInstanceId | "favorites", number>();
    const addRow = (tab: ProviderInstanceId | "favorites", rowUnits = ROW_UNITS) => {
      const previous = unitsByTab.get(tab);
      unitsByTab.set(
        tab,
        previous === undefined ? rowUnits : previous + ROW_SEPARATOR_UNITS + rowUnits,
      );
    };
    const tabsWithLegacyRow = new Set<ProviderInstanceId>();
    for (const model of flatModels) {
      if (!matchesLockedProvider(model)) continue;
      const isFavorite = favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      // SCIENT-FORK:START — rows outside a group show the company even without a sub-provider.
      const rowUnits = SUB_PROVIDER_ROW_UNITS;
      // SCIENT-FORK:END
      if (isFavorite) addRow("favorites", rowUnits);
      if (model.isLegacy && !isFavorite) {
        tabsWithLegacyRow.add(model.instanceId);
      } else {
        const hasHeading = subProvidersByInstance
          .get(model.instanceId)
          ?.some((subProvider) => subProvider.name === model.subProvider);
        addRow(model.instanceId, hasHeading ? ROW_UNITS : rowUnits);
      }
    }
    for (const instanceId of tabsWithLegacyRow) addRow(instanceId);
    for (const [instanceId, subProviders] of subProvidersByInstance) {
      for (const _subProvider of subProviders) addRow(instanceId);
    }
    return Math.max(0, ...unitsByTab.values());
  })();
  const lockedDisabledInstanceIds = (() => {
    if (!isLocked) {
      return undefined;
    }
    const disabled = new Set<ProviderInstanceId>();
    for (const entry of instanceEntries) {
      if (!matchesLockedProvider(entry)) {
        disabled.add(entry.instanceId);
      }
    }
    return disabled;
  })();
  const sidebarInstanceEntries = (() => {
    const enabledEntries = instanceEntries.filter(isProviderInstancePickerVisible);
    if (!isLocked) {
      return prioritizeActiveProviderInstance(enabledEntries, props.activeInstanceId);
    }
    const available: ProviderInstanceEntry[] = [];
    const disabled: ProviderInstanceEntry[] = [];
    for (const entry of enabledEntries) {
      if (matchesLockedProvider(entry)) {
        available.push(entry);
      } else {
        disabled.push(entry);
      }
    }
    return [...available, ...disabled];
  })();
  const setupAvailableInstanceIds = (() => {
    if (!props.isProviderSetupAvailable || !props.renderProviderSetup || isLocked) {
      return undefined;
    }
    const instanceIds = new Set<ProviderInstanceId>();
    for (const entry of sidebarInstanceEntries) {
      if (
        shouldOfferModelPickerSetup(
          entry,
          modelOptionsByInstance.get(entry.instanceId) ?? [],
          props.isProviderSetupAvailable(entry),
        )
      ) {
        instanceIds.add(entry.instanceId);
      }
    }
    return instanceIds.size > 0 ? instanceIds : undefined;
  })();
  const overlay = useContext(ModelPickerOverlayContext);
  const selectedSetupEntry =
    selectedInstanceId !== "favorites" &&
    (setupAvailableInstanceIds?.has(selectedInstanceId) ||
      overlay?.instanceId === selectedInstanceId)
      ? entryByInstanceId.get(selectedInstanceId)
      : undefined;
  const isShowingSetup = selectedSetupEntry !== undefined;
  const selectedFooterEntry =
    !isSearching && selectedInstanceId !== "favorites"
      ? entryByInstanceId.get(selectedInstanceId)
      : undefined;
  const isSearchingModels = isSearching && !selectedSetupEntry;
  const showSidebar = !isSearchingModels && sidebarInstanceEntries.length > 0;
  const instanceOrder = (() => instanceEntries.map((entry) => entry.instanceId))();

  const ungroupedFilteredModels = (() => {
    let result = flatModels;

    if (searchQuery.trim()) {
      const candidates =
        props.lockedProvider !== null ? result.filter((m) => matchesLockedProvider(m)) : result;
      return rankModelPickerSearch(candidates, searchQuery, (model) => ({
        name: model.name,
        slug: model.slug,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        driverKind: model.driverKind,
        providerDisplayName: model.instanceDisplayName,
        isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
      }));
    }

    if (props.lockedProvider !== null) {
      result = result.filter((m) => matchesLockedProvider(m));
      if (selectedInstanceId === "favorites") {
        result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
      } else {
        result = result.filter((m) => m.instanceId === selectedInstanceId);
      }
    } else if (selectedInstanceId === "favorites") {
      result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
    } else {
      result = result.filter((m) => m.instanceId === selectedInstanceId);
    }

    return sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: selectedInstanceId !== "favorites",
      instanceOrder: selectedInstanceId === "favorites" ? instanceOrder : [],
    });
  })();

  // SCIENT-FORK:START — Antigravity families, Droid sections and model source sections
  const { filteredModels, droidGroups, sourceSectionRows, toggleModelSourceSection } =
    deriveScientModelPickerGroups({
      ungroupedFilteredModels,
      selectedInstanceId,
      instanceEntries,
      entryByInstanceId,
      activeInstanceId: props.activeInstanceId,
      activeModelSlug,
      isSearching,
      sourceSectionState,
    });
  // SCIENT-FORK:END

  const legacySection = (() => {
    if (isSearching || selectedInstanceId === "favorites" || sourceSectionRows) {
      return null;
    }
    const currentModels: ModelPickerItem[] = [];
    const legacyModels: ModelPickerItem[] = [];
    for (const model of filteredModels) {
      const isLegacy =
        // SCIENT-FORK:START — Droid’s More section uses provider metadata, not legacy status.
        (droidGroups ? getDroidModelSection(model) === "more" : model.isLegacy) &&
        // SCIENT-FORK:END
        !favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      (isLegacy ? legacyModels : currentModels).push(model);
    }
    if (legacyModels.length === 0) {
      return null;
    }
    return {
      key: modelPickerLegacySectionKey(selectedInstanceId),
      currentModels,
      legacyModels,
      isExpanded: expandedLegacyInstances.has(selectedInstanceId),
    };
  })();

  // A provider whose models run on several backends, such as fx, lists each
  // backend as a collapsible heading. Search and Favorites stay flat.
  const subProviderSections = (() => {
    const subProviders =
      isSearching || selectedInstanceId === "favorites"
        ? undefined
        : subProvidersByInstance.get(selectedInstanceId);
    if (!subProviders || selectedInstanceId === "favorites") return null;
    const { ungrouped, groups } = groupModelsBySubProvider(
      filteredModels,
      subProviders,
      (model) => model.subProvider,
    );
    return {
      ungrouped,
      sections: groups.map(({ subProvider, models }) => {
        const key = modelPickerSubProviderSectionKey(selectedInstanceId, subProvider.name);
        return {
          key,
          name: subProvider.name,
          unavailableReason: subProvider.unavailableReason,
          models,
          isExpanded: expandedSubProviderKeys.has(key),
        };
      }),
    };
  })();
  const subProviderSectionByKey = new Map(
    subProviderSections?.sections.map((section) => [section.key, section] as const),
  );

  const visibleModels = (() => {
    if (sourceSectionRows) return sourceSectionRows.visibleModels;
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped,
        ...subProviderSections.sections.flatMap((section) =>
          section.isExpanded ? section.models : [],
        ),
      ];
    }
    if (!legacySection) {
      return droidGroups ? [...droidGroups.models, ...droidGroups.custom] : filteredModels;
    }
    return [
      ...legacySection.currentModels,
      ...(legacySection.isExpanded ? legacySection.legacyModels : []),
    ];
  })();

  const selectedEntry =
    selectedInstanceId === "favorites" ? undefined : entryByInstanceId.get(selectedInstanceId);
  const providerSetupEntries =
    !isSearching && props.onOpenProviderSetup
      ? instanceEntries.filter(
          (entry) =>
            matchesLockedProvider(entry) &&
            shouldOfferModelPickerSetup(
              entry,
              modelOptionsByInstance.get(entry.instanceId) ?? [],
            ) &&
            (selectedEntry
              ? entry.instanceId === selectedEntry.instanceId
              : filteredModels.length === 0),
        )
      : [];

  const updateRequiredNotices = (
    isSearching
      ? instanceEntries.filter(matchesLockedProvider)
      : selectedEntry
        ? [selectedEntry]
        : []
  ).flatMap((entry) => {
    const notice = formatProviderUpdateRequiredNotice(
      entry.snapshot,
      searchQuery,
      messages,
      locale,
    );
    return notice
      ? [
          {
            instanceId: entry.instanceId,
            notice,
            canUpdateInSettings: !providerUpdateChannelLags(entry.snapshot, searchQuery),
          },
        ]
      : [];
  });

  const toggleLegacySection = (instanceId: ProviderInstanceId) => {
    setExpandedLegacyInstances((expanded) => {
      const next = new Set(expanded);
      if (next.has(instanceId)) {
        next.delete(instanceId);
      } else {
        next.add(instanceId);
      }
      return next;
    });
  };

  const toggleSubProviderSection = (key: string) => {
    setExpandedSubProviderKeys((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const handleContinueInNewChat = () => {
    if (props.continueInNewChatDisabled) return;
    props.onRequestClose?.();
    props.onContinueInNewChat?.();
  };

  const handleModelSelect = (
    modelSlug: string,
    instanceId: ProviderInstanceId,
    additive = false,
  ): string | null => {
    if (getModelDisabledReason?.(instanceId, modelSlug)) {
      return null;
    }
    const options = modelOptionsByInstance.get(instanceId);
    if (!options) {
      return null;
    }
    const entry = entryByInstanceId.get(instanceId);
    if (!entry) {
      return null;
    }
    const resolvedModel = resolveSelectableModel(entry.driverKind, modelSlug, options);
    if (!resolvedModel) return null;
    if (additive && onToggleModel) {
      onToggleModel(instanceId, resolvedModel);
    } else {
      onInstanceModelChange(instanceId, resolvedModel);
    }
    return resolvedModel;
  };

  const modelJumpModelKeys: string[] = [];
  for (const model of visibleModels) {
    if (getModelDisabledReason?.(model.instanceId, model.slug)) continue;
    modelJumpModelKeys.push(modelPickerModelKey(model.instanceId, model.slug));
    if (modelJumpModelKeys.length === MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.length) break;
  }
  const allItemKeys = ((): string[] => [
    ...flatModels.map((model) => modelPickerModelKey(model.instanceId, model.slug)),
    ...new Set(
      flatModels
        .filter((model) =>
          model.driverKind === "droid" ? getDroidModelSection(model) === "more" : model.isLegacy,
        )
        .map((model) => modelPickerLegacySectionKey(model.instanceId)),
    ),
    ...new Set(
      flatModels.flatMap((model) =>
        hasModelSourceSections(model.driverKind)
          ? [
              modelSourceSectionKey(model.instanceId, "accounts"),
              modelSourceSectionKey(model.instanceId, "custom"),
            ]
          : [],
      ),
    ),
    ...[...subProvidersByInstance].flatMap(([instanceId, subProviders]) =>
      subProviders.map((subProvider) =>
        modelPickerSubProviderSectionKey(instanceId, subProvider.name),
      ),
    ),
  ])();
  const filteredItemKeys = ((): string[] => {
    if (sourceSectionRows) return [...sourceSectionRows.itemKeys];
    const keyOf = (model: ModelPickerItem) => modelPickerModelKey(model.instanceId, model.slug);
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped.map(keyOf),
        ...subProviderSections.sections.flatMap((section) => [
          section.key,
          ...(section.isExpanded ? section.models.map(keyOf) : []),
        ]),
      ];
    }
    const modelKeys = visibleModels.map(keyOf);
    // SCIENT-FORK:START — Droid's More models stay a section below their toggle.
    if (droidGroups && legacySection) {
      modelKeys.splice(legacySection.currentModels.length, 0, legacySection.key);
      return modelKeys;
    }
    // SCIENT-FORK:END
    // The toggle trails the list, so expanding it reveals older models above it.
    return legacySection ? [...modelKeys, legacySection.key] : modelKeys;
  })();
  const filteredModelByKey = ((): ReadonlyMap<string, ModelPickerItem> =>
    new Map(
      visibleModels.map(
        (model) => [modelPickerModelKey(model.instanceId, model.slug), model] as const,
      ),
    ))();
  const [searchHeight, setSearchHeight] = useState(0);
  const modelJumpShortcutContext = (() =>
    ({
      terminalFocus: false,
      terminalOpen: props.terminalOpen,
      modelPickerOpen: true,
    }) as const)();
  const modelJumpLabelByKey = modelJumpLabelsByKey(
    modelJumpModelKeys,
    keybindings,
    props.terminalOpen,
  );
  const badgedInstanceIds = new Set(
    instanceEntries
      .filter((entry) => shouldShowInstanceBadge(entry, instanceEntries))
      .map((entry) => entry.instanceId),
  );
  const badgeTextByInstanceId = new Map(
    instanceEntries
      .filter((entry) => badgedInstanceIds.has(entry.instanceId))
      .map(
        (entry) =>
          [entry.instanceId, resolveProviderInstanceInitials(entry, instanceEntries)] as const,
      ),
  );
  const modelListExtraData = (() => ({
    badgedInstanceIds,
    badgeTextByInstanceId,
    favoritesSet,
    modelJumpLabelByKey,
    activeModelKey,
    selectedModelKeySet,
    sourceSections: sourceSectionRows?.sections,
  }))();

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (
      overlay?.instanceId ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen(view)
    ) {
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    });
    if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") {
      event.preventDefault();
      event.stopPropagation();
      const next = adjacentModelPickerProvider({
        entries: sidebarInstanceEntries,
        selectedInstanceId,
        direction: command === "modelPicker.nextProvider" ? 1 : -1,
        disabledInstanceIds: lockedDisabledInstanceIds,
        selectableUnavailableInstanceIds,
        ...(setupAvailableInstanceIds ? { setupAvailableInstanceIds } : {}),
      });
      setSearchQuery("");
      handleSelectInstance(next);
      announce(
        next === "favorites" ? gt`Favorites` : (entryByInstanceId.get(next)?.displayName ?? next),
        "model-picker",
      );
      return;
    }
    if (isShowingSetup) return;
    const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const targetModelKey = modelJumpModelKeys[jumpIndex];
    if (!targetModelKey) {
      return;
    }
    const model = parseModelPickerModelKey(targetModelKey);
    if (!model) {
      return;
    }
    const selectedSlug = handleModelSelect(model.slug, model.instanceId);
    if (selectedSlug === null) return;
    const name = flatModels.find(
      (item) => item.slug === selectedSlug && item.instanceId === model.instanceId,
    )?.name;
    announce(gt`Model: ${{ name: name ?? selectedSlug }}`, "model-picker");
  };

  return (
    // One provider, so moving between provider icons does not repeat the hover delay.
    <TooltipProvider>
      {!props.preparing && <WindowKeyDownListener onKeyDown={onWindowKeyDown} />}
      <div
        ref={pickerContentRef}
        className={cn(
          // SCIENT-FORK:START — 320 px fits the model names with their badges; the setup panel
          // matches it, and the cap never passes the popup's available height. Docked beside the
          // reasoning column the list gets 344 px, so common names fit beside a "Ctrl+2" badge.
          "relative flex w-screen max-w-80 flex-row overflow-hidden",
          props.docked
            ? "sm:max-w-86 max-sm:h-56 max-sm:w-full max-sm:max-w-none"
            : "max-h-[min(21.625rem,var(--available-height,85vh))]",
          // SCIENT-FORK:END
        )}
        // Docked, the popup sets the height; a minimum here would overflow short windows.
        style={
          props.docked
            ? undefined
            : isSearchingModels
              ? { height: searchHeight }
              : {
                  // SCIENT-FORK: the floor never passes the popup's available-height cap.
                  minHeight: `min(calc(var(--spacing) * ${tallestTabUnits + LIST_CHROME_UNITS} + 1px), 21.625rem, var(--available-height, 85vh))`,
                }
        }
        data-model-picker-content="true"
      >
        {showSidebar && (
          <ModelPickerSidebar
            selectedInstanceId={selectedInstanceId}
            onSelectInstance={handleSelectInstance}
            onFocusSearch={focusSearchInput}
            instanceEntries={sidebarInstanceEntries}
            badgeTextByInstanceId={badgeTextByInstanceId}
            showFavorites
            {...(setupAvailableInstanceIds ? { setupAvailableInstanceIds } : {})}
            {...(props.onAddProvider ? { onAddProvider: props.onAddProvider } : {})}
            {...(selectableUnavailableInstanceIds ? { selectableUnavailableInstanceIds } : {})}
            {...(lockedDisabledInstanceIds
              ? {
                  disabledInstanceIds: lockedDisabledInstanceIds,
                  getDisabledInstanceTooltip: (entry: ProviderInstanceEntry) =>
                    gt`${{ provider: entry.displayName }} is unavailable in this conversation. Fork to continue with ${{ provider: entry.displayName }}.`,
                }
              : {})}
          />
        )}

        <Combobox<string, boolean>
          inline
          items={isShowingSetup ? [] : allItemKeys}
          filteredItems={isShowingSetup ? [] : filteredItemKeys}
          inputValue={searchQuery}
          filter={null}
          autoHighlight
          open
          virtualized
          multiple={onToggleModel !== undefined}
          value={onToggleModel ? [...selectedModelKeySet] : activeModelKey}
          onItemHighlighted={(modelKey, eventDetails) => {
            highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
            if (eventDetails.reason === "keyboard" && eventDetails.index >= 0) {
              void modelListRef.current?.scrollIndexIntoView?.({
                index: eventDetails.index,
                animated: false,
              });
            }
          }}
          onValueChange={(value, details) => {
            const modelKey = Array.isArray(value)
              ? (value.find((key) => !selectedModelKeySet.has(key)) ??
                [...selectedModelKeySet].find((key) => !value.includes(key)))
              : value;
            if (typeof modelKey !== "string") {
              return;
            }
            const legacyInstanceId = parseModelPickerLegacySectionKey(modelKey);
            if (legacyInstanceId) {
              toggleLegacySection(legacyInstanceId);
              return;
            }
            if (parseModelSourceSectionKey(modelKey)) {
              toggleModelSourceSection(modelKey);
              return;
            }
            if (subProviderSectionByKey.has(modelKey)) {
              toggleSubProviderSection(modelKey);
              return;
            }
            const model = parseModelPickerModelKey(modelKey);
            if (model) {
              handleModelSelect(
                model.slug,
                model.instanceId,
                "shiftKey" in details.event && details.event.shiftKey === true,
              );
            }
          }}
        >
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40",
              showSidebar && "border-s border-border/70",
            )}
          >
            {/* The shared search field owns its visual treatment; setup remains scoped to the
                explicitly selected provider, without showing a redundant search field. */}
            {!selectedSetupEntry ? (
              <ComboboxSearchInput
                ref={searchInputRef}
                placeholder={gt`Search models...`}
                value={searchQuery}
                onChange={(e) => {
                  if (!isSearching) setSearchHeight(pickerContentRef.current?.offsetHeight ?? 0);
                  setSearchQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (
                    e.nativeEvent.isComposing ||
                    e.keyCode === 229 ||
                    ((e.key === "Enter" || e.key === "Escape") &&
                      (e.repeat ||
                        e.altKey ||
                        e.ctrlKey ||
                        e.metaKey ||
                        (e.key === "Escape" && e.shiftKey)))
                  ) {
                    (
                      e as typeof e & { preventBaseUIHandler?: () => void }
                    ).preventBaseUIHandler?.();
                    e.stopPropagation();
                    return;
                  }
                  // SCIENT-FORK: the provider list sits on the start side and the effort column on the end side.
                  const key = readingArrowKey(e.key, e.currentTarget);
                  if (
                    showSidebar &&
                    !e.altKey &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    ((key === "ArrowLeft" && !e.shiftKey && searchQuery.length === 0) ||
                      (e.key === "Tab" && e.shiftKey))
                  ) {
                    const sidebar = e.currentTarget
                      .closest("[data-model-picker-content]")
                      ?.querySelector("[data-model-picker-sidebar]");
                    const button =
                      sidebar?.querySelector<HTMLButtonElement>(
                        'button[aria-pressed="true"]:not(:disabled)',
                      ) ?? sidebar?.querySelector<HTMLButtonElement>("button:not(:disabled)");
                    if (button) {
                      e.preventDefault();
                      e.stopPropagation();
                      button.focus();
                      return;
                    }
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    props.onRequestClose?.();
                    return;
                  }
                  if (
                    props.onFocusEffort &&
                    key === "ArrowRight" &&
                    !e.altKey &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.shiftKey &&
                    e.currentTarget.selectionStart === searchQuery.length
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    // The column shows the selected model's effort, so a highlighted model is
                    // picked first; the owning popup then moves focus to that model's levels.
                    const highlighted = highlightedModelKeyRef.current
                      ? parseModelPickerModelKey(highlightedModelKeyRef.current)
                      : null;
                    const pickedNew =
                      highlighted !== null &&
                      highlightedModelKeyRef.current !== activeModelKey &&
                      handleModelSelect(highlighted.slug, highlighted.instanceId) !== null;
                    if (!pickedNew) props.onFocusEffort();
                    return;
                  }
                  if (e.key === "Enter" && highlightedModelKeyRef.current) {
                    (
                      e as typeof e & { preventBaseUIHandler?: () => void }
                    ).preventBaseUIHandler?.();
                    e.preventDefault();
                    e.stopPropagation();
                    const legacyInstanceId = parseModelPickerLegacySectionKey(
                      highlightedModelKeyRef.current,
                    );
                    if (legacyInstanceId) {
                      toggleLegacySection(legacyInstanceId);
                      return;
                    }
                    if (parseModelSourceSectionKey(highlightedModelKeyRef.current)) {
                      toggleModelSourceSection(highlightedModelKeyRef.current);
                      return;
                    }
                    if (subProviderSectionByKey.has(highlightedModelKeyRef.current)) {
                      toggleSubProviderSection(highlightedModelKeyRef.current);
                      return;
                    }
                    const model = parseModelPickerModelKey(highlightedModelKeyRef.current);
                    if (model) {
                      handleModelSelect(model.slug, model.instanceId, e.shiftKey);
                    }
                    return;
                  }
                  e.stopPropagation();
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
              />
            ) : null}

            {/* Scient: setup has intrinsic height independent of the model catalog. */}
            {selectedSetupEntry && props.renderProviderSetup ? (
              <div
                className="min-h-0 flex-auto overflow-y-auto overscroll-y-contain bg-muted/40"
                data-model-picker-setup="true"
              >
                {props.renderProviderSetup(selectedSetupEntry)}
              </div>
            ) : (
              <ModelPickerList
                listRef={modelListRef}
                itemKeys={filteredItemKeys}
                extraData={modelListExtraData}
                renderItem={({ item: modelKey, index }) => {
                  if (legacySection?.key === modelKey) {
                    return (
                      <ComboboxItem
                        hideIndicator
                        index={index}
                        value={modelKey}
                        aria-expanded={legacySection.isExpanded}
                        className="group w-full cursor-pointer"
                      >
                        {droidGroups ? (
                          // SCIENT-FORK: Droid's More section keeps its labelled disclosure.
                          <ModelListDisclosureContent
                            label={gt`More models`}
                            count={legacySection.legacyModels.length}
                            expanded={legacySection.isExpanded}
                          />
                        ) : (
                          <span className="text-sm leading-snug text-muted-foreground group-hover:text-foreground group-data-highlighted:text-foreground">
                            {legacySection.isExpanded
                              ? gt({ context: "collapses the list of older models" })`Show less`
                              : gt({ context: "expands the list of older models" })`Show more`}
                          </span>
                        )}
                      </ComboboxItem>
                    );
                  }
                  const sourceSection = sourceSectionRows?.sections.get(modelKey);
                  if (sourceSection) {
                    return (
                      <ComboboxItem
                        hideIndicator
                        index={index}
                        value={modelKey}
                        aria-expanded={sourceSection.expanded}
                        className="group w-full cursor-pointer"
                      >
                        <ModelListDisclosureContent
                          label={modelSourceSectionLabel(
                            sourceSection.section,
                            selectedEntry?.displayName ?? "provider",
                            // SCIENT-FORK: the section label in the picker's language.
                            messages,
                          )}
                          count={sourceSection.count}
                          expanded={sourceSection.expanded}
                        />
                      </ComboboxItem>
                    );
                  }
                  const subProviderSection = subProviderSectionByKey.get(modelKey);
                  if (subProviderSection) {
                    const unavailable = subProviderSection.unavailableReason !== undefined;
                    return (
                      <ComboboxItem
                        hideIndicator
                        index={index}
                        value={modelKey}
                        disabled={unavailable}
                        aria-expanded={unavailable ? undefined : subProviderSection.isExpanded}
                        className="group w-full cursor-pointer"
                      >
                        <div className="min-w-0 flex-1 text-start">
                          <div className="flex min-w-0 items-center gap-2">
                            <div className="min-w-0 truncate text-sm font-normal leading-snug">
                              {subProviderSection.name}
                            </div>
                            {unavailable ? (
                              <Badge variant="outline" size="sm">
                                {gt({ context: "backend cannot be used right now" })`Unavailable`}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="mt-1 text-xs font-normal leading-snug text-muted-foreground">
                            {subProviderSection.unavailableReason ??
                              gt`${plural({ count: subProviderSection.models.length }, { one: part`${{ count: subProviderSection.models.length }} model`, other: part`${{ count: subProviderSection.models.length }} models` })}`}
                          </div>
                        </div>
                        {unavailable ? null : (
                          <ChevronRightIcon
                            className={cn(
                              "size-4 shrink-0 transition-transform",
                              subProviderSection.isExpanded && "rotate-90",
                            )}
                          />
                        )}
                      </ComboboxItem>
                    );
                  }
                  const model = filteredModelByKey.get(modelKey);
                  if (!model) {
                    return null;
                  }
                  const disabledReason =
                    getModelDisabledReason?.(model.instanceId, model.slug) ?? null;
                  return (
                    <div>
                      {droidGroups?.custom[0] === model ? (
                        <div className="px-2 pt-3 pb-1 text-[11px] text-muted-foreground">
                          <T>Custom models</T>
                        </div>
                      ) : null}
                      <ModelListRow
                        key={modelKey}
                        index={index}
                        slug={model.slug}
                        providerCostLabel={model.providerCostLabel}
                        name={model.name}
                        subProvider={model.subProvider}
                        showSubProvider={
                          model.subProvider === undefined ||
                          !subProviderSectionByKey.has(
                            modelPickerSubProviderSectionKey(model.instanceId, model.subProvider),
                          )
                        }
                        instanceId={model.instanceId}
                        driverKind={model.driverKind}
                        providerDisplayName={model.instanceDisplayName}
                        providerAccentColor={model.instanceAccentColor}
                        acpRegistryAgentId={model.acpRegistryAgentId}
                        acpRegistryIconUrl={model.acpRegistryIconUrl}
                        isFavorite={favoritesSet.has(
                          providerModelKey(model.instanceId, model.slug),
                        )}
                        isSelected={
                          selectedModelKeys !== undefined
                            ? selectedModelKeySet.has(modelKey)
                            : modelKey === activeModelKey
                        }
                        favoriteStarOnHover={selectedInstanceId === "favorites" && !isSearching}
                        showInstanceBadge={badgedInstanceIds.has(model.instanceId)}
                        providerBadgeText={badgeTextByInstanceId.get(model.instanceId)}
                        showNewBadge={model.badge === "new"}
                        unavailable={model.isUnavailable === true}
                        notice={model.notice}
                        jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
                        disabledReason={disabledReason}
                        onToggleFavorite={toggleFavorite}
                      />
                    </div>
                  );
                }}
              />
            )}
            <ComboboxEmpty
              size="compact"
              className={cn("empty:h-0", selectedSetupEntry && "hidden")}
            >
              {selectedInstanceId === "favorites" && !isSearching
                ? gt`No favorites yet`
                : workspaceModelsScanning
                  ? gt`Searching project models...`
                  : gt`No models found`}
            </ComboboxEmpty>
            {selectedFooterEntry && props.renderProviderFooter
              ? props.renderProviderFooter(selectedFooterEntry)
              : null}
            {props.onContinueInNewChat && !props.docked ? (
              <ModelPickerNewChatFooter
                disabled={props.continueInNewChatDisabled ?? false}
                onFork={handleContinueInNewChat}
              />
            ) : null}
            <ModelPickerProviderNotices
              setupEntries={selectedSetupEntry ? [] : providerSetupEntries}
              // SCIENT-FORK:START — Only the provider on this desktop can offer its app update.
              environmentId={props.environmentId}
              // SCIENT-FORK:END
              updateRequiredNotices={updateRequiredNotices}
              onRequestClose={props.onRequestClose}
              onOpenProviderSetup={props.onOpenProviderSetup}
            />
            {props.listFooter}
          </div>
        </Combobox>
      </div>
    </TooltipProvider>
  );
});
