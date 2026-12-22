import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useNavigate } from "@tanstack/react-router";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderConnectionAccount,
  ProviderOptionSelection,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  createModelSelection,
  resolveAutomaticModel,
  resolveHiddenModels,
  resolveSelectableModel,
  sortAgentModelsByAccount,
} from "@t3tools/shared/model";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { BlocksIcon, ChevronRightIcon, SearchIcon, SettingsIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { ModelPickerNewChatFooter } from "../../components/chat/ModelPickerNewChatFooter";
import { ComposerControl } from "../../components/chat/ComposerControl";
import { composerFloatingLayerProps } from "../../components/chat/composerEventScope";
import {
  DRIVER_OPTIONS,
  driverOptionMatchesQuery,
} from "../../components/settings/providerDriverMeta";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { sortModelsForProviderInstance } from "../../modelOrdering";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { cn } from "~/lib/utils";
import {
  AssistedProviderSetupHost,
  supportsAssistedProviderSetupSurface,
} from "./AssistedProviderSetupHost";
import { ModelPickerOverlayContext, useModelPickerOverlay } from "./ModelPickerOverlayContext";
import { OverlayScrollScope } from "../../components/ui/overlay-scroll-scope";
import { ProviderConnectionDialog } from "./ProviderConnectionDialog";
import {
  canManageProviderLifecycle,
  providerConnectionKind,
} from "./providerConnectionPresentation";
import { resolveAntigravityDraftSelection } from "./antigravityDraftSelection";
import type { MessageResolver } from "~/i18n/messages";

export function providerOnboardingStatusLabel(
  entry: ProviderInstanceEntry | undefined,
  resolve: MessageResolver,
): string {
  if (!entry) return resolve(msg("Not configured"));
  if (!entry.enabled) return resolve(msg({ context: "provider status" })`Disabled`);
  if (isProviderInstancePickerReady(entry))
    return resolve(msg({ context: "provider status" })`Ready`);
  switch (providerConnectionKind(entry.snapshot)) {
    case "not-installed":
      return resolve(msg({ context: "provider status" })`Not installed`);
    case "not-connected":
      return resolve(msg("Sign in required"));
    case "setting-up":
      return resolve(msg("Setting up"));
    case "connecting":
      return resolve(msg("Connecting"));
    case "connected":
    case "not-required":
      return resolve(msg({ context: "provider status" })`Needs attention`);
    case "unsupported":
      return resolve(msg({ context: "provider status" })`Manual setup`);
    case "unavailable":
      return resolve(msg("Unavailable"));
  }
}

/** Resolve the first model a newly connected provider can safely hand to T3's composer. */
export function readyProviderDefaultModel(
  entry: ProviderInstanceEntry | undefined,
  hiddenModels?: ReadonlyArray<string>,
  modelOrder: ReadonlyArray<string> = [],
): string | null {
  if (!entry || !isProviderInstancePickerReady(entry) || entry.models.length === 0) return null;
  const hidden = hiddenModels ?? resolveHiddenModels(entry.driverKind, entry.models, undefined);
  const models = entry.models.filter((model) => model.isCustom || !hidden.includes(model.slug));
  return (
    resolveAutomaticModel(
      entry.driverKind,
      modelOrder.length > 0
        ? sortModelsForProviderInstance(models, { modelOrder })
        : sortAgentModelsByAccount(entry.driverKind, models),
    ) ?? null
  );
}

export function readyProviderModelSelection(
  entry: ProviderInstanceEntry | undefined,
  saved?: ModelSelection | null,
  hiddenModels?: ReadonlyArray<string>,
  // The models the person hid; a saved model hidden only by a curated default stays.
  savedHiddenModels?: ReadonlyArray<string>,
  modelOrder?: ReadonlyArray<string>,
): ModelSelection | null {
  const hidden =
    hiddenModels ?? (entry ? resolveHiddenModels(entry.driverKind, entry.models, undefined) : []);
  const savedHidden = savedHiddenModels ?? hidden;
  // A valid saved choice needs no automatic one: the person may have hidden every other model.
  if (!entry || !isProviderInstancePickerReady(entry) || entry.models.length === 0) return null;
  if (saved?.instanceId === entry.instanceId && entry.driverKind !== "antigravity") {
    const model = resolveSelectableModel(entry.driverKind, saved.model, entry.models);
    if (model && !savedHidden.includes(model)) return saved;
  }
  if (entry.driverKind === "antigravity" && saved?.instanceId === entry.instanceId) {
    const selection = resolveAntigravityDraftSelection(saved, entry.snapshot, savedHidden) ?? saved;
    const model = resolveSelectableModel(entry.driverKind, selection.model, entry.models);
    // Missing/ambiguous variants require a choice, not a silent reasoning change.
    if (saved.model !== ANTIGRAVITY_DEFAULT_MODEL) {
      return model && !savedHidden.includes(model)
        ? createModelSelection(entry.instanceId, model, selection.options)
        : null;
    }
  }
  const defaultModel = readyProviderDefaultModel(entry, hidden, modelOrder);
  return defaultModel ? createModelSelection(entry.instanceId, defaultModel) : null;
}

export function ProviderOnboardingPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly reconnectEntry?: ProviderInstanceEntry;
  /** The model account Reconnect signs in again, for a provider that holds several. */
  readonly reconnectAccount?: ProviderConnectionAccount;
  readonly compact?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onInstanceModelChange: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: ReadonlyArray<ProviderOptionSelection>,
  ) => void;
  readonly preferredSelections?: Partial<Record<ProviderInstanceId, ModelSelection>>;
  readonly modelPreferences?: UnifiedSettings["providerModelPreferences"];
  readonly favorites?: UnifiedSettings["favorites"];
  readonly fallbackSelection?: ModelSelection | null | undefined;
  readonly onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  readonly autoSelectReadyProvider?: boolean;
  readonly onContinueInNewChat?: () => void;
  readonly continueInNewChatDisabled?: boolean;
}) {
  const navigate = useNavigate();
  const { autoSelectReadyProvider, onInstanceModelChange } = props;
  const {
    context: overlay,
    instanceRef,
    pickerTriggerRef,
    scrollScope,
  } = useModelPickerOverlay(true);
  const reconnectEntry = props.reconnectEntry;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const gt = useGT();
  const messages = useMessages();
  const [selectedDriver, setSelectedDriver] = useState<ProviderDriverKind | null>(null);
  const [query, setQuery] = useState("");
  const [dialogEntry, setDialogEntry] = useState<ProviderInstanceEntry | null>(null);
  const open = props.open ?? uncontrolledOpen;
  const setOpen = useStableCallback((nextOpen: boolean) => {
    if (!nextOpen && instanceRef.current !== null) return;
    if (nextOpen && reconnectEntry) {
      setSelectedDriver(reconnectEntry.driverKind);
      setQuery("");
    }
    props.onOpenChange?.(nextOpen);
    if (props.open === undefined) setUncontrolledOpen(nextOpen);
  });

  const [previousPresentation, setPreviousPresentation] = useState({
    open,
    instanceId: overlay.instanceId,
  });
  if (
    previousPresentation.open !== open ||
    previousPresentation.instanceId !== overlay.instanceId
  ) {
    setPreviousPresentation({ open, instanceId: overlay.instanceId });
    if (!open && overlay.instanceId === null) {
      setSelectedDriver(null);
      setQuery("");
    }
  }

  const entriesByDriver = (() => {
    const entries = new Map<ProviderDriverKind, ProviderInstanceEntry>();
    for (const entry of props.instanceEntries) {
      if (!entries.has(entry.driverKind) || entry.isDefault) entries.set(entry.driverKind, entry);
    }
    return entries;
  })();
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleDefinitions = DRIVER_OPTIONS.filter((definition) =>
    driverOptionMatchesQuery(definition, normalizedQuery),
  );
  const previewDefinitions = DRIVER_OPTIONS.slice(0, 3);
  const selectedDefinition = DRIVER_OPTIONS.find(
    (definition) => definition.value === selectedDriver,
  );
  const selectedEntry =
    overlay.instanceId !== null
      ? props.instanceEntries.find((entry) => entry.instanceId === overlay.instanceId)
      : selectedDriver
        ? entriesByDriver.get(selectedDriver)
        : undefined;
  const showHome = selectedDefinition === undefined || normalizedQuery.length > 0;
  const reconnectDefinition = reconnectEntry
    ? DRIVER_OPTIONS.find((definition) => definition.value === reconnectEntry.driverKind)
    : undefined;
  const TriggerIcon = reconnectDefinition?.icon ?? BlocksIcon;
  const triggerLabel = reconnectEntry
    ? gt`Reconnect ${{ provider: reconnectEntry.displayName }}`
    : gt`Choose your AI`;

  const readySelection = readyProviderModelSelection(
    selectedEntry,
    (selectedEntry ? props.preferredSelections?.[selectedEntry.instanceId] : undefined) ??
      props.fallbackSelection,
    selectedEntry
      ? resolveHiddenModels(
          selectedEntry.driverKind,
          selectedEntry.models,
          props.modelPreferences?.[selectedEntry.instanceId],
          (props.favorites ?? []).flatMap((favorite) =>
            favorite.provider === selectedEntry.instanceId ? [favorite.model] : [],
          ),
        )
      : undefined,
    selectedEntry ? (props.modelPreferences?.[selectedEntry.instanceId]?.hiddenModels ?? []) : [],
    selectedEntry ? props.modelPreferences?.[selectedEntry.instanceId]?.modelOrder : undefined,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the ready provider selection to the host selection path and closes the picker
  useEffect(() => {
    if (
      overlay.instanceId !== null ||
      !open ||
      showHome ||
      !selectedEntry ||
      !readySelection ||
      autoSelectReadyProvider === false
    ) {
      return;
    }
    // Setup completion is asynchronous. Hand the ready instance and its
    // canonical selection back to T3's existing selection path so the
    // user leaves onboarding with a provider they can immediately use.
    if (selectedEntry.driverKind === "antigravity") {
      onInstanceModelChange(
        selectedEntry.instanceId,
        readySelection.model,
        readySelection.options ?? [],
      );
    } else {
      onInstanceModelChange(selectedEntry.instanceId, readySelection.model);
    }
    setOpen(false);
  }, [
    overlay.instanceId,
    open,
    autoSelectReadyProvider,
    onInstanceModelChange,
    readySelection,
    selectedEntry,
    setOpen,
    showHome,
  ]);

  const openSettings = (instanceId?: ProviderInstanceId) => {
    setOpen(false);
    if (instanceId && props.onOpenProviderSetup) {
      props.onOpenProviderSetup(instanceId);
      return;
    }
    void navigate({ to: "/settings/providers" });
  };

  return (
    <OverlayScrollScope value={scrollScope}>
      <ModelPickerOverlayContext value={overlay}>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <ComposerControl
                ref={pickerTriggerRef}
                aria-label={reconnectEntry ? triggerLabel : gt`Choose and connect your AI`}
                className={cn(
                  "min-w-0 justify-between whitespace-nowrap",
                  props.compact ? "max-w-48 shrink-0" : "max-w-60 shrink sm:max-w-64",
                )}
                data-provider-onboarding-trigger="true"
              />
            }
          >
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <TriggerIcon aria-hidden className="size-4 shrink-0" />
              <span className="truncate">{triggerLabel}</span>
              {!open && !reconnectEntry ? (
                <span aria-hidden className="ms-0.5 flex shrink-0 items-center -space-x-0.5">
                  {previewDefinitions.map((definition) => {
                    const Icon = definition.icon;
                    return (
                      <span
                        key={definition.value}
                        className="flex size-4 items-center justify-center rounded-full bg-background/80"
                      >
                        <Icon className="size-3" />
                      </span>
                    );
                  })}
                </span>
              ) : null}
            </span>
          </PopoverTrigger>
          <PopoverPopup
            {...composerFloatingLayerProps}
            align="start"
            className="[--viewport-inline-padding:0]"
            padding="none"
            surface="bare"
            suspended={overlay.instanceId !== null}
          >
            <div
              className="dropdown-glass model-picker-surface relative flex h-screen max-h-86.5 w-screen max-w-80 overflow-hidden rounded-lg text-popover-foreground [clip-path:inset(0_round_var(--radius-lg))]"
              data-model-picker-content="true"
              data-provider-onboarding-picker="true"
            >
              <aside
                aria-label={gt`AI providers`}
                className="w-11 shrink-0 overflow-y-auto bg-muted/30 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                <RailButton
                  active={showHome}
                  icon={BlocksIcon}
                  label={gt`Choose a provider`}
                  onClick={() => {
                    setSelectedDriver(null);
                    setQuery("");
                  }}
                />
                <div aria-hidden className="my-1 border-b border-border/70" />
                <div className="flex flex-col gap-1">
                  {DRIVER_OPTIONS.map((definition) => (
                    <RailButton
                      key={definition.value}
                      active={!showHome && definition.value === selectedDriver}
                      icon={definition.icon}
                      label={`${definition.label}, ${providerOnboardingStatusLabel(
                        entriesByDriver.get(definition.value),
                        messages,
                      )}`}
                      onClick={() => {
                        setSelectedDriver(definition.value);
                        setQuery("");
                      }}
                    />
                  ))}
                </div>
              </aside>

              <section className="flex min-w-0 flex-1 flex-col border-s border-border/70 bg-muted/40">
                {showHome ? (
                  <label className="flex h-11 shrink-0 items-center gap-2 border-b border-border/70 px-3">
                    <SearchIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
                    <span className="sr-only">
                      <T>Search providers</T>
                    </span>
                    <input
                      className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-placeholder"
                      onChange={(event) => setQuery(event.currentTarget.value)}
                      placeholder={gt`Search providers…`}
                      type="search"
                      value={query}
                    />
                  </label>
                ) : null}

                {showHome ? (
                  normalizedQuery.length === 0 ? (
                    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-7 pb-5 text-center">
                      <BlocksIcon aria-hidden className="mb-3 size-7 text-icon-muted" />
                      <h2 className="font-semibold text-lg">
                        <T>Choose your provider</T>
                      </h2>
                      <p className="mt-1.5 max-w-52 text-balance text-muted-foreground text-sm leading-relaxed">
                        <T>Connect your existing subscription or account, then choose a model.</T>
                      </p>
                    </div>
                  ) : (
                    <div className="min-h-0 flex-1 overflow-y-auto p-3">
                      <p className="mb-2 px-2 font-medium text-muted-foreground text-xs">
                        <T>Providers</T>
                      </p>
                      {visibleDefinitions.map((definition) => {
                        const Icon = definition.icon;
                        return (
                          <button
                            key={definition.value}
                            className="group flex min-h-10 w-full items-center gap-2.5 rounded-md px-2 text-start transition-colors hover:bg-foreground/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            onClick={() => {
                              setSelectedDriver(definition.value);
                              setQuery("");
                            }}
                            type="button"
                          >
                            <Icon aria-hidden className="size-5 shrink-0" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {definition.label}
                              </span>
                              <span className="block truncate text-muted-foreground text-xs">
                                {definition.vendorLabel ? `${definition.vendorLabel} · ` : null}
                                {providerOnboardingStatusLabel(
                                  entriesByDriver.get(definition.value),
                                  messages,
                                )}
                              </span>
                            </span>
                            <ChevronRightIcon
                              aria-hidden
                              className="size-4 shrink-0 text-icon-muted"
                            />
                          </button>
                        );
                      })}
                      {visibleDefinitions.length === 0 ? (
                        <p className="px-2 py-8 text-center text-muted-foreground text-sm">
                          <T>
                            No providers match “<Var>{query}</Var>”.
                          </T>
                        </p>
                      ) : null}
                    </div>
                  )
                ) : selectedDefinition && selectedEntry ? (
                  <ProviderLifecycleSetupSurface
                    entry={selectedEntry}
                    environmentId={props.environmentId}
                    {...(props.reconnectAccount && selectedEntry === reconnectEntry
                      ? { signedOutAccount: props.reconnectAccount }
                      : {})}
                    onManageFallback={() => {
                      if (canManageProviderLifecycle(selectedEntry.snapshot)) {
                        setOpen(false);
                        setDialogEntry(selectedEntry);
                      } else {
                        openSettings(selectedEntry.instanceId);
                      }
                    }}
                  />
                ) : (
                  <ProviderSetupDetail
                    displayName={selectedDefinition?.label ?? gt`Provider`}
                    status={gt`Not configured`}
                    onManage={openSettings}
                  />
                )}
                {props.onContinueInNewChat ? (
                  <ModelPickerNewChatFooter
                    disabled={props.continueInNewChatDisabled ?? false}
                    onFork={() => {
                      if (props.continueInNewChatDisabled) return;
                      setOpen(false);
                      props.onContinueInNewChat?.();
                    }}
                  />
                ) : null}
              </section>
            </div>
          </PopoverPopup>
        </Popover>
      </ModelPickerOverlayContext>
      {dialogEntry ? (
        <ProviderConnectionDialog
          displayName={dialogEntry.displayName}
          environmentId={props.environmentId}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setDialogEntry(null);
          }}
          open
          provider={dialogEntry.snapshot}
        />
      ) : null}
    </OverlayScrollScope>
  );
}

/**
 * Inline setup surface used by the regular model picker after another provider
 * is already ready. Keeping this in Scient-owned code lets T3 continue to own
 * model discovery and selection while every provider remains reachable.
 */
export function ProviderLifecycleSetupSurface(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: ProviderInstanceEntry;
  readonly onManageFallback?: (() => void) | undefined;
  readonly signedOutAccount?: ProviderConnectionAccount | undefined;
}) {
  const navigate = useNavigate();
  const messages = useMessages();
  if (supportsAssistedProviderSetupSurface(props.entry.driverKind, "composer")) {
    return (
      <AssistedProviderSetupHost
        displayName={props.entry.displayName}
        environmentId={props.environmentId}
        key={props.entry.instanceId}
        provider={props.entry.snapshot}
        signedOutAccount={props.signedOutAccount}
        surface="composer"
      />
    );
  }
  return (
    <ProviderSetupDetail
      displayName={props.entry.displayName}
      status={providerOnboardingStatusLabel(props.entry, messages)}
      onManage={props.onManageFallback ?? (() => void navigate({ to: "/settings/providers" }))}
    />
  );
}

function RailButton(props: {
  readonly active: boolean;
  readonly icon: (typeof DRIVER_OPTIONS)[number]["icon"];
  readonly label: string;
  readonly onClick: () => void;
}) {
  const Icon = props.icon;
  return (
    <ScientTooltip content={props.label}>
      <button
        aria-current={props.active ? "page" : undefined}
        aria-label={props.label}
        className={cn(
          "relative flex aspect-square w-full items-center justify-center rounded-md transition-colors hover:bg-foreground/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.active && "bg-background/75",
        )}
        onClick={props.onClick}
        type="button"
      >
        <Icon aria-hidden className="size-5" />
        {props.active ? (
          <span className="absolute -end-1 top-1/2 h-5 w-0.75 -translate-y-1/2 rounded-s-full bg-primary" />
        ) : null}
      </button>
    </ScientTooltip>
  );
}

function ProviderSetupDetail(props: {
  readonly displayName: string;
  readonly status: string;
  readonly onManage: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-4 text-center">
      <SettingsIcon aria-hidden className="mb-3 size-8 text-icon-muted" />
      <h2 className="font-semibold text-lg">{props.displayName}</h2>
      <p className="mt-1.5 max-w-58 text-balance text-muted-foreground text-sm leading-relaxed">
        {props.status}
      </p>
      <Button
        className="mt-4"
        onClick={props.onManage}
        size="sm"
        type="button"
        variant="ghost-primary"
      >
        <SettingsIcon aria-hidden /> <T>Open provider settings</T>
      </Button>
    </div>
  );
}
