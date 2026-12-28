import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import type { ProviderManagedRuntimeAction } from "@t3tools/contracts/providerLifecycle";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
// SCIENT-FORK:START
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  // SCIENT-FORK: null models a provider snapshot that is still loading.
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider> | null>,
  providerAuthQuery: null as unknown,
  providerAuth: null as ProviderAuthState | null,
  settings: null as unknown as UnifiedSettings,
  canManageProviders: true,
  canWriteSettings: true,
  searchTargetId: null as string | null,
  readEnvironmentIds: [] as string[],
  updateEnvironmentIds: [] as string[],
  mutationEnvironmentIds: [] as string[],
  // SCIENT-FORK: record the environment that model preference writes go to.
  modelPreferenceEnvironmentIds: [] as string[],
  refresh: vi.fn(),
  updateProvider: vi.fn(),
  uninstall: vi.fn(),
  acceptUrlAuth: vi.fn(),
  updateSettings: vi.fn(),
  updateModelPreferences: vi.fn(),
  toggleFavorite: vi.fn(),
  mutateProviderInstance: vi.fn(),
  confirm: vi.fn<() => Promise<boolean>>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  // SCIENT-FORK:START - the upstream settings snapshot coalesces a pending raw snapshot.
  const providers = Atom.make<ReadonlyArray<ServerProvider> | null>(null).pipe(Atom.keepAlive);
  const settingsProviders = Atom.make((get) => get(providers) ?? []);
  // SCIENT-FORK:END
  state.providers = providers;
  const config = Atom.make(null);
  const providerAuth = Atom.make(null);
  state.providerAuthQuery = providerAuth;
  const commandLabels = {
    refreshProviders: "refresh",
    updateProvider: "update",
    uninstallAcpRegistryManagedBinary: "uninstall",
    acceptAcpRegistryUrlAuth: "accept-url-auth",
  } as const;
  const labelled = Object.fromEntries(
    Object.entries(commandLabels).map(([key, label]) => [
      key,
      { ...actual.serverEnvironment[key as keyof typeof commandLabels], label },
    ]),
  );
  return {
    ...actual,
    // SCIENT-FORK: read the coalesced snapshot.
    providersIgnoringCheckedAtAtom: (() => settingsProviders) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      ...labelled,
      configValueAtom: (() => config) as never,
      providerAuthState: (() => providerAuth) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    ({
      refresh: state.refresh,
      update: state.updateProvider,
      uninstall: state.uninstall,
      "accept-url-auth": state.acceptUrlAuth,
    })[command.label ?? ""] ?? vi.fn()) as never,
}));
vi.mock(import("~/localApi"), async (original) => {
  const api = { dialogs: { confirm: state.confirm } };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === state.providerAuthQuery ? state.providerAuth : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((environmentId: string) => {
    state.readEnvironmentIds.push(environmentId);
    return state.settings;
  }) as never,
  useUpdateEnvironmentSettings: ((environmentId: string) => {
    state.updateEnvironmentIds.push(environmentId);
    return state.updateSettings;
  }) as never,
  // SCIENT-FORK:START - record the environment that model preference writes go to.
  useUpdateEnvironmentModelPreferences: ((environmentId: string) => {
    state.modelPreferenceEnvironmentIds.push(environmentId);
    return state.updateModelPreferences;
  }) as never,
  // SCIENT-FORK:END
  useToggleEnvironmentModelFavorite: (() => state.toggleFavorite) as never,
  usePersistEnvironmentProviderInstanceMutation: ((environmentId: string) => {
    state.mutationEnvironmentIds.push(environmentId);
    return state.mutateProviderInstance;
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const scope = (environmentId: string, requested: string) =>
    environmentId === "remote-device" &&
    (requested === "providers:manage"
      ? state.canManageProviders
      : requested === "settings:write"
        ? state.canWriteSettings
        : requested === "orchestration:read");
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
  SettingsRow: (({
    id,
    title,
    description,
    status,
    control,
    children,
  }: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    status?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <h4>{title}</h4>
      {description}
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("./UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("../ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));

// SCIENT-FORK:START - isolate lifecycle execution while exercising panel routing through DOM events.
vi.mock("../../scient/providerConnection/ProviderConnectionDialog", () => ({
  ProviderConnectionDialog: ({
    provider,
    initialRuntimeAction,
  }: {
    provider: ServerProvider;
    initialRuntimeAction?: ProviderManagedRuntimeAction;
  }) => (
    <div
      role="dialog"
      aria-label="Provider connection"
      data-instance-id={provider.instanceId}
      data-runtime-action={initialRuntimeAction ?? ""}
    />
  ),
}));
vi.mock("../../scient/providerConnection/ProviderSettingsLifecycleAction", () => ({
  ProviderSettingsLifecycleAction: ({
    displayName,
    onManage,
  }: {
    displayName: string;
    onManage: (action?: ProviderManagedRuntimeAction) => void;
  }) => (
    <div>
      <button aria-label={`Manage ${displayName}`} onClick={() => onManage()}>
        Manage
      </button>
      <button onClick={() => onManage("install")}>Request install</button>
    </div>
  ),
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { EnvironmentProviderSettings } from "./ProviderSettingsPanel";
import { toastManager } from "../ui/toast";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";

const environmentId = EnvironmentId.make("remote-device");
const codexId = ProviderInstanceId.make("codex");

function provider(): ServerProvider {
  return {
    instanceId: codexId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [{ slug: "chosen", name: "Chosen", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateCommand: "pnpm add -g @openai/codex@latest",
      canUpdate: true,
      checkedAt: "2026-07-24T12:00:00.000Z",
      message: "Update available.",
    },
  };
}

// SCIENT-FORK: null models a provider snapshot that is still loading.
const setProviders = (providers: ReadonlyArray<ServerProvider> | null) =>
  act(async () => appAtomRegistry.set(state.providers, providers));

function panel(options?: {
  readonly readOnly?: boolean;
  readonly targetInstanceId?: ProviderInstanceId;
}) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={environmentId}
          environmentLabel="Remote device"
          {...(options?.readOnly === undefined ? {} : { readOnly: options.readOnly })}
          openInstanceId={options?.targetInstanceId}
          onOpenInstance={() => undefined}
        />
      </div>
    </RegistryContext.Provider>
  );
}

// The section header and the end of the provider list both offer Add provider.

async function setup() {
  await page.viewport(1280, 900);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.canManageProviders = true;
  state.canWriteSettings = true;
  state.searchTargetId = null;
  state.providerAuth = null;
  state.readEnvironmentIds = [];
  state.updateEnvironmentIds = [];
  state.mutationEnvironmentIds = [];
  state.modelPreferenceEnvironmentIds = []; // SCIENT-FORK
  state.updateSettings.mockReset();
  state.updateModelPreferences.mockReset().mockResolvedValue(true);
  state.toggleFavorite.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.confirm.mockReset().mockResolvedValue(false);
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateProvider.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.acceptUrlAuth.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  await setProviders([]);
}

describe("Scient provider settings", () => {
  it("offers to clear a saved native sign-in without announcing it as verified", async () => {
    await setup();
    using notify = vi.spyOn(toastManager, "add").mockReturnValue("test");
    const instanceId = ProviderInstanceId.make("muse");
    state.providerAuth = {
      instanceId,
      phase: "verifying",
      accountVerified: false,
      flowId: "native",
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [],
    };
    const account = () => (
      <ProviderAuthenticationSection
        environmentId={environmentId}
        environmentLabel="Remote device"
        instanceId={instanceId}
        provider={{
          ...provider(),
          driver: ProviderDriverKind.make("muse"),
          instanceId,
          auth: { status: "unknown", canLogout: true },
          setup: { canAuthenticate: true, canInstall: false },
        }}
        readOnly={false}
      />
    );
    await using screen = await render(account());
    state.providerAuth = {
      ...state.providerAuth,
      phase: "succeeded",
      message: "Muse saved your sign-in.",
    };
    await screen.rerender(account());
    expect(screen.container.textContent).toContain("Muse saved your sign-in.");
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
    await userEvent.click(page.getByRole("button", { name: "Manage account" }));
    await expect.element(page.getByRole("menuitem", { name: "Sign out" })).toBeEnabled();
  });

  // regression: b96d7d6a43 fix(alignment): preserve catalog identity and refresh seam witnesses
  it("saves only the person's switches for curated pi models on their owning environment", async () => {
    await setup();
    // pi, omp and scient share one curated-default branch (resolveProviderModelPreferences).
    const driver = ProviderDriverKind.make("pi");
    const instanceId = ProviderInstanceId.make("pi");
    const curatedHidden = ["anthropic/claude-haiku-4-5", "openai-codex/gpt-6-sol"];
    const models = [
      "anthropic/claude-haiku-4-5",
      "anthropic/claude-opus-5-5",
      "openai-codex/gpt-6-sol",
      "openai-codex/gpt-6.1-sol",
    ].map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {},
      hiddenByDefault: curatedHidden.includes(slug),
    }));
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: { [instanceId]: { driver, enabled: true } },
      providerModelPreferences: {},
    };
    await setProviders([{ ...provider(), instanceId, driver, models }]);
    await using screen = await render(panel({ targetInstanceId: instanceId }));
    const expectShown = (hidden: ReadonlyArray<string>) => {
      for (const model of models)
        expect(
          page
            .getByRole("switch", { name: `Show ${model.name} in the model picker` })
            .element()
            .getAttribute("aria-checked"),
        ).toBe(String(!hidden.includes(model.slug)));
    };
    expectShown(curatedHidden);
    for (const model of ["anthropic/claude-haiku-4-5", "anthropic/claude-opus-5-5"])
      await userEvent.click(
        page.getByRole("switch", { name: `Show ${model} in the model picker` }),
      );
    const changes = state.updateModelPreferences.mock.calls.flatMap(
      ([patch]) => patch.setModelsHidden ?? [],
    );
    // An older server seeds an absent record from the complete list the person sees.
    const initialPreferences = {
      hiddenModels: curatedHidden,
      modelOrder: models.map((model) => model.slug),
    };
    expect(changes).toEqual([
      {
        provider: instanceId,
        model: "anthropic/claude-haiku-4-5",
        hidden: false,
        initialPreferences,
      },
      {
        provider: instanceId,
        model: "anthropic/claude-opus-5-5",
        hidden: true,
        initialPreferences,
      },
    ]);
    expect(new Set(state.modelPreferenceEnvironmentIds)).toEqual(new Set([environmentId]));
    expect(state.updateSettings).not.toHaveBeenCalled();
    const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      setModelsHidden: changes,
    }).providerModelPreferences;
    expect(saved?.[instanceId]).toEqual({
      hiddenModels: ["anthropic/claude-opus-5-5"],
      modelOrder: [],
      shownModels: ["anthropic/claude-haiku-4-5"],
    });
    state.settings = { ...state.settings, providerModelPreferences: saved ?? {} };
    await screen.rerender(panel({ targetInstanceId: instanceId }));
    expectShown(["anthropic/claude-opus-5-5", "openai-codex/gpt-6-sol"]);
  });
});
