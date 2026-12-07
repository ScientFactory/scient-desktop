import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  // SCIENT-FORK:START
  DEFAULT_SERVER_SETTINGS,
  type ProviderManagedRuntimeAction,
  // SCIENT-FORK:END
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { AsyncResult, type Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
// SCIENT-FORK:START
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
// SCIENT-FORK:END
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
// SCIENT-FORK:END

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { providerManualRefreshStampAtom } from "../../state/server";
import { EnvironmentProviderSettings } from "./ProviderSettingsPanel";

const environmentId = EnvironmentId.make("remote-device");
const codexId = ProviderInstanceId.make("codex");
const customId = ProviderInstanceId.make("codex_work");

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
          {...(options?.targetInstanceId === undefined
            ? {}
            : { targetInstanceId: options.targetInstanceId })}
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
  state.updateModelPreferences.mockReset();
  state.toggleFavorite.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.confirm.mockReset().mockResolvedValue(false);
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateProvider.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.acceptUrlAuth.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  await setProviders([]);
}

describe("EnvironmentProviderSettings routing", () => {
  it("does not substitute another account when the requested instance was removed", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: customId }));
    await expect
      .element(page.getByText("This provider instance is no longer available on this device."))
      .toBeVisible();
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("updates one provider instance without sending a stale whole map", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("switch", { name: "Enable Work" }).first());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false, displayName: "Work" },
      },
      {},
    );
  });

  it("routes explicit ACP browser authentication consent to the selected environment", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
    const action = {
      elicitationId: "google-login-1",
      url: "https://accounts.google.com/login",
      message: "Continue with Google",
    };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: { agentId: "antigravity" },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        auth: { status: "unauthenticated", action },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    const link = page.getByRole("link", { name: "Continue authentication" });
    link.element().addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);

    expect(state.acceptUrlAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, elicitationId: action.elicitationId },
    });
  });

  it("lets a signed-out managed Codex account switch to the existing CLI", async () => {
    await setup();
    const codex = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "managed" },
        },
      },
    };
    state.providerAuth = {
      instanceId: codexId,
      phase: "idle",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [{ id: "chatgpt-profile:work", name: "Work", description: null, type: "agent" }],
    };
    await setProviders([
      {
        ...provider(),
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: true },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    // SCIENT-FORK: Scient opens on Models; Codex setup sits under the Configuration tab.
    await userEvent.click(page.getByRole("button", { name: "Configuration" }));
    await expect.element(page.getByRole("button", { name: "Reconnect account" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Use existing CLI" }).element());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: codexId,
        instance: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "existing" },
        },
      },
      {},
    );
  });
});

// SCIENT-FORK:START - preserve default inventory, preference writes, selection and lifecycle intents.
describe("Scient provider settings", () => {
  // regression: b96d7d6a43 fix(alignment): preserve catalog identity and refresh seam witnesses
  it.each(
    // pi, omp and scient share one catalog-default branch (resolveProviderModelPreferences).
    ["missing", "empty"].map((preferences) => ({ driver: "pi", preferences })),
  )(
    "saves $driver visibility on its owning environment with $preferences preferences",
    async ({ driver, preferences }) => {
      await setup();
      const instanceId = ProviderInstanceId.make(driver);
      const models = [
        "anthropic/claude-haiku-4-5",
        "anthropic/claude-opus-5-5",
        "google-antigravity/claude-opus-4-5",
        "google-antigravity/claude-opus-4-6",
        "google-antigravity/gemini-3.8-flash",
        "google-antigravity/gemini-3.1-pro",
      ].map((slug) => ({ slug, name: slug, isCustom: false, capabilities: {} }));
      const curatedHidden = [
        "anthropic/claude-haiku-4-5",
        "google-antigravity/claude-opus-4-5",
        "google-antigravity/claude-opus-4-6",
        "google-antigravity/gemini-3.8-flash",
        "google-antigravity/gemini-3.1-pro",
      ];
      const initialPreferences =
        preferences === "empty" ? { [instanceId]: { hiddenModels: [], modelOrder: [] } } : {};
      state.settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make(driver), enabled: true },
        },
        providerModelPreferences: initialPreferences,
      };
      await setProviders([
        { ...provider(), instanceId, driver: ProviderDriverKind.make(driver), models },
      ]);
      await using screen = await render(panel({ targetInstanceId: instanceId }));
      const hiddenModels = preferences === "missing" ? curatedHidden : [];
      const modelOrder = models.map((model) => model.slug);
      for (const model of models) {
        const toggle = page
          .getByRole("switch", { name: `Show ${model.name} in the model picker` })
          .element();
        expect(toggle.getAttribute("aria-checked")).toBe(
          String(!hiddenModels.includes(model.slug)),
        );
      }
      const nextHidden = preferences === "missing" ? [] : ["anthropic/claude-opus-5-5"];
      if (preferences === "missing") {
        for (const model of curatedHidden)
          await userEvent.click(
            page.getByRole("switch", { name: `Show ${model} in the model picker` }),
          );
      } else {
        await userEvent.click(
          page.getByRole("switch", { name: "Show anthropic/claude-opus-5-5 in the model picker" }),
        );
      }
      const changes = state.updateModelPreferences.mock.calls.flatMap(
        ([patch]) => patch.setModelsHidden ?? [],
      );
      expect(changes).toEqual(
        (preferences === "missing" ? curatedHidden : nextHidden).map((model) => ({
          provider: instanceId,
          model,
          hidden: nextHidden.includes(model),
          initialPreferences: { hiddenModels, modelOrder },
        })),
      );
      expect(new Set(state.modelPreferenceEnvironmentIds)).toEqual(new Set([environmentId]));
      expect(state.updateSettings).not.toHaveBeenCalled();
      const saved = applyServerSettingsPatch(
        { ...DEFAULT_SERVER_SETTINGS, providerModelPreferences: initialPreferences },
        { setModelsHidden: changes },
      ).providerModelPreferences;
      expect(saved?.[instanceId]).toEqual({
        hiddenModels: nextHidden,
        modelOrder: preferences === "missing" ? modelOrder : [],
      });
      state.settings = { ...state.settings, providerModelPreferences: saved ?? {} };
      await screen.rerender(panel({ targetInstanceId: instanceId }));
      for (const model of models)
        expect(
          page
            .getByRole("switch", { name: `Show ${model.name} in the model picker` })
            .element()
            .getAttribute("aria-checked"),
        ).toBe(String(!nextHidden.includes(model.slug)));
    },
  );
});
// SCIENT-FORK:END
describe("EnvironmentProviderSettings instance removal", () => {
  it("deletes a custom instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: customId }));
    const remove = page.getByRole("button", { name: `Delete instance ${customId}` });
    await userEvent.click(remove);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: customId,
      }),
    );
  });
  it("records the latest server checkedAt on refresh completion after a concurrent provider push", async () => {
    await setup();
    const initial = provider();
    await setProviders([initial]);
    let resolveRefresh!: (value: AsyncResult.AsyncResult<undefined>) => void;
    state.refresh.mockImplementationOnce(
      () =>
        new Promise<AsyncResult.AsyncResult<undefined>>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("button", { name: /Refresh provider status/ }));
    expect(state.refresh).toHaveBeenCalledTimes(1);

    // A concurrent provider push advances checkedAt before the refresh RPC resolves.
    const concurrentCheckedAt = "2026-07-24T12:01:00.000Z";
    await setProviders([{ ...initial, checkedAt: concurrentCheckedAt }]);

    await act(async () => {
      resolveRefresh(AsyncResult.success(undefined));
    });

    await expect
      .poll(
        () => appAtomRegistry.get(providerManualRefreshStampAtom(environmentId))?.serverCheckedAt,
      )
      .toBe(concurrentCheckedAt);
  });
});
