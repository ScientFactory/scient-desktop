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
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import { AsyncResult, type Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
// SCIENT-FORK:START
import { DRIVER_OPTIONS } from "./providerDriverMeta";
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
import { providerClients } from "./providerDriverMeta";
import { ProviderSettingsForm } from "./ProviderSettingsForm";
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

// SCIENT-FORK:START - helpers for the Scient cases below.
const button = (name: string) => page.getByRole("button", { name, exact: true });
// The section header and the end of the provider list both offer Add provider.
const addProvider = () => page.getByRole("button", { name: "Add provider" }).first();
const select = (name: string) => button(`Select ${name}`);
// SCIENT-FORK:END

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
  // SCIENT-FORK:START - untouched slots are visible without enabling or configuring them.
  // regression: ca83f106e8 fix(settings): retain unconfigured built-in provider rows
  it.each(["loading", "empty", "partial"])(
    "shows built-in default slots with fresh settings and %s provider snapshots without writes",
    async (snapshot) => {
      await setup();
      state.settings = { ...DEFAULT_UNIFIED_SETTINGS, providerInstances: {} };
      await setProviders(
        snapshot === "loading" ? null : snapshot === "partial" ? [provider()] : [],
      );
      await using screen = await render(panel());
      const expected = DRIVER_OPTIONS.filter((option) => option.hasDefaultInstance !== false);
      expect(
        [...screen.container.querySelectorAll('button[aria-label^="Select "]')].map((element) =>
          element.getAttribute("aria-label"),
        ),
      ).toEqual(expected.map((option) => `Select ${option.label}`));
      for (const driver of ["cursor", "grok", "pi", "opencode", "muse"]) {
        const option = DRIVER_OPTIONS.find((option) => option.value === driver)!;
        expect(
          screen.container
            .querySelector(`[role="switch"][aria-label="Enable ${option.label}"]`)
            ?.getAttribute("aria-checked"),
        ).toBe("false");
      }
      expect(state.settings.providerInstances).toEqual({});
      expect(state.mutateProviderInstance).not.toHaveBeenCalled();
      expect(state.updateSettings).not.toHaveBeenCalled();
      expect(state.updateProvider).not.toHaveBeenCalled();
    },
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START restored-sole-guards - upstream's snap dropped these; mutating the
  // refresh input, update instance and favorite instance left every other test green.

  // regression: 133f57a832 test(web): provider, usage and relationship tests run in a real browser (#20914) (sole guard)
  const refreshButton = () => page.getByRole("button", { name: /^Refresh provider status/ });
  it("routes refresh and provider update commands to the selected environment", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel());

    await userEvent.click(refreshButton());
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId,
      input: { refreshModels: true, refreshManagedRuntimeCatalog: true, reloadSecrets: true },
    });

    await userEvent.click(page.getByRole("button", { name: /view details/ }).last());
    await userEvent.click(button("Update now"));
    expect(state.updateProvider).toHaveBeenCalledWith({
      environmentId,
      input: { provider: ProviderDriverKind.make("codex"), instanceId: codexId },
    });
  });
  // regression: 133f57a832 test(web): provider, usage and relationship tests run in a real browser (#20914) (sole guard)
  it("saves model favorites and visibility on the selected environment", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    await userEvent.click(button("Add Chosen to favorites"));
    expect(state.toggleFavorite).toHaveBeenCalledExactlyOnceWith(codexId, "chosen");

    await userEvent.click(page.getByRole("switch", { name: "Show Chosen in the model picker" }));
    expect(state.updateModelPreferences).toHaveBeenCalledExactlyOnceWith({
      setModelsHidden: [
        {
          provider: codexId,
          model: "chosen",
          hidden: true,
          initialPreferences: { hiddenModels: [], modelOrder: [] },
        },
      ],
    });
    expect(state.updateSettings).not.toHaveBeenCalled();
  });
  // SCIENT-FORK:END restored-sole-guards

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

  it.each([false, true])(
    "builds a custom model save on the last one before its config echo (replied %s)",
    async (replied) => {
      await setup();
      const first = { slug: "model-a", name: "Original A" };
      const second = { slug: "model-b", name: "Original B" };
      const stored = (customModels: ReadonlyArray<{ slug: string; name: string }>) => ({
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [customId]: { driver: ProviderDriverKind.make("codex"), config: { customModels } },
        },
      });
      state.settings = stored([first, second]);
      const replies: Array<() => void> = [];
      state.mutateProviderInstance.mockImplementation(
        () => new Promise((resolve) => replies.push(() => resolve(AsyncResult.success({})))),
      );
      await using screen = await render(panel({ targetInstanceId: customId }));
      const rename = async (slug: string, name: string) => {
        await userEvent.click(screen.getByRole("button", { name: `Edit ${slug}`, exact: true }));
        await userEvent.fill(
          screen.getByRole("textbox", { name: "Display name", exact: true }),
          name,
        );
        await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
      };

      await rename("model-a", "Entered A");
      if (replied) await act(() => replies[0]!());
      await rename("model-b", "Entered B");

      expect(state.mutateProviderInstance.mock.calls[1]?.[0]).toEqual({
        operation: "upsert",
        instanceId: customId,
        instance: {
          driver: ProviderDriverKind.make("codex"),
          config: {
            customModels: [
              { ...first, name: "Entered A" },
              { ...second, name: "Entered B" },
            ],
          },
        },
      });

      // The first save's echo lands after both replied, ahead of the second's.
      await act(() => replies.forEach((reply) => reply()));
      state.settings = stored([{ ...first, name: "Entered A" }, second]);
      await screen.rerender(panel({ targetInstanceId: customId }));
      await rename("model-a", "Again A");
      expect(state.mutateProviderInstance.mock.calls[2]?.[0].instance.config.customModels).toEqual([
        { ...first, name: "Again A" },
        { ...second, name: "Entered B" },
      ]);
    },
  );

  it("preserves a failed model draft for retry without including it in another edit", async () => {
    await setup();
    const first = { slug: "model-a", name: "Original A" };
    const second = { slug: "model-b", name: "Original B" };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          config: { customModels: [first, second] },
        },
      },
    };
    state.mutateProviderInstance
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Save failed"))))
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Still offline"))));
    await using screen = await render(panel({ targetInstanceId: customId }));
    await screen.getByRole("button", { name: "Edit model-a", exact: true }).click();
    const displayName = screen.getByRole("textbox", { name: "Display name", exact: true });
    await userEvent.fill(displayName, "Entered A");
    const save = screen.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await expect.element(save).toBeEnabled();
    await expect.element(displayName).toHaveValue("Entered A");
    await save.click();
    await expect.element(save).toBeEnabled();
    expect(state.mutateProviderInstance.mock.calls[1]?.[0].instance.config.customModels).toEqual([
      { ...first, name: "Entered A" },
      second,
    ]);
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await screen.getByRole("button", { name: "Edit model-b", exact: true }).click();
    await userEvent.fill(displayName, "Entered B");
    await save.click();
    await expect.element(displayName).not.toBeInTheDocument();
    expect(state.mutateProviderInstance.mock.calls[2]?.[0].instance.config.customModels).toEqual([
      first,
      { ...second, name: "Entered B" },
    ]);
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

describe("EnvironmentProviderSettings provider list", () => {
  it("selects a provider when its row is clicked near the edge", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel());
    const select = page.getByRole("button", { name: "Select Claude" });
    await expect.element(select).toHaveAttribute("aria-pressed", "false");
    const row = page.elementLocator(select.element().closest('[data-slot="settings-row"]')!);

    await userEvent.click(row, { position: { x: 3, y: 3 } });

    await expect.element(select).toHaveAttribute("aria-pressed", "true");
  });
});

// SCIENT-FORK:START - preserve default inventory, preference writes, selection and lifecycle intents.
const antigravityId = ProviderInstanceId.make("antigravity");
function missingAntigravityProvider(): ServerProvider {
  return {
    ...provider(),
    instanceId: antigravityId,
    driver: ProviderDriverKind.make("antigravity"),
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown", required: true },
    connection: {
      methods: ["antigravity_google"],
      canDisconnect: false,
      operation: null,
      runtime: {
        source: "missing",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: ["install"],
        managedVersion: null,
        previousManagedVersion: null,
        operation: null,
        message: "Scient can install Antigravity.",
      },
    },
  };
}

describe("Scient provider settings", () => {
  it("renders default rows in canonical order with custom instances grouped after their driver", async () => {
    await setup();
    const scientId = ProviderInstanceId.make("scient_research");
    const acpId = ProviderInstanceId.make("acpRegistry_devin");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [scientId]: {
          driver: ProviderDriverKind.make("scient"),
          enabled: true,
          displayName: "Research",
        },
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
        [acpId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          displayName: "Devin",
          config: { agentId: "devin" },
        },
      },
    };
    await using screen = await render(panel());
    expect(
      [...screen.container.querySelectorAll('button[aria-label^="Select "]')].map((element) =>
        element.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Select Scient",
      "Select Research",
      "Select Codex",
      "Select Work",
      "Select Claude",
      "Select Antigravity",
      "Select OpenCode",
      "Select Droid",
      "Select Pi",
      "Select Oh My Pi",
      "Select Cursor",
      "Select Grok",
      "Select fx",
      "Select Kiro",
      "Select Devin",
      "Select Muse Code",
    ]);
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.updateSettings).not.toHaveBeenCalled();
    expect(state.updateProvider).not.toHaveBeenCalled();
  });

  // regression: 89974f96b6 fix(alignment): preserve Scient provider and lifecycle behavior
  it("renders Add provider choices in canonical order without changing settings", async () => {
    await setup();
    await using _screen = await render(panel());
    await userEvent.click(addProvider());
    const choices = [...document.querySelectorAll('[role="radio"]')].filter(
      (element) =>
        element.getAttribute("aria-disabled") !== "true" && !element.hasAttribute("disabled"),
    );
    expect(choices.map((element) => element.querySelector(".font-medium")?.textContent)).toEqual(
      DRIVER_OPTIONS.filter(
        (option) => option.value !== "acpRegistry" && option.clientDefinition.featured !== false,
      ).map((option) => option.label),
    );
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.updateSettings).not.toHaveBeenCalled();
    expect(state.updateProvider).not.toHaveBeenCalled();
  });

  it("keeps explicitly configured provider slots visible when disabled", async () => {
    await setup();
    const drivers = [
      "codex",
      "claudeAgent",
      "antigravity",
      "scient",
      "cursor",
      "grok",
      "droid",
      "pi",
      "omp",
      "opencode",
    ];
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: Object.fromEntries(
        drivers.map((driver) => [
          driver,
          { driver: ProviderDriverKind.make(driver), enabled: false },
        ]),
      ),
    };
    await setProviders([
      {
        ...provider(),
        instanceId: ProviderInstanceId.make("cursor"),
        driver: ProviderDriverKind.make("cursor"),
        enabled: false,
      },
    ]);
    await using _screen = await render(panel());
    for (const driver of drivers) {
      const option = DRIVER_OPTIONS.find((option) => option.value === driver)!;
      await expect.element(select(option.label)).toBeVisible();
    }
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("opens and enables an explicitly disabled instance through its exact environment", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("droid");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("droid"), enabled: false },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    await userEvent.click(select("Droid"));
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("switch", { name: "Enable Droid", exact: true }));
    expect(state.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith(
      {
        operation: "upsert",
        instanceId,
        instance: { driver: ProviderDriverKind.make("droid"), enabled: true },
      },
      {},
    );
    expect(new Set(state.mutationEnvironmentIds)).toEqual(new Set([environmentId]));
  });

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

  it("saves model order on the owning environment with the initial catalog preferences", async () => {
    await setup();
    await setProviders([
      {
        ...provider(),
        models: [
          { slug: "chosen", name: "Chosen", isCustom: false, capabilities: null },
          { slug: "second", name: "Second", isCustom: false, capabilities: null },
        ],
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    await userEvent.click(button("Move Chosen down"));
    expect(state.updateModelPreferences).toHaveBeenCalledExactlyOnceWith({
      setProviderModelOrder: {
        provider: codexId,
        modelOrder: ["second", "chosen"],
        initialPreferences: { hiddenModels: [], modelOrder: [] },
      },
    });
    expect(new Set(state.modelPreferenceEnvironmentIds)).toEqual(new Set([environmentId]));
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  // regression: 4f8a2ef99e fix(providers): install and update directly with quiet settings progress
  it.each([undefined, "install"] as const)(
    "opens a missing provider with only the requested action (%s)",
    async (action) => {
      await setup();
      await setProviders([missingAntigravityProvider()]);
      await using _screen = await render(panel({ targetInstanceId: antigravityId }));
      await userEvent.click(select("Antigravity"));
      await userEvent.click(action ? button("Request install") : button("Manage Antigravity"));
      const dialog = page.getByRole("dialog", { name: "Provider connection" }).element();
      expect(dialog.getAttribute("data-instance-id")).toBe(antigravityId);
      expect(dialog.getAttribute("data-runtime-action")).toBe(action ?? "");
    },
  );

  // regression: 173a24544e fix(web): make provider rows fully selectable
  it("selects another provider during an update and retains it across status refreshes", async () => {
    await setup();
    let finishUpdate!: () => void;
    state.updateProvider.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishUpdate = () => resolve(AsyncResult.success(undefined));
        }),
    );
    await setProviders([provider(), missingAntigravityProvider()]);
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [antigravityId]: { driver: ProviderDriverKind.make("antigravity"), enabled: false },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    // SCIENT-FORK:START — the Status row offers the update inline.
    await userEvent.click(button("Update now"));
    // SCIENT-FORK:END
    await userEvent.click(select("Antigravity"));
    for (const status of ["warning", "ready"] as const) {
      await setProviders([{ ...provider(), status }, missingAntigravityProvider()]);
      expect(select("Antigravity").element().getAttribute("aria-pressed")).toBe("true");
    }
    await act(async () => finishUpdate());
    expect(select("Antigravity").element().getAttribute("aria-pressed")).toBe("true");
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  // regression: a382619321 fix(settings): follow deep links without resetting page state
  it("follows changed deep links without remounting and retains manual picks on refresh", async () => {
    await setup();
    await setProviders([provider(), missingAntigravityProvider()]);
    await using screen = await render(panel({ targetInstanceId: codexId }));
    expect(select("Codex").element().getAttribute("aria-pressed")).toBe("true");
    await screen.rerender(panel({ targetInstanceId: antigravityId }));
    expect(select("Antigravity").element().getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(select("Codex"));
    await setProviders([
      { ...provider(), checkedAt: "2026-10-19T00:00:00.000Z" },
      missingAntigravityProvider(),
    ]);
    expect(select("Codex").element().getAttribute("aria-pressed")).toBe("true");
    await screen.rerender(panel({ targetInstanceId: codexId }));
    expect(select("Codex").element().getAttribute("aria-pressed")).toBe("true");
  });
});
// SCIENT-FORK:END
describe("EnvironmentProviderSettings account email", () => {
  it("keeps the real email until the hide blur finishes", async () => {
    await setup();
    const email = "developer@example.com";
    await setProviders([{ ...provider(), auth: { status: "authenticated", email } }]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    const toggle = page.getByRole("button", { name: "Toggle account email visibility" });
    const button = toggle.element() as HTMLButtonElement;

    // SCIENT-FORK: Scient's provider card shows the account email revealed by default.
    await expect.element(toggle).toHaveTextContent(email);

    await act(() => button.click());
    const blur = button
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition && animation.transitionProperty === "filter",
      )!;
    blur.pause();
    expect(button.textContent).toBe(email);

    await act(() => blur.finish());
    await expect.element(toggle).not.toHaveTextContent(email);
  });
});

describe("EnvironmentProviderSettings instance removal", () => {
  it("resets a configured default instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          config: { binaryPath: "/opt/codex/bin/codex" },
        },
      },
    };
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    const reset = page.getByRole("button", { name: "Reset Codex provider settings to default" });
    await userEvent.click(reset);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(reset);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: codexId,
      }),
    );
  });

  it("warns that resetting an enabled default-off provider turns it off", async () => {
    await setup();
    // SCIENT-FORK: Antigravity is on by default in Scient; Cursor is off by default in both.
    const cursorId = ProviderInstanceId.make("cursor");
    const cursor = ProviderDriverKind.make("cursor");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [cursorId]: {
          driver: cursor,
          enabled: true,
          config: { binaryPath: "/opt/cursor/bin/agent" },
        },
      },
    };
    await setProviders([{ ...provider(), instanceId: cursorId, driver: cursor }]);
    await using _screen = await render(panel({ targetInstanceId: cursorId }));
    await userEvent.click(page.getByRole("button", { name: /^Reset .* provider settings/ }));

    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining("It will also be turned off."),
      {
        variant: "destructive",
      },
    );
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  });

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
});

describe("EnvironmentProviderSettings health check interval", () => {
  it("commits interval drafts on blur and Enter and allows retrying rejected edits", async () => {
    await setup();
    await using _screen = await render(panel());
    const input = page.getByRole("textbox", { name: "Provider health check interval in seconds" });

    await userEvent.type(input, "{ArrowUp}{ArrowDown}");
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([330, 300]);
    state.updateSettings.mockClear();

    // Replacing 300 with 120 passes through 30, 3, an empty field, 1 and 12.
    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}120");
    await expect.element(input).toHaveValue("120");
    expect(state.updateSettings).not.toHaveBeenCalled();

    await userEvent.tab();
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([120]);

    await act(() => state.updateSettings.mock.calls.at(-1)?.[1]?.onFailed?.());
    await expect.element(input).toHaveValue("300");
    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}120");
    // An Enter that confirms an IME candidate must not commit.
    for (const composition of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ]) {
      await act(() =>
        input.element().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ...composition,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    }
    expect(state.updateSettings).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveFocus();
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([120, 120]);

    const rejectPrevious = state.updateSettings.mock.calls.at(-1)?.[1]?.onFailed;
    await userEvent.type(input, "{ArrowUp}");
    await act(() => rejectPrevious?.());
    await expect.element(input).toHaveValue("150");
  });

  it("restores the saved interval when a cleared field loses focus", async () => {
    await setup();
    await using _screen = await render(panel());
    const input = page.getByRole("textbox", { name: "Provider health check interval in seconds" });

    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}");
    await userEvent.tab();

    await expect.element(input).toHaveValue("300");
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("shows an inline Update now button in the provider status section when a CLI update is available", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    const updateButton = page.getByRole("button", { name: "Update now" });
    await expect.element(updateButton).toBeVisible();
    await userEvent.click(updateButton);

    expect(state.updateProvider).toHaveBeenCalledTimes(1);
  });
});

describe("ProviderSettingsForm", () => {
  it("clears a rejected text draft when the persisted value changes", async () => {
    const claude = providerClients.get(ProviderDriverKind.make("claudeAgent"))!;
    const onChange = vi.fn();
    const form = (value: unknown) => (
      <ProviderSettingsForm
        definition={claude}
        value={value}
        idPrefix="provider-instance-claudeAgent"
        variant="settings"
        onChange={onChange}
      />
    );

    await using screen = await render(form({ autoCompactWindow: "300000" }));
    const input = screen.getByRole("textbox", { name: "Auto-compact after" });
    const error = screen.getByText("Enter a valid value. It was not saved.");

    await userEvent.fill(input, "50000");
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    await expect.element(input).toHaveValue("50000");
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
    await expect.element(error).toBeVisible();

    // External reset/update clears the stale rejected draft and error.
    await screen.rerender(form(undefined));
    await expect.element(input).toHaveValue("");
    await expect.element(input).not.toHaveAttribute("aria-invalid");
    await expect.element(error).not.toBeInTheDocument();

    // Returning to the earlier persisted value does not resurrect the old error.
    await screen.rerender(form({ autoCompactWindow: "300000" }));
    await expect.element(input).toHaveValue("300000");
    await expect.element(input).not.toHaveAttribute("aria-invalid");
    await expect.element(error).not.toBeInTheDocument();
  });
});
