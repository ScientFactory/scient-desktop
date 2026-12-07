import appCss from "../../index.css?inline";
import {
  ConnectorId,
  type ConnectorSummary,
  type ConnectorTestResult,
  type DiscoverCatalog,
  type McpServers,
  type DiscoverEntry,
  type DiscoverPage as DiscoverPageResult,
  ExtensionsError,
  type ExtensionsInventory,
  type ExtensionPluginContents,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ScientPluginSummary,
  type ServerProvider,
  ServerSettingsError,
  type ProviderStoreEntry,
  type ProviderRuntimeSummary,
  type WhatsAppStatus,
} from "@t3tools/contracts";
import type * as AtomReact from "@effect/atom-react";
import type * as TanStackRouter from "@tanstack/react-router";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { AtomRegistry } from "effect/reactivity";
import { cloneElement, type ReactElement, useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fakeTimers,
  render as renderScreen,
  stubGlobal,
  type Screen,
} from "../../../test/render";
import { page, userEvent } from "vite-plus/test/browser";

// The Add-account dialog opens sites in Scient's browser; these tests never do.
vi.mock("../accounts/useAccountBrowser", () => ({ useAccountBrowser: () => async () => false }));
vi.mock("../accounts/useScratchThread", () => ({ useScratchThread: () => async () => null }));
vi.mock("../skills/composerSkills", () => ({ useTryComposerSkill: () => undefined }));
vi.mock("./connectorAgentChat", () => ({
  useConnectorAgentChat: () => undefined,
  MAKE_CONNECTOR_PROMPT: "",
  fixConnectorPrompt: () => "",
  improveConnectorPrompt: () => "",
  makeFromEntryPrompt: () => "",
}));
vi.mock("../accounts/useSignIn", () => ({ useSignIn: () => async () => false }));
vi.mock("../skills/skillAgentChat", () => ({
  useSkillAgentChat: () => undefined,
  finishSkillPrompt: () => "",
  improveSkillPrompt: () => "",
  fixSkillPrompt: () => "",
}));
vi.mock("../../components/ChatMarkdown", () => ({
  default: ({ text }: { text: string }) => <div>{text}</div>,
}));

const state = vi.hoisted(() => ({
  sharedServers: null as McpServers | null,
  refusesStaleServers: true,
  lockedSettings: [] as ReadonlyArray<string>,
  primaryEnvironmentId: "local" as string | null,
  /** The environment the settings scope picker selected; undefined means no scope. */
  scopeEnvironmentId: undefined as string | null | undefined,
  httpBaseUrls: {} as Record<string, string>,
  canWrite: true,
  canRead: true,
  refreshInventory: vi.fn(),
  publishRevision: (_environmentId: string, _revision: number) => {},
  providersByEnvironment: {} as Record<string, ServerProvider[]>,
  inventory: null as ExtensionsInventory | null,
  whatsApp: null as WhatsAppStatus | null,
  catalog: null as DiscoverCatalog | null,
  catalogError: null as string | null,
  discoverPages: {} as Record<string, DiscoverPageResult>,
  /** A discover query still waiting, or failed with this message; keyed like `discoverPages`. */
  discoverOutcomes: {} as Record<string, "pending" | { readonly error: string }>,
  /** `extensions.discover.entry` answers by name; catalog entries answer too. */
  entries: {} as Record<string, DiscoverEntry>,
  storePages: {} as Record<
    string,
    { entries: ProviderStoreEntry[]; total: number; nextCursor?: string }
  >,
  storeEntry: null as ProviderStoreEntry | null,
  /** The store-entry query's failure, when it fails. */
  storeEntryError: null as string | null,
  /** The destination grants `providers:manage`. */
  canManageProviders: true,
  contentApps: undefined as ExtensionPluginContents["apps"] | undefined,
  queryTargets: [] as unknown[],
  projects: [] as Array<{
    environmentId: string;
    id: string;
    title: string;
    workspaceRoot?: string;
    isScratch?: true;
  }>,
  projectsKnown: true,
  registry: null as AtomRegistry.AtomRegistry | null,
  hash: "",
  navigate: vi.fn(),
  commands: {
    settingsUpdate: vi.fn(),
    gatewaySignOut: vi.fn(),
    add: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    undo: vi.fn(),
    export: vi.fn(),
    test: vi.fn(),
    startSignIn: vi.fn(),
    install: vi.fn(),
    pluginRemove: vi.fn(),
    pluginEnabled: vi.fn(),
    providerAct: vi.fn(),
    planRuntime: vi.fn(),
    startRuntime: vi.fn(),
  },
  confirm: vi.fn(),
  openExternal: vi.fn(),
  toast: vi.fn(),
  /**
   * The app compiles components with memoization, so a child whose props are
   * unchanged only re-renders through a subscription. Mocked hooks subscribe
   * here; `render()` notifies them.
   */
  version: 0,
  listeners: new Set<() => void>(),
}));

function useStateVersion() {
  return useSyncExternalStore(
    (listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    () => state.version,
  );
}

vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof AtomReact>();
  const { some, none } = await import("effect/Option");
  return {
    ...actual,
    useAtomValue: (atom: unknown) => {
      useStateVersion();
      if (typeof atom === "string") return state.providersByEnvironment[atom] ?? [];
      if (typeof atom === "object" && atom !== null && "shellOf" in atom) {
        return { status: "live", snapshot: state.projectsKnown ? some({}) : none() };
      }
      return actual.useAtomValue(atom as Parameters<typeof actual.useAtomValue>[0]);
    },
  };
});
vi.mock("../../state/shell", () => ({
  environmentShell: { stateValueAtom: (environmentId: string) => ({ shellOf: environmentId }) },
  shellEnvironment: { openInEditor: "open-in-editor" },
}));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const { promiseCommandRun } = await import("../../../test/promiseCommandRun");
  const permission = Atom.make(true);
  const canManage = Atom.make(true);
  const cannotManage = Atom.make(false);
  const manageProviders = () => (state.canManageProviders ? canManage : cannotManage);
  return {
    providersIgnoringCheckedAtAtom: (environmentId: string) => environmentId,
    serverEnvironment: {
      updateSettings: { name: "settingsUpdate" },
      mcpGatewaySignOut: { name: "gatewaySignOut" },
      refreshProviders: {
        permissionAtom: () => permission,
        // Commands run as Effects; the fakes below answer with a Promise of the settled result.
        run: promiseCommandRun((...args: unknown[]) => state.refreshInventory(...args)),
      },
      planProviderRuntime: { name: "planRuntime", permissionAtom: () => manageProviders() },
      startProviderRuntime: { name: "startRuntime", permissionAtom: () => manageProviders() },
    },
  };
});
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => state.primaryEnvironmentId,
  usePrimaryEnvironment: () => null,
  useEnvironment: () => {
    useStateVersion();
    return state.sharedServers === null
      ? null
      : {
          connection: { phase: "connected" },
          serverConfig: {
            mcpServersExpected: state.refusesStaleServers,
            managedPolicy: { organization: "Example Corp", lockedSettings: state.lockedSettings },
            settings: { mcpServers: state.sharedServers },
          },
        };
  },
  useEnvironmentHttpBaseUrl: (environmentId: string | null) =>
    environmentId === null ? null : (state.httpBaseUrls[environmentId] ?? null),
}));
vi.mock("../../components/settings/SettingsScopeContext", () => ({
  useOptionalSettingsScope: () => {
    useStateVersion();
    return state.scopeEnvironmentId === undefined
      ? null
      : {
          environment:
            state.scopeEnvironmentId === null ? null : { environmentId: state.scopeEnvironmentId },
        };
  },
}));
vi.mock("../../components/settings/SettingsScopeSentence", () => ({
  SettingsScopeSentence: () => null,
}));
vi.mock("../../hooks/useSettings", () => ({
  PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE: "",
  usePrimarySettingsAvailable: () => true,
  useClientSettings: () => [],
}));
vi.mock("../../components/settings/scopedSettings", () => ({
  isProjectScopedSettingKey: () => false,
  listProjectOverrides: () => [],
  scopedSettingsAreMixed: () => false,
  scopedSettingsSource: () => null,
}));
vi.mock("../../components/settings/useScopedSettings", () => ({
  useClearProjectOverrides: () => () => undefined,
  useClearScopedSettings: () => () => undefined,
}));
vi.mock("../../components/settings/SettingInheritance", () => ({
  SettingInheritance: () => null,
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => state.projects,
  useServerConfigs: () => new Map(),
}));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../analytics/client", () => ({ useScientAnalyticsView: () => {} }));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: (_environmentId: string, scope: string) => {
    useStateVersion();
    if (scope === "providers:manage") return state.canManageProviders;
    return scope === "settings:write" ? state.canWrite : state.canRead;
  },
  useEnvironmentsWithScope: () => new Set(),
}));
vi.mock("../../state/query", async () => {
  const { ExtensionsError: NotFound } = await import("@t3tools/contracts");
  const CauseModule = await import("effect/Cause");
  return {
    useEnvironmentSubscription: (atom: unknown) => {
      useStateVersion();
      return { data: atom === null ? null : state.whatsApp, error: null };
    },
    formatEnvironmentQueryError: (cause: Cause.Cause<unknown>) => {
      const error = CauseModule.squash(cause);
      return error instanceof Error ? error.message : "The environment request failed.";
    },
    useEnvironmentQuery: (
      atom: { kind: string; environmentId: string; input?: Record<string, unknown> } | null,
    ) => {
      useStateVersion();
      if (atom === null) return { data: null, error: null, failure: null, isPending: false };
      state.queryTargets.push(atom);
      if (atom.kind === "plugin-keys")
        return {
          data: {
            status: "ready",
            keys: [],
            accounts: [],
            writable: true,
            requirementsKnown: true,
          },
          error: null,
        };
      if (atom.kind === "contents") {
        const plugin = state.inventory?.plugins.find(
          (item) => item.pluginId === atom.input?.pluginId,
        );
        return {
          data: {
            apps: state.contentApps ?? state.storeEntry?.apps ?? [],
            mcpServers: [],
            skills: (plugin?.components.filter((item) => item.type === "skill") ?? []).map(
              (skill) => ({
                id: skill.name,
                name: skill.name,
                description: skill.detail ?? "",
                enabled: true,
                documentAvailable: true,
              }),
            ),
            commands: [],
            agents: [],
          },
          error: null,
        };
      }
      if (atom.kind === "skill-document")
        return { data: { instructions: "Skill instructions" }, error: null };
      if (atom.kind === "store-entry")
        return state.storeEntryError === null
          ? { data: state.storeEntry, error: null }
          : { data: null, error: state.storeEntryError };
      if (atom.kind === "store")
        return {
          data: state.storePages[String(atom.input?.instanceId)] ?? { entries: [], total: 0 },
          error: null,
        };
      if (atom.kind === "inventory") return { data: state.inventory, error: null };
      if (atom.kind === "catalog") return { data: state.catalog, error: state.catalogError };
      if (atom.kind === "entry") {
        const name = String(atom.input?.name);
        const found =
          state.entries[name] ??
          state.catalog?.sections
            .flatMap((section) => section.entries)
            .find((candidate) => candidate.name === name);
        return found
          ? { data: found, error: null, failure: null, isPending: false }
          : {
              data: null,
              error: `No server named ${name}.`,
              failure: new NotFound({ reason: "not-found", message: `No server named ${name}.` }),
              isPending: false,
            };
      }
      const key = JSON.stringify(atom.input ?? {});
      const outcome = state.discoverOutcomes[key];
      if (outcome === "pending") return { data: null, error: null, isPending: true };
      if (outcome) return { data: null, error: outcome.error, isPending: false };
      return {
        data: state.discoverPages[key] ?? { entries: [], fetchedAt: "2026-10-21T00:00:00.000Z" },
        error: null,
        isPending: false,
      };
    },
  };
});
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: unknown) => value }));
vi.mock("./extensionsState", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const changes = Atom.family((_environmentId: string) =>
    Atom.make<import("effect/reactivity").AsyncResult.AsyncResult<{ revision: number }>>(
      AsyncResult.initial(),
    ),
  );
  state.publishRevision = (environmentId, revision) => {
    state.registry?.set(changes(environmentId), AsyncResult.success({ revision }));
  };
  const idle = { busy: null, error: null, blockedSignInUrl: null, signInStartedAt: null };
  const storeAtom = Atom.family((key: string) =>
    Object.assign(
      Atom.make(() => {
        const target = JSON.parse(key);
        return target.kind === "store"
          ? AsyncResult.success(
              state.storePages[String(target.input.instanceId)] ?? { entries: [], total: 0 },
            )
          : null;
      }),
      JSON.parse(key),
    ),
  );
  return {
    extensionsBrandIcon: () => null,
    extensionsPluginKeys: (input: { environmentId: string; input: Record<string, unknown> }) => ({
      kind: "plugin-keys",
      ...input,
    }),
    bindPluginKey: { permissionAtom: () => Atom.make(true) },
    unbindPluginKey: {},
    extensionsPluginContents: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: Record<string, unknown>;
    }) => storeAtom(JSON.stringify({ kind: "contents", environmentId, input })),
    extensionsSkillDocument: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: Record<string, unknown>;
    }) => storeAtom(JSON.stringify({ kind: "skill-document", environmentId, input })),
    extensionsChanges: ({ environmentId }: { environmentId: string }) => changes(environmentId),
    extensionsInventory: ({ environmentId }: { environmentId: string }) => ({
      kind: "inventory",
      environmentId,
    }),
    extensionsDiscoverCatalog: ({ environmentId }: { environmentId: string }) => ({
      kind: "catalog",
      environmentId,
    }),
    extensionsDiscoverEntry: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: Record<string, unknown>;
    }) => ({ kind: "entry", environmentId, input }),
    extensionsDiscoverPage: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: Record<string, unknown>;
    }) => ({ kind: "discover", environmentId, input }),
    extensionsProviderStorePage: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: Record<string, unknown>;
    }) => storeAtom(JSON.stringify({ kind: "store", environmentId, input })),
    extensionsProviderStoreEntry: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: Record<string, unknown>;
    }) => storeAtom(JSON.stringify({ kind: "store-entry", environmentId, input })),
    // Real atoms: each test renders into its own registry, so nothing leaks between tests.
    extensionItemOperation: Atom.family((_key: string) => Atom.make(idle).pipe(Atom.keepAlive)),
    extensionItemOperationKey: (environmentId: string, item: string) =>
      JSON.stringify([environmentId, item]),
    addConnector: "add",
    updateConnector: "update",
    removeConnector: "remove",
    undoConnector: "undo",
    exportConnector: "export",
    testConnector: "test",
    inspectLocalBundle: "inspect",
    listImportableConnectors: "importable",
    startConnectorSignIn: "startSignIn",
    installScientPlugin: "install",
    removeScientPlugin: "pluginRemove",
    setScientPluginEnabled: "pluginEnabled",
    actOnProviderPlugin: { name: "providerAct", permissionAtom: () => Atom.make(true) },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: keyof typeof state.commands | { name: keyof typeof state.commands }) =>
    state.commands[typeof command === "string" ? command : command.name],
}));
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({
    dialogs: { confirm: state.confirm },
    shell: { openExternal: state.openExternal },
  }),
  ensureLocalApi: () => ({
    dialogs: { confirm: state.confirm },
    shell: { openExternal: state.openExternal },
  }),
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: state.toast } }));
/** `to` with its params filled in, as the router would build the address. */
function hrefOf(to: string, params: Record<string, string> = {}) {
  return to
    .replace(/\$([A-Za-z]+)/g, (_match, key: string) => encodeURIComponent(params[key] ?? ""))
    .replace(/\/\$$/, `/${params._splat ?? ""}`);
}
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof TanStackRouter>()),
  Link: ({
    to,
    params,
    search: _search,
    children,
    ...props
  }: {
    to: string;
    params?: Record<string, string>;
    search?: unknown;
    children?: React.ReactNode;
  }) => (
    <a href={hrefOf(to, params)} {...props}>
      {children}
    </a>
  ),
  Navigate: ({ to, hash }: { to: string; hash?: string }) => (
    <span data-navigate={to} data-hash={hash} />
  ),
  useNavigate: () => state.navigate,
  useRouter: () => ({ history: { push: (href: string) => state.navigate({ href }) } }),
  useLocation: ({ select }: { select: (location: unknown) => unknown }) => {
    useStateVersion();
    return select({
      pathname: "/settings/extensions",
      href: "/settings/extensions",
      hash: state.hash,
      state: {},
    });
  },
}));
vi.mock("../../components/chat/providerIconUtils", () => ({
  AVAILABLE_PROVIDER_OPTIONS: [
    { value: "codex", label: "Codex" },
    { value: "claudeAgent", label: "Claude" },
  ],
}));
// Provider logos pull in every provider package; a marker keeps what the page passes visible.
vi.mock("../../components/chat/ProviderInstanceIcon", () => ({
  ProviderInstanceIcon: ({
    displayName,
    statusDotClassName,
  }: {
    displayName: string;
    statusDotClassName?: string;
  }) => (
    <span data-provider-icon={displayName}>
      {statusDotClassName ? <span data-status-dot={statusDotClassName} /> : null}
    </span>
  ),
}));
vi.mock("../../components/settings/settingsSearch", () => ({
  searchableSetting: (id: string) => ({ id, title: id }),
}));
// Menus render inline so their items are plain buttons in the row.
vi.mock("../../components/ui/menu", () => ({
  // Other modules in the page's import graph name these; they render nothing here.
  ...Object.fromEntries(
    [
      "MenuGroup",
      "MenuGroupLabel",
      "MenuItemLabel",
      "MenuCheckboxItem",
      "MenuRadioGroup",
      "MenuRadioItem",
      "MenuRadioItemIndicator",
      "MenuShortcut",
      "MenuSub",
      "MenuSubTrigger",
      "MenuSubPopup",
      "DropdownMenu",
      "DropdownMenuTrigger",
      "DropdownMenuContent",
      "DropdownMenuGroup",
      "DropdownMenuItem",
      "DropdownMenuCheckboxItem",
      "DropdownMenuRadioGroup",
      "DropdownMenuRadioItem",
      "DropdownMenuLabel",
      "DropdownMenuSeparator",
      "DropdownMenuShortcut",
      "DropdownMenuSub",
      "DropdownMenuSubTrigger",
      "DropdownMenuSubContent",
    ].map((name) => [name, () => null]),
  ),
  Menu: ({ children }: { children: React.ReactNode }) => <div data-menu="">{children}</div>,
  MenuTrigger: ({ render, children }: { render: ReactElement; children: React.ReactNode }) =>
    cloneElement(render, {}, children),
  MenuPopup: ({ children }: { children: React.ReactNode }) => <div role="menu">{children}</div>,
  MenuItem: ({
    children,
    disabled,
    onClick,
  }: {
    children: React.ReactNode;
    disabled?: boolean;
    onClick?: () => void;
  }) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  MenuSeparator: () => <hr />,
}));
vi.mock("../../components/ui/switch", () => ({
  Switch: ({
    checked,
    disabled,
    onCheckedChange,
    ...props
  }: {
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
  }) => (
    <button
      {...props}
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
    />
  ),
}));

import { AllServersPage, CategoryPage, DiscoverPage } from "./DiscoverPages";
import {
  ConnectorDetailPage,
  PluginDetailPage,
  ProviderPluginDetailPage,
  ServerDetailPage,
} from "./ExtensionDetailPages";
import { ProviderStoreDetailPage, ProviderStorePage } from "./ProviderStorePages";
import { InstalledPage } from "./InstalledPage";
import { AccountServiceDetailPage } from "./AccountServicePages";
import { forgetListPage } from "./ExtensionsPage";
import { WORKS_WITH_OPEN_DELAY_MS } from "./WorksWith";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claude");
const pi = ProviderInstanceId.make("pi");
const LINEAR = ConnectorId.make("con_linear0001");

function provider(
  instanceId: ProviderInstanceId,
  driver: string,
  extra: Partial<ServerProvider>,
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-21T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...extra,
  };
}

function connector(id: string, patch: Partial<ConnectorSummary> = {}): ConnectorSummary {
  return {
    connectorId: ConnectorId.make(`con_${id}`),
    serverName: id,
    displayName: id,
    url: `https://${id}.example.com/mcp`,
    source: { type: "url" },
    auth: { type: "oauth", usesOwnClient: false },
    status: "connected",
    authRevision: 0,
    enabled: true,
    availability: { type: "all-projects" },
    createdAt: "2026-10-21T00:00:00.000Z",
    updatedAt: "2026-10-21T00:00:00.000Z",
    ...patch,
  };
}

function entry(name: string, patch: Partial<DiscoverEntry> = {}): DiscoverEntry {
  return {
    name,
    version: "1.0.0",
    remotes: [
      { type: "streamable-http", url: `https://${name}.example.com/mcp`, requiresInput: false },
    ],
    installable: true,
    categories: ["most-used"],
    ...patch,
  };
}

function plugin(id: string, patch: Partial<ScientPluginSummary> = {}): ScientPluginSummary {
  return {
    pluginId: id,
    version: "1.0.0",
    displayName: id,
    description: `${id} description`,
    publisher: "Scient",
    origin: "built-in",
    components: [],
    enabled: true,
    canSetEnabled: false,
    canRemove: false,
    connectorIds: [],
    ...patch,
  };
}

function inventory(patch: Partial<ExtensionsInventory> = {}): ExtensionsInventory {
  return {
    revision: 1,
    connectors: [connector("linear0001", { displayName: "Linear" })],
    providerSupport: [
      {
        providerInstanceId: codex,
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex",
        status: "supported",
      },
      {
        providerInstanceId: claude,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
        status: "supported",
      },
      {
        providerInstanceId: pi,
        driver: ProviderDriverKind.make("pi"),
        displayName: "Pi",
        status: "unsupported",
        reason: "Pi cannot reach remote MCP servers.",
      },
    ],
    plugins: [plugin("sources", { displayName: "Sources", description: "Find papers and notes" })],
    diagnostics: [],
    ...patch,
  };
}

const catalog: DiscoverCatalog = {
  fetchedAt: "2026-10-21T00:00:00.000Z",
  sections: [
    {
      category: "most-used",
      title: "Popular",
      total: 3,
      entries: [
        entry("app.linear/linear", {
          title: "Linear",
          tagline: "Issues and projects",
          iconUrl: "data:image/png;base64,iVBORw0KGgo=",
          installedConnectorId: LINEAR,
        }),
        entry("io.notion/notion", { title: "Notion", tagline: "Notes and docs" }),
        entry("io.github.acme/local", {
          title: "Local tool",
          tagline: "Runs on your computer",
          remotes: [],
          installable: false,
          unsupportedReason: "Runs locally, not supported.",
        }),
      ],
    },
  ],
};

const buttonIn = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label") === label,
  ) ?? null;
/** The agent card a + opens; every agent starts chosen. */
const agentCard = (name: string) =>
  vi.waitFor(() => {
    const card = document.querySelector(`[aria-label="Add ${name} for"]`);
    if (card === null) throw new Error(`No agent card for ${name}`);
    return card;
  });
/** Clicks +, then Add in the agent card, for every agent. */
const addThroughCard = async (button: HTMLButtonElement | null, name: string) => {
  await userEvent.click(button!);
  await userEvent.click(buttonIn(await agentCard(name), "Add")!);
};
const linkIn = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll("a")].find((item) => item.textContent === text) ?? null;

const extensionsError = (message: string) => ({
  _tag: "Failure" as const,
  cause: Cause.fail(new ExtensionsError({ reason: "provider-rejected", message })),
});

function setup() {
  state.primaryEnvironmentId = "local";
  state.scopeEnvironmentId = undefined;
  state.httpBaseUrls = { local: "http://127.0.0.1:3773/" };
  state.sharedServers = null;
  state.refusesStaleServers = true;
  state.lockedSettings = [];
  state.canWrite = true;
  state.canRead = true;
  state.refreshInventory
    .mockReset()
    .mockImplementation((_registry, target: { environmentId: string }) =>
      Promise.resolve({
        _tag: "Success",
        value: { providers: state.providersByEnvironment[target.environmentId] ?? [] },
      }),
    );
  state.projects = [];
  // Item pages go back to the list last shown; each test starts with none, as a new window does.
  forgetListPage();
  state.providersByEnvironment = {
    local: [
      provider(codex, "codex", {
        plugins: Array.from({ length: 7 }, (_, index) => ({
          id: `plugin-${index + 1}`,
          name: `Codex plugin ${index + 1}`,
          source: "remote" as const,
          enabled: true,
          canUninstall: index === 0,
        })),
        mcpServers: [{ name: "github", status: "needs-auth", canStartSignIn: true }],
      }),
      provider(claude, "claudeAgent", {
        plugins: [{ id: "superpowers", name: "superpowers", source: "local", enabled: true }],
      }),
    ],
  };
  state.inventory = inventory();
  state.whatsApp = null;
  state.catalog = catalog;
  state.catalogError = null;
  state.discoverPages = {};
  state.discoverOutcomes = {};
  state.entries = {};
  state.projectsKnown = true;
  state.registry = AtomRegistry.make();
  state.queryTargets = [];
  state.storeEntry = null;
  state.storeEntryError = null;
  state.canManageProviders = true;
  state.storePages = {};
  state.contentApps = undefined;
  state.hash = "";
  state.navigate.mockReset();
  for (const command of Object.values(state.commands)) command.mockReset();
  state.confirm.mockReset();
  state.openExternal.mockReset();
  state.toast.mockReset();
  const stack = new AsyncDisposableStack();
  const registry = state.registry;
  stack.defer(() => registry.dispose());
  const host = document.createElement("div");
  let screen: Screen | undefined;
  return {
    container: host,
    async render(element: ReactElement) {
      await act(async () => {
        state.version += 1;
        for (const listener of state.listeners) listener();
        const ui = <RegistryContext value={registry}>{element}</RegistryContext>;
        if (screen) await screen.rerender(ui);
        // Routing is mocked to inspect hrefs and navigation commands without changing pages.
        else screen = stack.use(await renderScreen(ui, { container: host, router: false }));
      });
    },
    async reset() {
      await screen?.[Symbol.asyncDispose]();
      screen = undefined;
      forgetListPage();
    },
    rowNames(scope: ParentNode = host) {
      return [...scope.querySelectorAll<HTMLElement>("[data-extension-row]")].map(
        (item) => item.dataset.extensionRow,
      );
    },
    row(name: string) {
      return host.querySelector<HTMLElement>(`[data-extension-row="${name}"]`)!;
    },
    section(label: string) {
      return host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
    },
    header: () => host.querySelector("header")!,
    headerButtons: () =>
      [...host.querySelector("header")!.querySelectorAll("button")].map(
        (item) => item.getAttribute("aria-label") ?? item.textContent,
      ),
    aboutTerms: () =>
      [...host.querySelector('[aria-label="About"]')!.querySelectorAll("dt")].map(
        (item) => item.textContent,
      ),
    aboutValue: (label: string) =>
      [...host.querySelector('[aria-label="About"]')!.querySelectorAll("dt")].find(
        (item) => item.textContent === label,
      )?.nextElementSibling?.textContent,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

/** The table's "Show all N" toggle, or null when everything already shows. */
function showAllIn(section: Element | null): HTMLButtonElement | null {
  return (
    [...(section?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) =>
      /^Show all \d+$/.test(button.textContent ?? ""),
    ) ?? null
  );
}

describe("Discover", () => {
  it("shows each catalog section with a link to its category, built-ins and Browse all", async () => {
    await using fixture = setup();
    await fixture.render(<DiscoverPage />);
    const popular = fixture.section("Popular");
    expect(linkIn(fixture.container, "Popular")?.getAttribute("href")).toBe(
      "/settings/extensions/category/most-used",
    );
    // Most used leads with the account services, then the catalog's picks.
    expect(fixture.rowNames(popular)).toEqual([
      "Gmail",
      "Google Calendar",
      "Google Drive",
      "Outlook Email",
      "Outlook Calendar",
      "Microsoft Teams",
      "iMessage",
      "Telegram",
      "WhatsApp",
      "Figma",
      "Zotero",
      "Linear",
      "Notion",
      "Local tool",
    ]);
    expect(fixture.rowNames(fixture.section("Built into Scient"))).toEqual(["Sources"]);
    expect(linkIn(fixture.container, "Browse all MCP servers")?.getAttribute("href")).toBe(
      "/settings/extensions/all",
    );
    expect(linkIn(fixture.row("Notion"), "Notion")?.getAttribute("href")).toBe(
      "/settings/extensions/item/server/io.notion/notion",
    );
    expect(linkIn(fixture.row("Linear"), "Linear")?.getAttribute("href")).toBe(
      "/settings/extensions/item/connector/con_linear0001",
    );
    expect(fixture.row("Notion").textContent).toContain("Notes and docs");
  });

  it("opens WhatsApp's device setup from both Discover lists without agent routes", async () => {
    await using fixture = setup();
    state.whatsApp = {
      state: { _tag: "Unlinked" },
      deviceName: "My Computer",
      platformSupported: true,
    };
    const detailPath = "/settings/extensions/item/account/whatsapp";
    await fixture.render(<DiscoverPage />);
    expect(linkIn(fixture.row("WhatsApp"), "WhatsApp")?.getAttribute("href")).toBe(detailPath);

    await fixture.render(<CategoryPage category="communication" />);
    expect(linkIn(fixture.row("WhatsApp"), "WhatsApp")?.getAttribute("href")).toBe(detailPath);

    await fixture.render(<AccountServiceDetailPage serviceId="whatsapp" />);
    await expect.element(page.getByRole("button", { name: "Link", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Your agents" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: /^WhatsApp Business/ }))
      .toHaveAttribute("href", "/settings/extensions/item/server/scient.curated/whatsapp-business");
  });

  it("ends each field section on a full row, at most four rows, and leaves the rest to its page", async () => {
    await using fixture = setup();
    const field = (
      category: "data" | "papers" | "communication",
      title: string,
      count: number,
    ) => ({
      category,
      title,
      total: count,
      entries: Array.from({ length: count }, (_, index) =>
        entry(`io.example/${category}-${index + 1}`, {
          title: `${title} ${index + 1}`,
          categories: [category],
        }),
      ),
    });
    state.catalog = {
      ...catalog,
      sections: [
        ...catalog.sections,
        field("data", "Data", 5),
        field("papers", "Papers", 6),
        field("communication", "Chat", 3),
      ],
    };
    await fixture.render(<DiscoverPage />);
    // Five picks and no account services: the fifth waits on the category page.
    expect(fixture.rowNames(fixture.section("Data"))).toEqual([
      "Data 1",
      "Data 2",
      "Data 3",
      "Data 4",
    ]);
    // Papers' account services lead; with six picks after them, four rows hold eight.
    const papers = fixture.rowNames(fixture.section("Papers"));
    expect(papers).toHaveLength(8);
    expect(papers).toContain("Zotero");
    expect(papers.slice(-5)).toEqual(["Papers 1", "Papers 2", "Papers 3", "Papers 4", "Papers 5"]);
    // Telegram leaves the chat preview to its first pick; it stays on the page and in Most used.
    const chat = fixture.rowNames(fixture.section("Chat"));
    expect(chat).toHaveLength(8);
    expect(chat).not.toContain("Telegram");
    expect(chat.at(-1)).toBe("Chat 1");
    // Most used still shows every item.
    expect(fixture.rowNames(fixture.section("Popular"))).toEqual(
      expect.arrayContaining(["Telegram", "Local tool"]),
    );
  });

  it("offers + for servers not added and ⋯ for added ones", async () => {
    await using fixture = setup();
    await fixture.render(<DiscoverPage />);
    expect(buttonIn(fixture.row("Linear"), "More for Linear")).not.toBeNull();
    expect(buttonIn(fixture.row("Linear"), "Add Linear")).toBeNull();
    expect(buttonIn(fixture.row("Notion"), "Add Notion")).not.toBeNull();
    expect(buttonIn(fixture.row("Notion"), "More for Notion")).toBeNull();

    await userEvent.click(buttonIn(fixture.row("Local tool"), "Why Local tool can't be added")!);
    expect(state.commands.add).not.toHaveBeenCalled();
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/settings/extensions/item/server/$",
      params: { _splat: "io.github.acme/local" },
    });
  });

  it("asks which agents get a server, adds it for those, and adds at once with one agent", async () => {
    await using fixture = setup();
    state.commands.add.mockResolvedValue({
      _tag: "Success",
      value: { connector: connector("notion0001", { displayName: "Notion" }), nextStep: "ready" },
    });
    await fixture.render(<DiscoverPage />);
    await userEvent.click(buttonIn(fixture.row("Notion"), "Add Notion")!);
    const card = await agentCard("Notion");
    expect([...card.querySelectorAll("label")].map((label) => label.textContent)).toEqual([
      "Codex",
      "Claude",
    ]);
    await userEvent.click(page.getByRole("checkbox").nth(1));
    await userEvent.click(buttonIn(card, "Add")!);
    expect(state.commands.add).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: expect.objectContaining({ displayName: "Notion", agents: [codex] }),
    });

    // With one agent that takes connectors there is nothing to choose.
    state.providersByEnvironment = { local: [state.providersByEnvironment.local![0]!] };
    state.inventory = {
      ...inventory(),
      providerSupport: inventory().providerSupport.filter(
        (entry) => entry.providerInstanceId === codex,
      ),
    };
    state.commands.add.mockClear();
    await fixture.render(<DiscoverPage />);
    await userEvent.click(buttonIn(fixture.row("Notion"), "Add Notion")!);
    expect(document.querySelector('[aria-label="Add Notion for"]')).toBeNull();
    expect(state.commands.add).toHaveBeenCalledOnce();
    expect(state.commands.add.mock.calls[0]![0].input).not.toHaveProperty("agents");
  });

  it("adds with + and opens sign-in when the server asks for it", async () => {
    await using fixture = setup();
    const reserved = { opener: {}, location: { href: "" }, close: vi.fn(), closed: false };
    using _window = stubGlobal(
      "open",
      vi.fn(() => reserved),
    );
    state.commands.add.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        connector: connector("notion0001", { displayName: "Notion", status: "needs-auth" }),
        nextStep: "sign-in-required",
      },
    });
    state.commands.startSignIn.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        authorizationUrl: "https://auth.notion.so/authorize",
        expiresAt: "2026-10-21T00:10:00.000Z",
      },
    });
    await fixture.render(<DiscoverPage />);
    await addThroughCard(buttonIn(fixture.row("Notion"), "Add Notion"), "Notion");
    expect(state.commands.add).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: {
        target: {
          type: "registry",
          name: "io.notion/notion",
          version: "1.0.0",
          url: "https://io.notion/notion.example.com/mcp",
        },
        displayName: "Notion",
      },
    });
    expect(state.commands.startSignIn).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: {
        connectorId: ConnectorId.make("con_notion0001"),
        callbackOrigin: "http://127.0.0.1:3773",
      },
    });
    expect(reserved.location.href).toBe("https://auth.notion.so/authorize");
  });

  it("keeps a deferred sign-in's fallback link once the added connector replaces the row", async () => {
    await using fixture = setup();
    // The browser refuses the sign-in window.
    using _window = stubGlobal(
      "open",
      vi.fn(() => null),
    );
    const notion = connector("notion0001", { displayName: "Notion", status: "needs-auth" });
    state.commands.add.mockResolvedValueOnce({
      _tag: "Success",
      value: { connector: notion, nextStep: "sign-in-required" },
    });
    const signIn = Promise.withResolvers<unknown>();
    state.commands.startSignIn.mockReturnValueOnce(signIn.promise);
    await fixture.render(<DiscoverPage />);
    await addThroughCard(buttonIn(fixture.row("Notion"), "Add Notion"), "Notion");
    await act(async () => undefined);
    expect(state.commands.startSignIn).toHaveBeenCalledOnce();

    // The server publishes the new connector while its sign-in is still opening.
    state.inventory = inventory({
      connectors: [connector("linear0001", { displayName: "Linear" }), notion],
    });
    const [popular] = catalog.sections;
    state.catalog = {
      ...catalog,
      sections: [
        {
          ...popular!,
          entries: popular!.entries.map((item) =>
            item.name === "io.notion/notion"
              ? { ...item, installedConnectorId: notion.connectorId }
              : item,
          ),
        },
      ],
    };
    await fixture.render(<DiscoverPage />);
    expect(buttonIn(fixture.row("Notion"), "More for Notion")).not.toBeNull();
    expect(fixture.row("Notion").querySelector("[data-extension-status]")?.textContent).toBe(
      "Opening sign-in…",
    );

    await act(async () =>
      signIn.resolve({
        _tag: "Success",
        value: {
          authorizationUrl: "https://auth.notion.so/authorize",
          expiresAt: "2026-10-21T00:10:00.000Z",
        },
      }),
    );
    expect(linkIn(fixture.row("Notion"), "Open sign-in page")?.getAttribute("href")).toBe(
      "https://auth.notion.so/authorize",
    );
    expect(fixture.row("Notion").querySelector("[data-extension-status]")?.textContent).toBe(
      "Needs sign-in",
    );

    await fixture.render(<ConnectorDetailPage connectorId="con_notion0001" />);
    expect(linkIn(fixture.section("Connection"), "Open sign-in page")?.getAttribute("href")).toBe(
      "https://auth.notion.so/authorize",
    );
  });

  it("draws a neutral tile for an icon that is not an allowed inline image", async () => {
    await using fixture = setup();
    const [popular] = catalog.sections;
    state.catalog = {
      ...catalog,
      sections: [
        {
          ...popular!,
          entries: [
            entry("io.example/odd", {
              title: "Odd",
              iconUrl: "data:constructor;base64,bm90IGFuIGltYWdl",
            }),
            entry("io.example/fine", {
              title: "Fine",
              iconUrl: "data:image/png;base64,iVBORw0KGgo=",
            }),
          ],
        },
      ],
    };
    await fixture.render(<DiscoverPage />);
    expect(fixture.row("Odd").querySelector("img")).toBeNull();
    expect(fixture.row("Odd").querySelector('[data-extension-icon="glyph"]')).not.toBeNull();
    expect(fixture.row("Fine").querySelector('[data-extension-icon="image"] img')).not.toBeNull();
  });

  it("shows a failed add on its row", async () => {
    await using fixture = setup();
    state.commands.add.mockResolvedValueOnce(extensionsError("The server did not answer."));
    await fixture.render(<DiscoverPage />);
    await addThroughCard(buttonIn(fixture.row("Notion"), "Add Notion"), "Notion");
    expect(fixture.row("Notion").querySelector('[role="alert"]')?.textContent).toBe(
      "The server did not answer.",
    );
  });

  it("mixes installed, built-in, curated and registry matches in one grid, each once", async () => {
    await using fixture = setup();
    state.inventory = inventory({
      connectors: [
        connector("linear0001", { displayName: "Linear" }),
        connector("teamnotes1", { displayName: "Team notes" }),
      ],
    });
    const curatedKey = JSON.stringify({ scope: "curated", query: "note" });
    const notion = entry("io.notion/notion", { title: "Notion" });
    const notes = entry("io.github.x/notes", { title: "Notes server", categories: [] });
    state.discoverPages = {
      [curatedKey]: { fetchedAt: "2026-10-21T00:00:00.000Z", entries: [notion] },
      // The registry lists catalog servers too, in catalog shape.
      [JSON.stringify({ scope: "registry", query: "note" })]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [notion, notes],
        nextCursor: "page-2",
      },
      [JSON.stringify({ scope: "registry", query: "note", cursor: "page-2" })]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [
          notion,
          notes,
          entry("io.github.y/notebook", { title: "Notebook", categories: [] }),
        ],
      },
    };
    // Until the catalog answers, the registry's rows wait: any could repeat it.
    state.discoverOutcomes = { [curatedKey]: "pending" };
    await fixture.render(<DiscoverPage />);
    await userEvent.type(
      fixture.container.querySelector<HTMLInputElement>('input[aria-label="Search plugins"]')!,
      "note",
    );
    expect(fixture.section("Popular")).toBeNull();
    expect(fixture.rowNames(fixture.section("Search results"))).toEqual(["Team notes", "Sources"]);

    state.discoverOutcomes = {};
    await fixture.render(<DiscoverPage />);
    expect(fixture.rowNames(fixture.section("Search results"))).toEqual([
      "Team notes",
      "Sources",
      "Notion",
      "Notes server",
    ]);
    expect(buttonIn(fixture.row("Team notes"), "More for Team notes")).not.toBeNull();
    expect(buttonIn(fixture.row("Notes server"), "Add Notes server")).not.toBeNull();

    // A later registry page skips what earlier rows already listed.
    await userEvent.click(buttonIn(fixture.section("Search results"), "Load more")!);
    expect(fixture.rowNames(fixture.section("Search results"))).toEqual([
      "Team notes",
      "Sources",
      "Notion",
      "Notes server",
      "Notebook",
    ]);
  });

  it("shows catalog matches at once while the registry is slow, then on failure", async () => {
    await using fixture = setup();
    const curatedKey = JSON.stringify({ scope: "curated", query: "granola" });
    const registryKey = JSON.stringify({ scope: "registry", query: "granola" });
    state.discoverPages = {
      [curatedKey]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [entry("scient.curated/granola", { title: "Granola", categories: ["files"] })],
      },
    };
    state.discoverOutcomes = { [registryKey]: "pending" };
    await fixture.render(<DiscoverPage />);
    await userEvent.type(
      fixture.container.querySelector<HTMLInputElement>('input[aria-label="Search plugins"]')!,
      "granola",
    );
    const results = () => fixture.section("Search results");
    expect(fixture.rowNames(results())).toEqual(["Granola"]);
    expect(results().querySelector('[data-discover-pending="registry"]')?.textContent).toBe(
      "Searching the MCP Registry…",
    );

    // The registry fails: the catalog row stays and one line says why.
    state.discoverOutcomes = { [registryKey]: { error: "The MCP Registry did not answer." } };
    await fixture.render(<DiscoverPage />);
    expect(fixture.rowNames(results())).toEqual(["Granola"]);
    expect(results().querySelector("[data-discover-pending]")).toBeNull();
    expect(results().querySelector('[data-discover-error="registry"]')?.textContent).toBe(
      "The MCP Registry did not answer.",
    );

    // When the registry answers, its rows follow the catalog's.
    state.discoverOutcomes = {};
    state.discoverPages = {
      ...state.discoverPages,
      [registryKey]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [entry("io.example/granola-notes", { title: "Granola notes", categories: [] })],
      },
    };
    await fixture.render(<DiscoverPage />);
    expect(fixture.rowNames(results())).toEqual(["Granola", "Granola notes"]);
    expect(results().querySelector("[data-discover-error]")).toBeNull();
  });

  it("gives each store one section with one working Show more", async () => {
    await using fixture = setup();
    const plugin = (name: string, kind: "codex" | "shared"): ProviderStoreEntry => ({
      id: name,
      name,
      displayName: name,
      marketplace: "test",
      description: "Data tools",
      kind,
      installed: false,
      includes: [],
      apps: [],
    });
    state.storePages[codex] = { entries: [plugin("Plotter", "codex")], total: 9, nextCursor: "c" };
    state.storePages[claude] = { entries: [plugin("Tables", "shared")], total: 9, nextCursor: "c" };
    await fixture.render(<CategoryPage category="data" />);
    const claudeStore = fixture.section("From Claude’s store");
    const codexStore = fixture.section("From Codex’s store");
    expect(fixture.rowNames(claudeStore)).toEqual(["Tables"]);
    expect(fixture.rowNames(codexStore)).toEqual(["Plotter"]);
    expect(claudeStore.textContent).toContain("Works with Claude and Scient Agent");
    const more = (section: Element) =>
      [...section.querySelectorAll("button")].filter(
        (button) => button.textContent === "Show more plugins",
      );
    expect(more(claudeStore)).toHaveLength(1);
    expect(more(codexStore)).toHaveLength(1);
    await userEvent.click(more(claudeStore)[0]!);
    // The next page is asked for; this fake answers with the same cursor, so nothing is left.
    await vi.waitFor(() => expect(more(fixture.section("From Claude’s store"))).toHaveLength(0));
    expect(more(fixture.section("From Codex’s store"))).toHaveLength(1);
  });

  it("lists picks and store alternatives in a category, without Registry servers", async () => {
    await using fixture = setup();
    const pick = entry("scient.curated/scite", {
      title: "Scite",
      categories: ["papers"],
      agentStores: { codex: "scite" },
    });
    state.discoverPages[JSON.stringify({ scope: "curated", category: "papers" })] = {
      entries: [pick],
      fetchedAt: "2026-10-21T00:00:00.000Z",
    };
    const plugin = (name: string): ProviderStoreEntry => ({
      id: name,
      name,
      displayName: name === "scite" ? "Scite" : "Mendeley",
      marketplace: "test",
      description: "Reference library",
      kind: "codex",
      installed: false,
      includes: [],
      apps: [],
    });
    state.storePages[codex] = { entries: [plugin("scite"), plugin("mendeley")], total: 2 };
    state.commands.providerAct.mockResolvedValue({ _tag: "Success", value: { providers: [] } });
    await fixture.render(<CategoryPage category="papers" />);
    // Scient's own services in Papers lead; the store plugins follow them.
    expect(fixture.rowNames()).toEqual(["Zotero", "Readwise", "LaTeX", "Scite", "Mendeley"]);
    // The store versions are on the item's own page, not under its row.
    expect(fixture.container.textContent).not.toContain("Also add from");
    expect(fixture.container.textContent).not.toContain("More from the MCP Registry");
    // Each store has its own section, which says the agent once; the rows just say Add.
    expect(fixture.section("From Codex’s store").textContent).toContain("Codex only");
    expect(fixture.row("Mendeley").textContent).not.toContain("Codex only");
    await userEvent.click(buttonIn(fixture.row("Mendeley"), "Add")!);
    expect(state.commands.providerAct).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: "local",
        input: { instanceId: codex, action: { type: "install", entryId: "mendeley" } },
      }),
    );
    const search = fixture.container.querySelector<HTMLInputElement>(
      'input[aria-label="Search this category"]',
    )!;
    await userEvent.fill(search, "Mendeley");
    expect(fixture.rowNames()).toEqual(["Mendeley"]);
    expect(fixture.container.textContent).toContain("No picks match this search.");
  });

  it("queries the registry for All MCP servers and the catalog for categories", async () => {
    await using fixture = setup();
    await fixture.render(<AllServersPage />);
    expect(state.queryTargets).toContainEqual({
      kind: "discover",
      environmentId: "local",
      input: { scope: "registry" },
    });
    await fixture.render(<CategoryPage category="papers" />);
    expect(state.queryTargets).toContainEqual({
      kind: "discover",
      environmentId: "local",
      input: { scope: "curated", category: "papers" },
    });
  });

  it("lists every registry result on All MCP servers, catalog servers included", async () => {
    await using fixture = setup();
    const granola = entry("scient.curated/granola", {
      title: "Granola",
      tagline: "Meeting notes",
      categories: ["files"],
    });
    state.discoverPages = {
      [JSON.stringify({ scope: "registry" })]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [entry("io.example/alpha", { title: "Alpha", categories: [] }), granola],
      },
      [JSON.stringify({ scope: "registry", query: "granola" })]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [granola],
      },
    };
    await fixture.render(<AllServersPage />);
    const all = () => fixture.section("All MCP servers");
    expect(fixture.rowNames(all())).toEqual(["Alpha", "Granola"]);
    expect(fixture.row("Granola").textContent).toContain("Meeting notes");
    await userEvent.type(
      fixture.container.querySelector<HTMLInputElement>('input[aria-label="Search MCP servers"]')!,
      "granola",
    );
    expect(fixture.rowNames(all())).toEqual(["Granola"]);
    // This page never asks the catalog: the registry's list is complete here.
    expect(JSON.stringify(state.queryTargets)).not.toContain('"scope":"curated"');
  });

  it("forwards an Installed search result to the Installed page", async () => {
    await using fixture = setup();
    state.hash = "#extensions-connected-services";
    await fixture.render(<DiscoverPage />);
    const redirect = fixture.container.querySelector<HTMLElement>("[data-navigate]");
    expect(redirect?.dataset.navigate).toBe("/settings/extensions/installed");
    expect(redirect?.dataset.hash).toBe("extensions-connected-services");
  });

  it("opens a category with the picks Discover had, and its items go back to it", async () => {
    await using fixture = setup();
    state.discoverOutcomes = {
      [JSON.stringify({ scope: "curated", category: "most-used" })]: "pending",
    };
    await fixture.render(<CategoryPage category="most-used" />);
    expect(fixture.rowNames(fixture.section("Scient’s picks")).slice(-3)).toEqual([
      "Linear",
      "Notion",
      "Local tool",
    ]);
    expect(fixture.container.textContent).not.toContain("Loading picks…");

    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(linkIn(fixture.container, "Installed")).toBeNull();
    await userEvent.click(buttonIn(fixture.container, "Popular")!);
    expect(state.navigate).toHaveBeenLastCalledWith({ href: "/settings/extensions" });
  });

  it("lists a category with a way back, and rejects unknown categories", async () => {
    await using fixture = setup();
    state.discoverPages = {
      [JSON.stringify({ scope: "curated", category: "most-used" })]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [entry("io.notion/notion", { title: "Notion" })],
        nextCursor: "page-2",
      },
    };
    await fixture.render(<CategoryPage category="most-used" />);
    expect(linkIn(fixture.container, "Discover")?.getAttribute("href")).toBe(
      "/settings/extensions",
    );
    // The account services lead Most used, then the curated picks.
    expect(fixture.rowNames(fixture.section("Scient’s picks"))).toEqual([
      "Gmail",
      "Google Calendar",
      "Google Drive",
      "Outlook Email",
      "Outlook Calendar",
      "Microsoft Teams",
      "iMessage",
      "Telegram",
      "WhatsApp",
      "Figma",
      "Zotero",
      "Notion",
    ]);
    expect(fixture.container.textContent).not.toContain("More from the MCP Registry");
    expect(fixture.container.textContent).not.toContain("From your agents’ stores");

    await fixture.render(<CategoryPage category="nonsense" />);
    expect(fixture.container.textContent).toContain("This category does not exist.");
  });

  it("opens a newer category only once the machine's catalog lists it", async () => {
    await using fixture = setup();
    // The default catalog has no Cloud section, as from a server that predates it.
    await fixture.render(<CategoryPage category="cloud" />);
    expect(fixture.container.textContent).toContain(
      "Scient on this machine doesn’t have this category yet. Update it to browse here.",
    );
    expect(fixture.container.textContent).not.toContain("Scient’s picks");

    // Until a catalog lists it, nothing is requested: not while loading, not after a failure.
    state.catalog = null;
    await fixture.render(<CategoryPage category="cloud" />);
    expect(fixture.container.textContent).not.toContain("Scient’s picks");
    state.catalogError = "The catalog could not be loaded.";
    await fixture.render(<CategoryPage category="cloud" />);
    expect(fixture.container.textContent).toContain("The catalog could not be loaded.");
    expect(fixture.container.textContent).not.toContain("Scient’s picks");
    expect(state.queryTargets.some((target) => JSON.stringify(target).includes("cloud"))).toBe(
      false,
    );
    state.catalogError = null;

    state.catalog = {
      ...catalog,
      sections: [
        ...catalog.sections,
        { category: "cloud", title: "Cloud, DevOps & security", entries: [], total: 0 },
      ],
    };
    await fixture.render(<CategoryPage category="cloud" />);
    expect(fixture.container.textContent).not.toContain("doesn’t have this category yet");
    expect(fixture.section("Scient’s picks")).toBeTruthy();
  });
});

describe("Installed", () => {
  it("lists and changes settings servers beside connectors", async () => {
    await using fixture = setup();
    state.scopeEnvironmentId = "remote";
    // The server asks only for providers:manage.
    state.canWrite = false;
    const mail = {
      enabled: true,
      transport: {
        type: "http" as const,
        url: "${MAIL_MCP_URL}",
        headers: [{ name: "Authorization", sensitive: true, value: "", valueRedacted: true }],
        oauth: {
          clientId: "client",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    const papers = {
      enabled: false,
      transport: { type: "stdio" as const, command: "uvx", args: ["papers", "my lab"], env: [] },
    };
    state.sharedServers = { papers, mail };
    state.commands.settingsUpdate.mockResolvedValue({ _tag: "Success" });
    const installed = (
      <>
        <style>{appCss}</style>
        <InstalledPage />
      </>
    );
    await fixture.render(installed);
    const yours = page.getByRole("list", { name: "Yours" });
    await expect.element(yours.getByText("uvx papers my lab")).toBeVisible();
    expect(fixture.row("papers").textContent).not.toContain("All agents");

    const mailRow = page.elementLocator(fixture.row("mail"));
    await expect.element(mailRow.getByRole("menuitem", { name: "Remove" })).toBeVisible();
    await userEvent.click(mailRow.getByRole("menuitem", { name: "Turn off" }));
    expect(state.commands.settingsUpdate).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        patch: {
          mcpServers: { mail: { ...mail, enabled: false } },
          mcpServersExpected: { mail },
        },
      },
    });

    const papersRow = page.elementLocator(fixture.row("papers"));
    await userEvent.click(papersRow.getByRole("menuitem", { name: "Edit" }));
    const command = page.getByLabelText("Command", { exact: true });
    await expect.element(command).toHaveValue("uvx papers 'my lab'");
    await userEvent.fill(command, "uvx papers 'other lab'");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(state.commands.settingsUpdate).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        patch: {
          mcpServers: {
            papers: {
              ...papers,
              transport: { ...papers.transport, args: ["papers", "other lab"] },
            },
          },
          mcpServersExpected: { papers },
        },
      },
    });
    await expect.element(command).not.toBeInTheDocument();
    expect(state.commands.add).not.toHaveBeenCalled();

    // Another client adds a key, then removes the server, while the form is open: the form keeps
    // what was typed, sends the server it was opened on, and reports the refusal.
    await userEvent.click(papersRow.getByRole("menuitem", { name: "Edit" }));
    await userEvent.fill(command, "uvx other");
    const env = [{ name: "TOKEN", sensitive: true, value: "", valueRedacted: true }];
    state.sharedServers = { mail, papers: { ...papers, transport: { ...papers.transport, env } } };
    await fixture.render(installed);
    state.commands.settingsUpdate.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(
        new ServerSettingsError({ settingsPath: "settings.json", operation: "mcp-server-changed" }),
      ),
    });
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    await expect
      .element(page.getByText("This server changed elsewhere, so nothing was saved."))
      .toBeInTheDocument();
    await expect.element(command).toHaveValue("uvx other");
    state.sharedServers = { mail };
    await fixture.render(installed);
    await expect.element(command).toHaveValue("uvx other");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    await expect
      .element(page.getByText("This server changed elsewhere, so nothing was saved."))
      .toBeInTheDocument();
    expect(state.commands.settingsUpdate).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        patch: {
          mcpServers: {
            papers: { ...papers, transport: { ...papers.transport, args: ["other"] } },
          },
          mcpServersExpected: { papers },
        },
      },
    });
  });

  it("adds command and URL servers, and edits headers and sign-in in the full form", async () => {
    await using fixture = setup();
    state.scopeEnvironmentId = "remote";
    const mail = {
      enabled: true,
      transport: {
        type: "http" as const,
        url: "https://mail.example/mcp",
        headers: [{ name: "Authorization", sensitive: true, value: "", valueRedacted: true }],
        oauth: {
          clientId: "client",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    state.sharedServers = { mail };
    state.commands.settingsUpdate.mockResolvedValue({ _tag: "Success" });
    state.commands.gatewaySignOut.mockResolvedValue({ _tag: "Success" });
    await fixture.render(
      <>
        <style>{appCss}</style>
        <InstalledPage />
      </>,
    );
    const addServer = page.getByRole("region", { name: "Yours" }).getByRole("button", {
      name: "Add server",
    });
    const dialog = page.getByRole("dialog");

    await userEvent.click(addServer);
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "papers");
    await userEvent.click(page.getByRole("button", { name: "Command" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Command" }), "uvx");
    await userEvent.fill(page.getByRole("textbox", { name: "Arguments, one per line" }), "papers");
    await userEvent.click(page.getByRole("button", { name: "Add variable" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Variable name" }), "PAPERS_KEY");
    await userEvent.fill(page.getByLabelText("Value of PAPERS_KEY"), "papers-secret");
    await userEvent.click(dialog.getByRole("button", { name: "Add server" }));
    await expect.element(dialog).not.toBeInTheDocument();
    // An add expects no server of that name, so one another client added meanwhile is kept.
    expect(state.commands.settingsUpdate).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        patch: {
          mcpServers: {
            papers: {
              enabled: true,
              transport: {
                type: "stdio",
                command: "uvx",
                args: ["papers"],
                env: [{ name: "PAPERS_KEY", value: "papers-secret", sensitive: true }],
              },
            },
          },
          mcpServersExpected: {},
        },
      },
    });

    await userEvent.click(addServer);
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "lab");
    await userEvent.click(page.getByRole("button", { name: "URL" }));
    await userEvent.fill(page.getByRole("textbox", { name: "URL" }), "http://10.0.4.20:8000/mcp");
    await userEvent.click(page.getByRole("button", { name: "Add header" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Header name" }), "X-Lab-Key");
    await userEvent.fill(page.getByLabelText("Value of header X-Lab-Key"), "lab-secret");
    await userEvent.click(dialog.getByRole("button", { name: "Add server" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(state.commands.settingsUpdate).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        patch: {
          mcpServers: {
            lab: {
              enabled: true,
              transport: {
                type: "http",
                url: "http://10.0.4.20:8000/mcp",
                headers: [{ name: "X-Lab-Key", value: "lab-secret", sensitive: true }],
              },
            },
          },
          mcpServersExpected: {},
        },
      },
    });

    // The one-line form can't keep headers or sign-in settings, so Edit opens the full one, which
    // keeps the saved secrets and signs the old address out before saving the new one.
    await userEvent.click(
      page.elementLocator(fixture.row("mail")).getByRole("menuitem", { name: "Edit" }),
    );
    await userEvent.fill(page.getByRole("textbox", { name: "URL" }), "https://mail.example/mcp/");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    expect(state.commands.gatewaySignOut).toHaveBeenCalledExactlyOnceWith({
      environmentId: "remote",
      input: { server: "mail" },
    });
    expect(state.commands.settingsUpdate).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        patch: {
          mcpServers: {
            mail: { ...mail, transport: { ...mail.transport, url: "https://mail.example/mcp/" } },
          },
          mcpServersExpected: { mail },
        },
      },
    });
  });

  it.each([
    ["the connection cannot manage providers", { canManageProviders: false }, false],
    ["the server would save a stale change", { refusesStaleServers: false }, false],
    ["a policy locks part of it", { lockedSettings: ["mcpServers.docs.transport"] }, true],
    ["a policy locks the list", { lockedSettings: ["mcpServers"] }, false],
  ])("shows settings servers without actions when %s", async (_reason, limits, canAdd) => {
    await using fixture = setup();
    Object.assign(state, limits);
    state.sharedServers = {
      docs: {
        enabled: true,
        transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
      },
    };
    await fixture.render(<InstalledPage />);
    await expect.element(page.getByText("https://docs.example/mcp")).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "More for docs" }))
      .not.toBeInTheDocument();
    expect(page.getByRole("button", { name: "Add server" }).elements().length).toBe(canAdd ? 1 : 0);
    expect(fixture.row("docs").textContent?.includes("Managed by Example Corp.")).toBe(
      state.lockedSettings.length > 0,
    );
  });

  it("lists WhatsApp while linking or linked and removes it when unlinked", async () => {
    await using fixture = setup();
    const device = { deviceName: "My Computer", platformSupported: true };
    state.whatsApp = { ...device, state: { _tag: "Unlinked" } };
    await fixture.render(<InstalledPage />);
    expect(fixture.rowNames()).not.toContain("WhatsApp");

    state.whatsApp = { ...device, state: { _tag: "Installing" } };
    await fixture.render(<InstalledPage />);
    expect(fixture.row("WhatsApp").textContent).toContain("Linking…");

    state.whatsApp = {
      ...device,
      state: { _tag: "Linked", account: "+15550101000", connection: "connected" },
    };
    await fixture.render(<InstalledPage />);
    expect(fixture.row("WhatsApp").textContent).toContain("Linked");

    state.whatsApp = { ...device, state: { _tag: "Unlinked" } };
    await fixture.render(<InstalledPage />);
    expect(fixture.rowNames()).not.toContain("WhatsApp");
  });

  it("rejects late results after an environment switch", async () => {
    await using fixture = setup();
    const local = Promise.withResolvers<unknown>();
    const started = Promise.withResolvers<void>();
    const remote = provider(codex, "codex", {
      plugins: [{ id: "remote", name: "Remote plugin", source: "local", enabled: true }],
      mcpServers: [],
    });
    state.providersByEnvironment.remote = [remote];
    state.refreshInventory.mockImplementation((_registry, target: { environmentId: string }) => {
      if (target.environmentId === "local") {
        started.resolve();
        return local.promise;
      }
      return Promise.resolve({ _tag: "Success", value: { providers: [remote] } });
    });
    await fixture.render(<InstalledPage />);
    await started.promise;
    state.scopeEnvironmentId = "remote";
    await fixture.render(<InstalledPage />);
    await vi.waitFor(() => expect(fixture.rowNames()).toContain("Remote plugin"));
    await act(async () =>
      local.resolve({ _tag: "Success", value: { providers: state.providersByEnvironment.local } }),
    );
    expect(fixture.rowNames()).not.toContain("Codex plugin 1");
    expect(fixture.rowNames()).toContain("Remote plugin");
  });

  it("observes native plugin revisions without timestamp or inventory re-render scans", async () => {
    await using fixture = setup();
    const raw = provider(codex, "codex", { plugins: [], mcpServers: [] });
    state.providersByEnvironment = { local: [raw] };
    await fixture.render(<InstalledPage />);
    await vi.waitFor(() => expect(fixture.section("Yours")).not.toBeNull());
    const before = state.refreshInventory.mock.calls.length;
    state.providersByEnvironment.local = [{ ...raw, checkedAt: "2026-10-26T01:00:00.000Z" }];
    state.inventory = inventory({ revision: 99 });
    await fixture.render(<InstalledPage />);
    expect(state.refreshInventory).toHaveBeenCalledTimes(before);
    state.refreshInventory.mockResolvedValue({
      _tag: "Success",
      value: {
        providers: [
          {
            ...raw,
            plugins: [{ id: "late", name: "Late plugin", source: "local", enabled: true }],
          },
        ],
      },
    });
    await act(async () => state.publishRevision("local", 100));
    await vi.waitFor(() => expect(fixture.rowNames()).toContain("Late plugin"));
    expect(state.refreshInventory).toHaveBeenCalledTimes(before + 1);
  });

  it("keeps unknown, checking, refusal and installed-empty distinct and never scans Discover", async () => {
    await using fixture = setup();
    state.projectsKnown = false;
    await fixture.render(<InstalledPage />);
    expect(fixture.section("Yours").textContent).toContain("not been checked");
    expect(state.refreshInventory).not.toHaveBeenCalled();
    state.projectsKnown = true;
    const pending = Promise.withResolvers<unknown>();
    state.refreshInventory.mockReturnValue(pending.promise);
    await fixture.render(<InstalledPage />);
    await vi.waitFor(() => expect(fixture.section("Yours").textContent).toContain("Checking"));
    await act(async () =>
      pending.resolve({ _tag: "Failure", cause: Cause.fail(new Error("Inventory denied")) }),
    );
    await vi.waitFor(() =>
      expect(fixture.section("Yours").textContent).toContain("Inventory denied"),
    );
    expect(fixture.section("Yours").textContent).not.toContain("No agent plugins");
    await fixture.reset();
    state.refreshInventory.mockClear();
    await fixture.render(<DiscoverPage />);
    expect(state.refreshInventory).not.toHaveBeenCalled();
    await fixture.reset();
    state.canRead = false;
    await fixture.render(<InstalledPage />);
    expect(state.refreshInventory).not.toHaveBeenCalled();
    expect(fixture.section("Yours").textContent).toContain("cannot read agent extensions");
  });

  it("groups connectors, Scient plugins and each agent's own items, six rows until Show all", async () => {
    await using fixture = setup();
    state.inventory = inventory({
      plugins: [
        plugin("sources", { displayName: "Sources" }),
        plugin("lab-kit", {
          displayName: "Lab kit",
          origin: "bundle",
          enabled: false,
          canSetEnabled: true,
          canRemove: true,
        }),
      ],
    });
    state.providersByEnvironment = {
      local: [
        state.providersByEnvironment.local![0]!,
        provider(claude, "claudeAgent", {
          plugins: Array.from({ length: 6 }, (_, index) => ({
            id: `claude-${index + 1}`,
            name: `claude-${index + 1}`,
            source: "local" as const,
            enabled: true,
          })),
        }),
      ],
    };
    await fixture.render(<InstalledPage />);
    // One table of yours: connected services, then each agent's own items; what is built
    // into Scient follows in its own table.
    const names = fixture.rowNames(fixture.section("Yours"));
    expect(names[0]).toBe("Linear");
    expect(names).toEqual(expect.arrayContaining(["github", "claude-1", "claude-6"]));
    // A bundle the person installed is theirs; only what ships with Scient is built in.
    expect(names).toContain("Lab kit");
    expect(fixture.rowNames(fixture.section("Built into Scient"))).toEqual(["Sources"]);
    expect(fixture.row("Lab kit").querySelector("[data-extension-status]")?.textContent).toBe(
      "Off",
    );
    // Fewer rows than the preview: everything shows and there is nothing to toggle.
    expect(showAllIn(fixture.section("Yours"))).toBeNull();
  });

  it("lists one row per installation and keeps a plugin server that still needs sign-in", async () => {
    await using fixture = setup();
    const shared = {
      id: "playwright@claude-plugins-official",
      name: "playwright",
      displayName: "Playwright",
      marketplace: "claude-plugins-official",
      source: "local" as const,
      enabled: true,
    };
    state.providersByEnvironment = {
      local: [
        provider(codex, "codex", {
          // Two stores carry a plugin of one name: two installations, two rows.
          plugins: [
            ...["bundled", "curated"].map((store) => ({
              id: `visualize@${store}`,
              name: "visualize",
              displayName: "Visualize",
              source: "remote" as const,
              enabled: true,
            })),
            {
              id: "gmail@remote",
              name: "gmail",
              displayName: "Gmail",
              source: "remote" as const,
              enabled: true,
              apps: [
                {
                  id: "connector_2128aebfecb84f64a069897515042a44",
                  name: "Gmail",
                  connected: true,
                  enabled: true,
                },
              ],
            },
          ],
          mcpServers: [
            { name: "figma", status: "needs-auth", canStartSignIn: true, pluginId: "figma@x" },
            { name: "cua_repl", status: "connected", pluginId: "computer-use@x" },
            {
              name: "Gmail",
              status: "connected",
              scope: "chatgpt",
              connectUrl:
                "https://chatgpt.com/apps/gmail/connector_2128aebfecb84f64a069897515042a44",
            },
          ],
          // A project reports the machine-wide plugin again, and one of its own turned off there.
          workspaceSnapshots: [
            {
              cwd: "/work/alpha",
              checkedAt: "2026-10-21T00:00:00.000Z",
              slashCommands: [],
              skills: [],
              plugins: [
                {
                  id: "visualize@bundled",
                  name: "visualize",
                  displayName: "Visualize",
                  source: "remote" as const,
                  enabled: true,
                },
                {
                  id: "visualize@curated",
                  name: "visualize",
                  displayName: "Visualize",
                  source: "remote" as const,
                  enabled: false,
                },
              ],
            },
          ],
        }),
        // A Claude plugin Scient Agent also loads is one installation.
        provider(claude, "claudeAgent", { plugins: [shared], mcpServers: [] }),
        provider(ProviderInstanceId.make("scient"), "scient", {
          version: "0.1.11",
          usesClaudePlugins: true,
          plugins: [shared],
          mcpServers: [],
        }),
      ],
    };
    state.projects = [
      { environmentId: "local", id: "alpha", title: "Alpha", workspaceRoot: "/work/alpha" },
    ];
    await fixture.render(<InstalledPage />);
    const names = fixture.rowNames(fixture.section("Yours"));
    expect(names.filter((name) => name === "Playwright")).toHaveLength(1);
    // Two stores' plugins, plus the one a project turned off; the project's echo adds none.
    expect(names.filter((name) => name === "Visualize")).toHaveLength(3);
    // Codex's Gmail plugin only carries the Gmail app, which has its own row.
    expect(names.filter((name) => name === "Gmail")).toHaveLength(1);
    // The plugin's page has no sign-in for its server, so the row that offers it stays.
    expect(names).toContain("figma");
    expect(names).not.toContain("cua_repl");
  });

  it("filters by Works with and explains when an agent cannot use connected services", async () => {
    await using fixture = setup();
    // The filter lists the agents the person has; Pi is one that takes no connectors.
    state.providersByEnvironment = {
      local: [...state.providersByEnvironment.local!, provider(pi, "pi", { displayName: "Pi" })],
    };
    state.sharedServers = {
      docs: {
        enabled: true,
        transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
      },
    };
    await fixture.render(<InstalledPage />);
    const worksWith = fixture.container.querySelector<HTMLSelectElement>(
      'select[aria-label="Works with"]',
    )!;
    expect([...worksWith.options].map((option) => option.textContent)).toEqual([
      "Works with any agent",
      "Codex",
      "Claude",
      "Pi",
    ]);
    await userEvent.selectOptions(worksWith, "claude");
    const forClaude = fixture.rowNames(fixture.section("Yours"));
    expect(forClaude).toEqual(expect.arrayContaining(["superpowers", "Linear", "docs"]));
    expect(forClaude).not.toContain("github");

    await userEvent.selectOptions(worksWith, "pi");
    const forPi = fixture.rowNames(fixture.section("Yours"));
    expect(forPi).not.toContain("Linear");
    // A settings server reaches Pi through its own extension, without connectors.
    expect(forPi).toContain("docs");
    expect(fixture.section("Yours").textContent).toContain("Pi cannot reach remote MCP servers.");
  });

  it("runs row menu actions against the server and shows its refusal inline", async () => {
    await using fixture = setup();
    state.commands.update.mockResolvedValueOnce(extensionsError("Locked by a plugin."));
    await fixture.render(<InstalledPage />);
    await userEvent.click(buttonIn(fixture.row("Linear"), "Turn off")!);
    expect(state.commands.update).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: LINEAR, enabled: false },
    });
    expect(fixture.row("Linear").querySelector('[role="alert"]')?.textContent).toBe(
      "Locked by a plugin.",
    );
  });

  it("disables changes without settings permission but still opens items", async () => {
    await using fixture = setup();
    state.canWrite = false;
    await fixture.render(<InstalledPage />);
    expect(buttonIn(fixture.row("Linear"), "Turn off")?.disabled).toBe(true);
    expect(buttonIn(fixture.row("Linear"), "Remove")?.disabled).toBe(true);
    expect(buttonIn(fixture.row("Linear"), "Open")?.disabled).toBe(false);
    expect(buttonIn(fixture.container, "Add")?.disabled).toBe(true);
    expect(fixture.container.textContent).toContain(
      "This connection can view extensions but not change them.",
    );
  });

  it("reads and changes the environment chosen in the settings picker", async () => {
    await using fixture = setup();
    state.scopeEnvironmentId = "remote-ssh";
    state.httpBaseUrls = {
      local: "http://127.0.0.1:3773/",
      "remote-ssh": "http://127.0.0.1:41234/",
    };
    state.inventory = inventory({
      connectors: [connector("linear0001", { displayName: "Linear", status: "needs-auth" })],
    });
    state.commands.startSignIn.mockResolvedValueOnce({ _tag: "Failure", cause: Cause.interrupt() });
    using _window = stubGlobal(
      "open",
      vi.fn(() => ({ opener: {}, location: { href: "" }, close: vi.fn(), closed: false })),
    );
    await fixture.render(<InstalledPage />);
    expect(state.queryTargets).toContainEqual({ kind: "inventory", environmentId: "remote-ssh" });
    expect(state.queryTargets).not.toContainEqual({ kind: "inventory", environmentId: "local" });
    await userEvent.click(buttonIn(fixture.row("Linear"), "Sign in")!);
    expect(state.commands.startSignIn).toHaveBeenCalledExactlyOnceWith({
      environmentId: "remote-ssh",
      input: { connectorId: LINEAR, callbackOrigin: "http://127.0.0.1:41234" },
    });
  });
});

const groupTrigger = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll("button")].find((item) => item.textContent?.startsWith(label)) ?? null;
const toolResult = (connectorId: ConnectorId, tools: ConnectorTestResult["tools"]) => ({
  _tag: "Success" as const,
  value: {
    connectorId,
    outcome: "ok" as const,
    checkedAt: "2026-10-21T00:00:00.000Z",
    tools,
  },
});
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const projectC = ProjectId.make("project-c");

describe("Detail pages", () => {
  it("shows each kind's header actions", async () => {
    await using fixture = setup();
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(fixture.headerButtons()).toEqual(["Remove"]);

    await fixture.render(<ServerDetailPage name="io.notion/notion" />);
    expect(fixture.headerButtons()).toEqual(["Add", "More for Notion", "Add with options…"]);

    state.inventory = inventory({
      plugins: [
        plugin("scient.sources", { displayName: "Sources" }),
        plugin("lab-kit", {
          displayName: "Lab kit",
          origin: "bundle",
          canSetEnabled: true,
          canRemove: true,
        }),
      ],
    });
    await fixture.render(<PluginDetailPage pluginId="scient.sources" />);
    expect(fixture.headerButtons()).toEqual([]);
    await fixture.render(<PluginDetailPage pluginId="lab-kit" />);
    expect(fixture.headerButtons()).toEqual(["Turn off Lab kit", "Remove"]);

    await fixture.render(
      <ProviderPluginDetailPage instanceId="codex" pluginId="plugin-1" workspace={undefined} />,
    );
    expect(fixture.headerButtons()).toEqual(["Remove from Codex"]);
    await fixture.render(
      <ProviderPluginDetailPage instanceId="codex" pluginId="plugin-2" workspace={undefined} />,
    );
    expect(fixture.headerButtons()).toEqual([]);
    expect(fixture.header().textContent).toContain("Remove this plugin in Codex");
  });

  it("shows an account app's agents, with Claude only where claude.ai has the connector", async () => {
    await using fixture = setup();
    const app = (name: string, id: string) => ({
      name,
      status: "connected" as const,
      scope: "chatgpt",
      connectUrl: `https://chatgpt.com/apps/${name.toLowerCase().replaceAll(" ", "-")}/${id}`,
    });
    state.providersByEnvironment = {
      local: [
        provider(codex, "codex", {
          auth: { status: "authenticated", type: "chatgpt" },
          plugins: [],
          mcpServers: [
            app("Gmail", "connector_2128aebfecb84f64a069897515042a44"),
            app("Pets Picker 9000", "connector_pets"),
          ],
        }),
        provider(claude, "claudeAgent", {
          accountAppsAvailable: true,
          plugins: [],
          mcpServers: [{ name: "claude.ai Gmail", status: "needs-auth", scope: "claudeai" }],
        }),
      ],
    };
    await fixture.render(<AccountServiceDetailPage serviceId="gmail" />);
    await vi.waitFor(() => expect(fixture.section("Your agents")).not.toBeNull());
    const agents = () => fixture.section("Your agents");
    await vi.waitFor(() => expect(agents().textContent).toContain("Through its ChatGPT account"));
    // Each agent says its state once; the header and About do not repeat it.
    expect(fixture.header().textContent).toBe("GmailSearch, read and draft email");
    expect(fixture.aboutTerms()).toEqual(["Website"]);
    expect(buttonIn(agents(), "Connect on claude.ai")).not.toBeNull();

    // claude.ai has no connector for this app: Claude gets no row and no link.
    await fixture.render(<AccountServiceDetailPage serviceId="pets-picker-9000" />);
    await vi.waitFor(() =>
      expect(fixture.container.querySelector("h1")?.textContent).toBe("Pets Picker 9000"),
    );
    expect(agents().textContent).toContain("Codex");
    expect(agents().textContent).not.toContain("Claude");
    expect(fixture.container.textContent).not.toContain("claude.ai");
  });

  it("shows the connection with its sign-in, menu and On/Off switch", async () => {
    await using fixture = setup();
    state.inventory = inventory({
      connectors: [connector("linear0001", { displayName: "Linear", status: "needs-auth" })],
    });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    const connection = fixture.section("Connection");
    expect(connection.textContent).toContain("Needs sign-in");
    expect(buttonIn(connection, "Sign in")?.disabled).toBe(false);
    expect(buttonIn(connection, "Test")?.disabled).toBe(true);
    expect(buttonIn(fixture.header(), "Sign in")).toBeNull();
    expect(linkIn(fixture.container, "Installed")?.getAttribute("href")).toBe(
      "/settings/extensions/installed",
    );

    state.inventory = inventory({
      connectors: [connector("linear0001", { displayName: "Linear", enabled: false })],
    });
    state.commands.update.mockResolvedValueOnce(extensionsError("Locked by a plugin."));
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(fixture.section("Connection").textContent).toContain("Signed in");
    expect(buttonIn(fixture.section("Connection"), "Sign in")).toBeNull();
    expect(buttonIn(fixture.section("Connection"), "Reconnect")).toBeNull();
    const toggle = buttonIn(fixture.section("Connection"), "Turn on Linear")!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(toggle);
    expect(state.commands.update).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: LINEAR, enabled: true },
    });
    expect(fixture.section("Connection").querySelector('[role="alert"]')?.textContent).toBe(
      "Locked by a plugin.",
    );
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("chooses which agents get a connector, keeps one on, and gives it to all again", async () => {
    await using fixture = setup();
    state.commands.update.mockResolvedValue({ _tag: "Success", value: inventory() });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.selectOptions(fixture.section("Agents").querySelector("select")!, "chosen");
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, agents: [codex, claude] },
    });

    state.inventory = inventory({
      connectors: [connector("linear0001", { displayName: "Linear", agents: [codex] })],
    });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    const toggle = (label: string) =>
      fixture.section("Agents").querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    // The last chosen agent stays on; the connector's own switch turns it off for everyone.
    expect(toggle("Turn off for Codex").disabled).toBe(true);
    await userEvent.click(toggle("Turn on for Claude"));
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, agents: [codex, claude] },
    });
    await userEvent.selectOptions(fixture.section("Agents").querySelector("select")!, "all");
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, agents: null },
    });
  });

  it("sends the whole project list for each availability change", async () => {
    await using fixture = setup();
    state.projects = [
      { environmentId: "local", id: "project-a", title: "Alpha" },
      { environmentId: "local", id: "project-b", title: "Beta" },
      { environmentId: "local", id: "scratch", title: "Scratch", isScratch: true },
      { environmentId: "remote", id: "project-c", title: "Remote" },
    ];
    state.commands.update.mockResolvedValue({ _tag: "Success", value: inventory() });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.selectOptions(fixture.section("Projects").querySelector("select")!, "projects");
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, availability: { type: "projects", projectIds: [] } },
    });

    state.inventory = inventory({
      connectors: [
        connector("linear0001", {
          displayName: "Linear",
          availability: { type: "projects", projectIds: [] },
        }),
      ],
    });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(fixture.section("Projects").textContent).toContain("Not available in any project.");
    const switches = () => [
      ...fixture.section("Projects").querySelectorAll<HTMLButtonElement>('[role="switch"]'),
    ];
    expect(switches().map((item) => item.getAttribute("aria-label"))).toEqual([
      "Turn on in Alpha",
      "Turn on in Beta",
    ]);
    await userEvent.click(switches()[0]!);
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, availability: { type: "projects", projectIds: [projectA] } },
    });

    state.inventory = inventory({
      connectors: [
        connector("linear0001", {
          displayName: "Linear",
          availability: { type: "projects", projectIds: [projectA] },
        }),
      ],
    });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(fixture.section("Projects").textContent).not.toContain("Not available in any project.");
    await userEvent.click(switches()[1]!);
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: {
        connectorId: LINEAR,
        availability: { type: "projects", projectIds: [projectA, projectB] },
      },
    });
    await userEvent.click(switches()[0]!);
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, availability: { type: "projects", projectIds: [] } },
    });
  });

  it("keeps project switches working after a selected project is deleted", async () => {
    await using fixture = setup();
    // A and B were selected; B has since been deleted, so only A and C exist.
    state.projects = [
      { environmentId: "local", id: "project-a", title: "Alpha" },
      { environmentId: "local", id: "project-c", title: "Gamma" },
    ];
    state.inventory = inventory({
      connectors: [
        connector("linear0001", {
          displayName: "Linear",
          availability: { type: "projects", projectIds: [projectA, projectB] },
        }),
      ],
    });
    state.commands.update.mockResolvedValue({ _tag: "Success", value: inventory() });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    const available = fixture.section("Projects");
    expect(available.textContent).toContain("Deleted project");

    await userEvent.click(buttonIn(available, "Turn off in Alpha")!);
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, availability: { type: "projects", projectIds: [] } },
    });
    await userEvent.click(buttonIn(available, "Turn on in Gamma")!);
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: {
        connectorId: LINEAR,
        availability: { type: "projects", projectIds: [projectA, projectC] },
      },
    });
    await userEvent.click(buttonIn(available, "Remove deleted project project-b")!);
    expect(state.commands.update).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { connectorId: LINEAR, availability: { type: "projects", projectIds: [projectA] } },
    });
    expect(state.commands.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ availability: { type: "all-projects" } }),
      }),
    );

    // Before the project list arrives, nothing is called deleted or dropped.
    state.projectsKnown = false;
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(fixture.section("Projects").textContent).not.toContain("Deleted project");
    expect(fixture.section("Projects").textContent).toContain("Loading projects…");
  });

  it("asks before removing a connector when its server deletes it at once", async () => {
    await using fixture = setup();
    state.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    state.commands.remove.mockResolvedValue({ _tag: "Success", value: inventory() });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.click(buttonIn(fixture.header(), "Remove")!);
    expect(state.commands.remove).not.toHaveBeenCalled();
    await userEvent.click(buttonIn(fixture.header(), "Remove")!);
    expect(state.commands.remove).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: LINEAR },
    });
  });

  // SCIENT-FORK: Decision 9 (2026-12-07): a server that lists removals keeps them for Undo.
  it("removes without asking where the server keeps removals, and lists them with Undo", async () => {
    await using fixture = setup();
    state.inventory = inventory({ removed: [] });
    state.commands.remove.mockResolvedValue({ _tag: "Success", value: inventory({ removed: [] }) });
    state.commands.undo.mockResolvedValue({ _tag: "Success", value: inventory({ removed: [] }) });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.click(buttonIn(fixture.header(), "Remove")!);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.commands.remove).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: LINEAR },
    });
    expect(state.toast.mock.calls.at(-1)?.[0]).toMatchObject({
      title: "Removed Linear",
      actionProps: { children: "Undo" },
    });

    const notion = ConnectorId.make("con_notion0001");
    state.inventory = inventory({
      connectors: [],
      removed: [
        {
          connectorId: notion,
          displayName: "Notion",
          serverName: "notion",
          kind: "hosted",
          removedAt: "2026-12-01T10:00:00.000Z",
          expiresAt: "2026-12-31T10:00:00.000Z",
          removedBy: "agent",
        },
      ],
    });
    await fixture.render(<InstalledPage />);
    const row = fixture.row("Notion");
    expect(row.textContent).toContain("Removed by an agent on");
    expect(row.textContent).toContain("You can bring it back until");
    await userEvent.click(buttonIn(row, "Undo")!);
    expect(state.commands.undo).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: notion },
    });
  });

  // Live finding D3 (2026-12-07): a refused Undo used to leave the row as it was, with no reason.
  it("says why an Undo was refused, on its Recently removed row and from the toast", async () => {
    await using fixture = setup();
    const refusal = "This service is already connected as Notion (work).";
    state.commands.remove.mockResolvedValue({ _tag: "Success", value: inventory({ removed: [] }) });
    state.commands.undo.mockResolvedValue(extensionsError(refusal));
    const notion = ConnectorId.make("con_notion0001");
    state.inventory = inventory({
      removed: [
        {
          connectorId: notion,
          displayName: "Notion",
          serverName: "notion",
          kind: "hosted",
          removedAt: "2026-12-01T10:00:00.000Z",
          expiresAt: "2026-12-31T10:00:00.000Z",
          removedBy: "you",
        },
      ],
    });
    await fixture.render(<InstalledPage />);
    const row = fixture.row("Notion");
    await userEvent.click(buttonIn(row, "Undo")!);
    await vi.waitFor(() => expect(row.querySelector('[role="alert"]')?.textContent).toBe(refusal));

    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.click(buttonIn(fixture.header(), "Remove")!);
    const removedToast = state.toast.mock.calls.at(-1)?.[0];
    expect(removedToast).toMatchObject({ title: "Removed Linear" });
    removedToast.actionProps.onClick();
    await vi.waitFor(() =>
      expect(state.toast.mock.calls.at(-1)?.[0]).toMatchObject({
        type: "error",
        title: "Couldn't bring back Linear",
        description: refusal,
      }),
    );
  });

  it("removes a local connector without asking, keeps it for Undo, and undoes the last change", async () => {
    await using fixture = setup();
    const moodle = connector("moodle0001", {
      displayName: "Course portal",
      serverName: "course-portal",
      url: "scient-local:con_moodle0001",
      source: { type: "local" },
      auth: { type: "none" },
      updatedAt: "2026-11-10T09:00:00.000Z",
      local: {
        kind: "bundle",
        directory: "/state/connectors/course-portal-moodle",
        setup: [],
        missing: [],
        running: 0,
        owned: true,
        changedBy: "agent",
        forkedFrom: "Moodle",
        canUndo: true,
      },
    });
    state.inventory = inventory({ connectors: [moodle] });
    state.commands.remove.mockResolvedValue({ _tag: "Success", value: inventory() });
    state.commands.undo.mockResolvedValue({ _tag: "Success", value: inventory() });
    await fixture.render(<ConnectorDetailPage connectorId="con_moodle0001" />);
    expect(fixture.section("Connection").textContent).toContain(
      "Your copy of Moodle. Changed by an agent on",
    );

    await userEvent.click(buttonIn(fixture.section("Connection"), "Undo last change")!);
    expect(state.commands.undo).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: "con_moodle0001" },
    });

    await userEvent.click(buttonIn(fixture.header(), "Remove")!);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.commands.remove).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: "con_moodle0001" },
    });
    const toast = state.toast.mock.calls.at(-1)?.[0] as {
      title: string;
      actionProps: { children: string; onClick: () => void };
    };
    expect(toast).toMatchObject({
      title: "Removed Course portal",
      actionProps: { children: "Undo" },
    });
    toast.actionProps.onClick();
    expect(state.commands.undo).toHaveBeenCalledTimes(2);
  });

  it("explains why a server cannot be added and adds one that can", async () => {
    await using fixture = setup();
    await fixture.render(<ServerDetailPage name="io.github.acme/local" />);
    expect(buttonIn(fixture.header(), "Add")?.disabled).toBe(true);
    expect(fixture.container.textContent).toContain("Runs locally, not supported.");

    state.commands.add.mockResolvedValueOnce({
      _tag: "Success",
      value: { connector: connector("notion0001", { displayName: "Notion" }), nextStep: "ready" },
    });
    await fixture.render(<ServerDetailPage name="io.notion/notion" />);
    await addThroughCard(buttonIn(fixture.header(), "Add"), "Notion");
    expect(state.commands.add).toHaveBeenCalledOnce();
    expect(state.toast).toHaveBeenCalledWith({ type: "success", title: "Notion added" });

    // A registry bundle is added in one step, by its address and checksum.
    const bundle = { url: "https://example.com/echo.mcpb", sha256: "a".repeat(64) };
    state.entries = {
      "io.github.acme/echo": entry("io.github.acme/echo", {
        title: "Echo",
        remotes: [],
        localBundle: bundle,
      }),
    };
    state.commands.add.mockResolvedValueOnce({
      _tag: "Success",
      value: { connector: connector("echo000001", { displayName: "Echo" }), nextStep: "ready" },
    });
    await fixture.render(<ServerDetailPage name="io.github.acme/echo" />);
    await addThroughCard(buttonIn(fixture.header(), "Add"), "Echo");
    expect(state.commands.add).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: expect.objectContaining({
        target: { type: "registry-bundle", name: "io.github.acme/echo", version: "1.0.0", bundle },
      }),
    });
  });

  it("opens a catalog entry that no preview lists, by link, reload and search", async () => {
    await using fixture = setup();
    const synapse = entry("scient.curated/synapse", {
      title: "Synapse",
      tagline: "Biomedical research data",
      categories: ["papers"],
    });
    state.entries = { [synapse.name]: synapse };
    await fixture.render(<ServerDetailPage name="scient.curated/synapse" />);
    expect(fixture.container.querySelector("h1")?.textContent).toBe("Synapse");
    expect(state.queryTargets).toContainEqual({
      kind: "entry",
      environmentId: "local",
      input: { name: "scient.curated/synapse" },
    });

    await fixture.reset();
    await fixture.render(<ServerDetailPage name="scient.curated/synapse" />);
    expect(fixture.container.querySelector("h1")?.textContent).toBe("Synapse");

    await fixture.render(<ServerDetailPage name="io.nowhere/missing" />);
    expect(fixture.container.textContent).toContain("This server was not found.");

    state.discoverPages = {
      [JSON.stringify({ scope: "curated", query: "synapse" })]: {
        fetchedAt: "2026-10-21T00:00:00.000Z",
        entries: [synapse],
      },
    };
    await fixture.render(<DiscoverPage />);
    await userEvent.type(
      fixture.container.querySelector<HTMLInputElement>('input[aria-label="Search plugins"]')!,
      "synapse",
    );
    expect(fixture.rowNames(fixture.section("Search results"))).toEqual(["Synapse"]);
    expect(linkIn(fixture.row("Synapse"), "Synapse")?.getAttribute("href")).toBe(
      "/settings/extensions/item/server/scient.curated/synapse",
    );
  });

  it("lists only the About rows it has data for", async () => {
    await using fixture = setup();
    state.entries = {
      "io.example/full": entry("io.example/full", {
        title: "Full",
        version: "3.1.0",
        websiteUrl: "https://www.full.example/docs",
        repositoryUrl: "https://github.com/acme/full",
        categories: ["most-used", "papers"],
      }),
      "scient.curated/bare": entry("scient.curated/bare", {
        title: "Bare",
        remotes: [],
        installable: false,
      }),
    };
    await fixture.render(<ServerDetailPage name="io.example/full" />);
    expect(fixture.aboutTerms()).toEqual([
      "Category",
      "Website",
      "Repository",
      "Works with",
      "URL",
      "Registry name",
      "Version",
      "Source",
    ]);
    expect(fixture.aboutValue("Category")).toBe("Papers");
    expect(fixture.aboutValue("Website")).toBe("full.example");
    expect(fixture.aboutValue("Source")).toBe("Scient catalog");

    await fixture.render(<ServerDetailPage name="scient.curated/bare" />);
    expect(fixture.aboutTerms()).toEqual(["Works with", "Source"]);

    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(fixture.aboutTerms()).toEqual([
      "Added on",
      "Host",
      "Works with",
      "Sign-in used",
      "URL",
      "Server name",
      "Source",
    ]);
    expect(fixture.aboutValue("Sign-in used")).toBe("OAuth");
    expect(fixture.aboutValue("Server name")).toBe("linear0001");
    expect(fixture.aboutValue("Source")).toBe("Scient catalog");
  });

  const OPENCODE_REASON = "Only when Scient starts the OpenCode server";
  const withLimitedOpenCode = () => {
    state.providersByEnvironment.local = [
      ...(state.providersByEnvironment.local ?? []),
      provider(ProviderInstanceId.make("opencode"), "opencode", {}),
    ];
    return inventory({
      providerSupport: [
        ...inventory().providerSupport,
        {
          providerInstanceId: ProviderInstanceId.make("opencode"),
          driver: ProviderDriverKind.make("opencode"),
          displayName: "OpenCode",
          status: "conditional",
          reason: OPENCODE_REASON,
        },
      ],
    });
  };
  const agentsCard = () =>
    document.querySelector<HTMLElement>('[role="dialog"][aria-label="Agents"][data-open]');
  // A closed tooltip stays mounted until its exit transition ends, which fake
  // timers never finish; only an open popup counts as showing the reason.
  const reasonTooltip = () =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="tooltip-popup"][data-open]')].find(
      (item) => item.textContent?.includes(OPENCODE_REASON),
    ) ?? null;
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("counts the agents that can use a connector and opens their tiles on hover", async () => {
    await using fixture = setup();
    state.inventory = withLimitedOpenCode();
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    // Agents with limits count; Pi can't use connectors at all.
    expect(fixture.aboutValue("Works with")).toBe("All your agents");
    const trigger = buttonIn(fixture.section("About"), "Works with: All your agents")!;
    expect(trigger.textContent).toBe("All your agents");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(fixture.section("About").querySelector("[data-support]")).toBeNull();

    using _timers = fakeTimers();
    await userEvent.hover(trigger);
    await advance(WORKS_WITH_OPEN_DELAY_MS + 1);
    const card = agentsCard()!;
    expect(card).not.toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(card.id);
    const tiles = [...card.querySelectorAll<HTMLElement>("[data-support]")];
    expect(tiles.map((tile) => tile.textContent)).toEqual(["Codex", "Claude", "OpenCode"]);
    expect(tiles.map((tile) => tile.querySelector("[data-status-dot]") !== null)).toEqual([
      false,
      false,
      true,
    ]);

    // The limited agent's tile explains itself, and the card stays open.
    const limited = buttonIn(card, `OpenCode: ${OPENCODE_REASON}`)!;
    await userEvent.hover(limited);
    await advance(1000);
    expect(reasonTooltip()).not.toBeNull();
    expect(agentsCard()).not.toBeNull();
    await userEvent.unhover(limited);
    await advance(1000);
    expect(reasonTooltip()).toBeNull();
  });

  it("opens the agents card with a touch tap, and a tap pins the limited agent's reason", async () => {
    await using fixture = setup();
    state.inventory = withLimitedOpenCode();
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    // A touch screen has no pointer resting anywhere: park the test's mouse
    // where no card or tooltip will open under it.
    await userEvent.hover(fixture.container.querySelector("h1")!);
    const trigger = buttonIn(fixture.section("About"), "Works with: All your agents")!;
    // A real tap: touch pointer events and a click with `detail: 1` (a click
    // with `detail: 0` reads as a keyboard press).
    const tap = async (target: HTMLElement) => {
      await act(async () => {
        const init = {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
          isPrimary: true,
          detail: 1,
        };
        target.dispatchEvent(new PointerEvent("pointerdown", init));
        target.dispatchEvent(new PointerEvent("pointerup", init));
        target.dispatchEvent(new PointerEvent("click", init));
      });
    };
    await tap(trigger);
    await expect.element(page.getByRole("dialog", { name: "Agents" })).toBeVisible();
    await expect.element(page.elementLocator(trigger)).toHaveAttribute("aria-expanded", "true");
    const limited = buttonIn(agentsCard()!, `OpenCode: ${OPENCODE_REASON}`)!;
    // A touch open leaves focus where it was, so nothing in the card opens by itself.
    expect(document.activeElement).not.toBe(limited);
    expect(limited.hasAttribute("data-popup-open")).toBe(false);

    // A tap on the limited agent shows its reason, and the card stays open;
    // the next tap hides it.
    await tap(limited);
    await expect.element(page.elementLocator(limited)).toHaveAttribute("data-popup-open");
    expect(reasonTooltip()).not.toBeNull();
    expect(agentsCard()).not.toBeNull();
    await tap(limited);
    await expect.element(page.elementLocator(limited)).not.toHaveAttribute("data-popup-open");

    // A tap right after focus showed the reason keeps it showing.
    await act(async () => limited.focus({ focusVisible: true }));
    await tap(limited);
    await expect.element(page.elementLocator(limited)).toHaveAttribute("data-popup-open");

    // Tapping the count again closes the card.
    await tap(trigger);
    await expect.element(page.elementLocator(trigger)).toHaveAttribute("aria-expanded", "false");
  });

  it("reaches the agents card and the limited agent's reason with Tab and Enter", async () => {
    await using fixture = setup();
    state.inventory = withLimitedOpenCode();
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    const trigger = buttonIn(fixture.section("About"), "Works with: All your agents")!;
    await act(async () => trigger.focus({ focusVisible: true }));
    await userEvent.keyboard("{Enter}");
    const card = agentsCard()!;
    expect(card).not.toBeNull();
    expect(trigger.getAttribute("aria-controls")).toBe(card.id);
    // Focus moves into the card, onto the limited agent, which tells why. The card moves focus on
    // the next frame, which can come after Enter has returned.
    const limited = buttonIn(card, `OpenCode: ${OPENCODE_REASON}`)!;
    await expect.element(page.elementLocator(limited)).toHaveFocus();
    await vi.waitFor(() => expect(reasonTooltip()).not.toBeNull());
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    expect(agentsCard()).toBeNull();
    await expect.element(page.elementLocator(trigger)).toHaveFocus();
  });

  it("lists tools only after See tools and retains the result", async () => {
    await using fixture = setup();
    state.commands.test.mockResolvedValueOnce(
      toolResult(LINEAR, [
        { name: "list_issues", readOnly: true, description: "List issues" },
        { name: "delete_issue", destructive: true },
        { name: "update_issue", readOnly: false },
        { name: "ping" },
      ]),
    );
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(state.commands.test).not.toHaveBeenCalled();
    await userEvent.click(buttonIn(fixture.section("Tools"), "See tools")!);
    expect(state.commands.test).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: LINEAR },
    });
    const tools = fixture.section("Tools");
    expect(groupTrigger(tools, "List issues")).not.toBeNull();

    // The result stays for this connector without testing again.
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(groupTrigger(fixture.section("Tools"), "List issues")).not.toBeNull();
    expect(state.commands.test).toHaveBeenCalledOnce();
  });

  // SCIENT-FORK:START — owner Decision 8 (2026-12-07): a same-origin move is saved only on request.
  it("offers a moved connector's new address after Test and saves it only when asked", async () => {
    await using fixture = setup();
    const movedTo = "https://mcp.linear.app/mcp/";
    state.commands.test.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        connectorId: LINEAR,
        outcome: "unreachable",
        checkedAt: "2026-10-21T00:00:00.000Z",
        tools: [],
        message: `Linear moved to ${movedTo}.`,
        movedTo,
      },
    });
    state.commands.update.mockResolvedValueOnce({ _tag: "Success", value: undefined });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.click(buttonIn(fixture.section("Tools"), "See tools")!);
    // The server answered: said once, beside the button, and not as "Unreachable".
    expect(fixture.section("Tools").textContent).toContain(`Moved to ${movedTo}.`);
    expect(document.body.textContent).not.toContain("Unreachable");
    expect(document.body.textContent?.split(movedTo).length).toBe(2);
    expect(state.commands.update).not.toHaveBeenCalled();

    await userEvent.click(buttonIn(fixture.section("Tools"), "Save new address")!);
    expect(state.commands.update).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { connectorId: LINEAR, url: movedTo },
    });
    expect(buttonIn(fixture.section("Tools"), "Save new address")).toBeNull();
  });
  // SCIENT-FORK:END

  it("says tools appear after adding and signing in, without testing", async () => {
    await using fixture = setup();
    await fixture.render(<ServerDetailPage name="io.notion/notion" />);
    expect(fixture.section("Tools").textContent).toBe(
      "ToolsTools appear after you add and sign in.",
    );
    expect(fixture.section("Tools").querySelector("button")).toBeNull();

    state.inventory = inventory({
      connectors: [connector("linear0001", { displayName: "Linear", status: "needs-auth" })],
    });
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    expect(fixture.section("Tools").textContent).toBe(
      "ToolsTools appear after you add and sign in.",
    );
    expect(state.commands.test).not.toHaveBeenCalled();
  });

  it("never shows one connector's tools on another connector's page", async () => {
    await using fixture = setup();
    const notes = connector("notes00001", { displayName: "Notes" });
    state.inventory = inventory({
      connectors: [connector("linear0001", { displayName: "Linear" }), notes],
    });
    state.commands.test.mockResolvedValueOnce(
      toolResult(LINEAR, [{ name: "list_issues", readOnly: true }]),
    );
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.click(buttonIn(fixture.section("Tools"), "See tools")!);
    expect(groupTrigger(fixture.section("Tools"), "List issues")).not.toBeNull();

    await fixture.render(<ConnectorDetailPage connectorId="con_notes00001" />);
    expect(groupTrigger(fixture.section("Tools"), "List issues")).toBeNull();
    expect(buttonIn(fixture.section("Tools"), "See tools")).not.toBeNull();

    // An answer for Linear that lands after moving to Notes is ignored.
    const late = Promise.withResolvers<unknown>();
    state.commands.test.mockReturnValueOnce(late.promise);
    await fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    await userEvent.click(buttonIn(fixture.section("Tools"), "See tools")!);
    await fixture.render(<ConnectorDetailPage connectorId="con_notes00001" />);
    await act(async () =>
      late.resolve(toolResult(LINEAR, [{ name: "late_tool", readOnly: true }])),
    );
    expect(fixture.section("Tools").textContent).not.toContain("Late tool");
    expect(buttonIn(fixture.section("Tools"), "See tools")?.disabled).toBe(false);
  });

  it("deletes cached tools whenever the connector's sign-in changes, wherever it changed", async () => {
    await using fixture = setup();
    const linearAt = (authRevision: number, patch: Partial<ConnectorSummary> = {}) => {
      state.inventory = inventory({
        connectors: [connector("linear0001", { displayName: "Linear", authRevision, ...patch })],
      });
      return fixture.render(<ConnectorDetailPage connectorId="con_linear0001" />);
    };
    state.commands.test.mockResolvedValue(
      toolResult(LINEAR, [{ name: "list_issues", readOnly: true }]),
    );
    await linearAt(0);
    await userEvent.click(buttonIn(fixture.section("Tools"), "See tools")!);
    expect(groupTrigger(fixture.section("Tools"), "List issues")).not.toBeNull();

    // Another client signed in again, to the same issuer and scopes: only the
    // revision says so.
    await linearAt(1);
    expect(groupTrigger(fixture.section("Tools"), "List issues")).toBeNull();
    expect(buttonIn(fixture.section("Tools"), "See tools")).not.toBeNull();

    // connected → needs sign-in → connected never brings the old tools back.
    await userEvent.click(buttonIn(fixture.section("Tools"), "See tools")!);
    expect(groupTrigger(fixture.section("Tools"), "List issues")).not.toBeNull();
    await linearAt(2, { status: "needs-auth" });
    await linearAt(3);
    expect(groupTrigger(fixture.section("Tools"), "List issues")).toBeNull();
    expect(state.commands.test).toHaveBeenCalledTimes(2);

    // An answer that lands after the sign-in changed is dropped.
    const late = Promise.withResolvers<unknown>();
    state.commands.test.mockReturnValueOnce(late.promise);
    await userEvent.click(buttonIn(fixture.section("Tools"), "See tools")!);
    await linearAt(4);
    await act(async () =>
      late.resolve(toolResult(LINEAR, [{ name: "late_tool", readOnly: true }])),
    );
    expect(fixture.section("Tools").textContent).not.toContain("Late tool");
    expect(buttonIn(fixture.section("Tools"), "See tools")?.disabled).toBe(false);
  });

  it("opens a plugin skill with its scoped document while retaining other contributed parts", async () => {
    await using fixture = setup();
    state.inventory = inventory({
      plugins: [
        plugin("sources", {
          displayName: "Sources",
          components: [
            { type: "skill", name: "find-papers" },
            { type: "mcp-tools", name: "sources:read", detail: "sources_search" },
          ],
        }),
      ],
    });
    await fixture.render(<PluginDetailPage pluginId="sources" />);
    const includes = fixture.section("Includes");
    await userEvent.click(buttonIn(fixture.section("Skills 1"), "find-papers")!);
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(state.queryTargets).toContainEqual(
      expect.objectContaining({
        kind: "skill-document",
        environmentId: "local",
        input: { pluginId: "sources", skillId: "find-papers" },
      }),
    );
    await userEvent.keyboard("{Escape}");
    await userEvent.click(groupTrigger(includes, "Tools")!);
    expect(includes.querySelector('[aria-label="Tools"]')?.textContent).toBe(
      "sources:readsources_search",
    );
    expect(groupTrigger(includes, "Connected services")).toBeNull();
  });

  it("keeps each provider-plugin installation's busy state and error apart", async () => {
    await using fixture = setup();
    const pluginOne = {
      id: "plugin-1",
      name: "Codex plugin 1",
      source: "remote" as const,
      enabled: true,
      canUninstall: true,
    };
    const snapshot = (cwd: string) => ({
      cwd,
      checkedAt: "2026-10-21T00:00:00.000Z",
      slashCommands: [],
      skills: [],
      plugins: [pluginOne],
    });
    state.projects = [
      { environmentId: "local", id: "a", title: "A", workspaceRoot: "/work/a" },
      { environmentId: "local", id: "b", title: "B", workspaceRoot: "/work/b" },
    ];
    state.providersByEnvironment = {
      local: [
        provider(codex, "codex", {
          plugins: [pluginOne],
          workspaceSnapshots: [snapshot("/work/a"), snapshot("/work/b")],
        }),
      ],
    };
    state.confirm.mockResolvedValue(true);
    const pending = Promise.withResolvers<unknown>();
    state.commands.providerAct.mockReturnValueOnce(pending.promise);
    const page = (workspace: string | undefined) => (
      <ProviderPluginDetailPage instanceId="codex" pluginId="plugin-1" workspace={workspace} />
    );
    await fixture.render(page("/work/a"));
    await userEvent.click(buttonIn(fixture.header(), "Remove from Codex")!);
    expect(state.commands.providerAct).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: {
        instanceId: codex,
        action: { type: "uninstall", pluginId: "plugin-1" },
        cwd: "/work/a",
      },
    });
    expect(buttonIn(fixture.header(), "Remove from Codex")?.disabled).toBe(true);
    await fixture.render(page("/work/b"));
    expect(buttonIn(fixture.header(), "Remove from Codex")?.disabled).toBe(false);
    await fixture.render(page(undefined));
    expect(buttonIn(fixture.header(), "Remove from Codex")?.disabled).toBe(false);

    await act(async () => pending.resolve(extensionsError("Codex refused.")));
    await fixture.render(page("/work/a"));
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe("Codex refused.");
    await fixture.render(page("/work/b"));
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
    await fixture.render(page(undefined));
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  });

  it("uninstalls a provider plugin only when the provider allows it", async () => {
    await using fixture = setup();
    state.confirm.mockResolvedValueOnce(true);
    state.commands.providerAct.mockResolvedValueOnce(extensionsError("Codex refused."));
    await fixture.render(
      <ProviderPluginDetailPage instanceId="codex" pluginId="plugin-1" workspace={undefined} />,
    );
    await userEvent.click(buttonIn(fixture.header(), "Remove from Codex")!);
    expect(state.commands.providerAct).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { instanceId: codex, action: { type: "uninstall", pluginId: "plugin-1" } },
    });
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe("Codex refused.");
    // The header names the agent once; About does not repeat it.
    expect(fixture.header().textContent).toContain("Codex");
    expect(fixture.aboutValue("Managed by")).toBeUndefined();
  });
});

describe("Antigravity Marketplace", () => {
  const antigravity = ProviderInstanceId.make("antigravity");
  const storeEntry = (
    name: string,
    patch: Partial<ProviderStoreEntry> = {},
  ): ProviderStoreEntry => ({
    id: `${name}@antigravity-plugins-official`,
    name,
    displayName: name.charAt(0).toUpperCase() + name.slice(1),
    marketplace: "antigravity-plugins-official",
    description: `${name} tools`,
    kind: "antigravity",
    installed: false,
    includes: [],
    apps: [],
    publisherType: "google",
    publisher: "Google",
    ...patch,
  });
  const canva = storeEntry("canva", {
    id: "canva@antigravity-plugins-partners",
    marketplace: "antigravity-plugins-partners",
    publisherType: "third-party",
    publisher: "Canva",
  });
  const withAntigravity = (patch: Partial<ServerProvider> = {}) => {
    state.providersByEnvironment.local!.push(
      provider(antigravity, "antigravity", { displayName: "Antigravity", ...patch }),
    );
  };

  it("lists a category's Antigravity entries in their own store section", async () => {
    await using fixture = setup();
    withAntigravity();
    state.storePages[antigravity] = { entries: [storeEntry("chemistry")], total: 1 };
    await fixture.render(<CategoryPage category="chemistry" />);
    const section = fixture.section("From Antigravity’s store");
    expect(fixture.rowNames(section)).toEqual(["Chemistry"]);
    expect(buttonIn(fixture.row("Chemistry"), "Add")).not.toBeNull();
    // Most used lists Scient's picks only.
    await fixture.reset();
    await fixture.render(<CategoryPage category="most-used" />);
    expect(fixture.container.querySelector('[aria-label="From Antigravity’s store"]')).toBeNull();
  });

  const codexStripe: ProviderStoreEntry = {
    id: "stripe@openai-curated",
    name: "stripe",
    displayName: "Stripe",
    marketplace: "openai-curated",
    description: "Payments",
    website: "https://docs.stripe.com",
    kind: "codex",
    installed: false,
    includes: [],
    apps: [],
  };
  const agyStripe = storeEntry("stripe", {
    id: "stripe@antigravity-plugins-partners",
    marketplace: "antigravity-plugins-partners",
    website: "https://stripe.com",
    publisherType: "third-party",
    publisher: "Stripe",
  });

  it("lists a service several stores have once, in the first store's section", async () => {
    await using fixture = setup();
    withAntigravity();
    const plotter = { ...codexStripe, id: "plotter@openai-curated", name: "plotter" };
    state.storePages[codex] = {
      entries: [codexStripe, { ...plotter, displayName: "Plotter", website: "https://a.dev" }],
      total: 2,
    };
    state.storePages[antigravity] = {
      entries: [
        agyStripe,
        storeEntry("chemistry"),
        storeEntry("plotter", { website: "https://b.io" }),
      ],
      total: 3,
    };
    await fixture.render(<CategoryPage category="code" />);
    await vi.waitFor(() =>
      expect(fixture.rowNames(fixture.section("From Codex’s store"))).toEqual([
        "Stripe",
        "Plotter",
      ]),
    );
    // Same name, same site: one row. The same name on another site is another service.
    expect(fixture.rowNames(fixture.section("From Antigravity’s store"))).toEqual([
      "Chemistry",
      "Plotter",
    ]);
  });

  it("gives a store plugin's page every agent whose store has the same service", async () => {
    await using fixture = setup();
    withAntigravity({ plugins: [] });
    state.storeEntry = agyStripe;
    state.storePages[codex] = { entries: [codexStripe], total: 1 };
    await fixture.render(
      <ProviderStoreDetailPage instanceId="antigravity" entryId={agyStripe.id} />,
    );
    const agents = fixture.section("Your agents");
    await vi.waitFor(() => expect(buttonIn(agents, "Add to Codex")).not.toBeNull());
    expect(buttonIn(agents, "Add to Antigravity")).not.toBeNull();
    state.commands.providerAct.mockResolvedValueOnce({ _tag: "Success", value: { providers: [] } });
    await userEvent.click(buttonIn(agents, "Add to Codex")!);
    await vi.waitFor(() =>
      expect(state.commands.providerAct).toHaveBeenCalledWith({
        environmentId: "local",
        input: { instanceId: codex, action: { type: "install", entryId: codexStripe.id } },
      }),
    );
  });

  it("offers a curated item's Antigravity Marketplace entry instead of repeating it", async () => {
    await using fixture = setup();
    withAntigravity();
    const pick = entry("scient.curated/canva", {
      title: "Canva Connector",
      categories: ["figures"],
      agentStores: { antigravity: "canva@antigravity-plugins-partners" },
    });
    state.discoverPages[JSON.stringify({ scope: "curated", category: "figures" })] = {
      entries: [pick],
      fetchedAt: "2026-10-21T00:00:00.000Z",
    };
    state.storePages[antigravity] = { entries: [canva, storeEntry("chemistry")], total: 2 };
    await fixture.render(<CategoryPage category="figures" />);
    expect(fixture.rowNames(fixture.section("From Antigravity’s store"))).toEqual(["Chemistry"]);
    await fixture.reset();
    state.entries = { "scient.curated/canva": pick };
    await fixture.render(<ServerDetailPage name="scient.curated/canva" />);
    expect(
      linkIn(fixture.container, "Also in the Antigravity Marketplace")?.getAttribute("href"),
    ).toBe(
      hrefOf("/settings/extensions/item/store/$instanceId/$entryId", {
        instanceId: "antigravity",
        entryId: "canva@antigravity-plugins-partners",
      }),
    );
  });

  it("lists its own section and asks before adding a partner plugin from a list", async () => {
    await using fixture = setup();
    withAntigravity();
    state.storePages[antigravity] = { entries: [storeEntry("chemistry"), canva], total: 2 };
    state.commands.providerAct.mockResolvedValue({ _tag: "Success", value: { providers: [] } });
    await fixture.render(<CategoryPage category="files" />);
    const section = fixture.section("From Antigravity’s store");
    expect(fixture.rowNames(section)).toEqual(["Chemistry", "Canva"]);
    expect(section.textContent).toContain("Antigravity only");

    state.confirm.mockResolvedValueOnce(false);
    await userEvent.click(buttonIn(fixture.row("Canva"), "Add")!);
    expect(state.confirm).toHaveBeenCalledOnce();
    expect(state.confirm.mock.calls[0]![0]).toContain("Canva makes this plugin, not Google.");
    expect(state.commands.providerAct).not.toHaveBeenCalled();

    state.confirm.mockResolvedValueOnce(true);
    await userEvent.click(buttonIn(fixture.row("Canva"), "Add")!);
    await vi.waitFor(() =>
      expect(state.commands.providerAct).toHaveBeenCalledExactlyOnceWith({
        environmentId: "local",
        input: {
          instanceId: antigravity,
          action: { type: "install", entryId: "canva@antigravity-plugins-partners" },
        },
      }),
    );

    await userEvent.click(buttonIn(fixture.row("Chemistry"), "Add")!);
    await vi.waitFor(() => expect(state.commands.providerAct).toHaveBeenCalledTimes(2));
    // Google's own plugins need no third-party notice.
    expect(state.confirm).toHaveBeenCalledTimes(2);
  });

  it("shows a partner plugin's notice and catalog on its page and adds after the notice", async () => {
    await using fixture = setup();
    withAntigravity();
    state.storeEntry = canva;
    state.commands.providerAct.mockResolvedValueOnce({ _tag: "Success", value: { providers: [] } });
    await fixture.render(
      <ProviderStoreDetailPage
        instanceId="antigravity"
        entryId="canva@antigravity-plugins-partners"
      />,
    );
    expect(fixture.container.textContent).toContain("Canva makes this plugin, not Google.");
    expect(fixture.aboutValue("Catalog")).toBe("Partner plugins from other developers");
    state.confirm.mockResolvedValueOnce(true);
    await userEvent.click(buttonIn(fixture.container, "Add to Antigravity")!);
    await vi.waitFor(() => expect(state.commands.providerAct).toHaveBeenCalledOnce());
    expect(state.confirm.mock.calls[0]![0]).toContain("Canva makes this plugin, not Google.");
  });

  it("gives Gmail's page an Antigravity row for each plugin state", async () => {
    await using fixture = setup();
    const gmail = storeEntry("gmail", { displayName: "Gmail" });
    const added = (enabled: boolean) => ({
      id: gmail.id,
      name: "gmail",
      source: "local" as const,
      enabled,
      canUninstall: true,
      canSetEnabled: true,
    });
    const show = async (patch: Partial<ServerProvider>, entry = gmail) => {
      await fixture.reset();
      state.providersByEnvironment = {
        local: [provider(antigravity, "antigravity", { displayName: "Antigravity", ...patch })],
      };
      state.storeEntry = entry;
      await fixture.render(<AccountServiceDetailPage serviceId="gmail" />);
      await vi.waitFor(() => expect(fixture.section("Your agents")).not.toBeNull());
      return fixture.section("Your agents");
    };
    state.commands.providerAct.mockResolvedValue({ _tag: "Success", value: { providers: [] } });

    let agents = await show({ plugins: [] });
    await vi.waitFor(() => expect(buttonIn(agents, "Add to Antigravity")).not.toBeNull());
    await userEvent.click(buttonIn(agents, "Add to Antigravity")!);
    await vi.waitFor(() =>
      expect(state.commands.providerAct).toHaveBeenCalledWith({
        environmentId: "local",
        input: {
          instanceId: antigravity,
          action: { type: "install", entryId: "gmail@antigravity-plugins-official" },
        },
      }),
    );
    expect(state.confirm).not.toHaveBeenCalled();

    agents = await show({ plugins: [added(true)] });
    await vi.waitFor(() =>
      expect(agents.textContent).toContain("Added · signs in the first time a chat uses it"),
    );
    expect(agents.textContent).not.toContain("Connected");

    // A plugin whose MCP server agy signs in only in its own plugin manager says so.
    agents = await show(
      { plugins: [added(true)] },
      { ...gmail, installed: true, includes: ["Skills", "MCP servers"] },
    );
    await vi.waitFor(() =>
      expect(agents.textContent).toContain(
        "Added · its connection signs in only in Antigravity’s own plugin manager",
      ),
    );

    agents = await show({ plugins: [added(false)] });
    await vi.waitFor(() => expect(agents.textContent).toContain("Off in Antigravity"));
    await userEvent.click(buttonIn(agents, "Turn on")!);
    await vi.waitFor(() =>
      expect(state.commands.providerAct).toHaveBeenLastCalledWith({
        environmentId: "local",
        input: {
          instanceId: antigravity,
          action: { type: "set-enabled", pluginId: gmail.id, enabled: true },
        },
      }),
    );

    // An older copy the store recognised by its manifest keeps its own id; Turn on acts on it.
    agents = await show(
      { plugins: [{ ...added(false), id: "antigravity:gmail" }] },
      { ...gmail, installed: true },
    );
    await vi.waitFor(() => expect(agents.textContent).toContain("Off in Antigravity"));
    await userEvent.click(buttonIn(agents, "Turn on")!);
    await vi.waitFor(() =>
      expect(state.commands.providerAct).toHaveBeenLastCalledWith({
        environmentId: "local",
        input: {
          instanceId: antigravity,
          action: { type: "set-enabled", pluginId: "antigravity:gmail", enabled: true },
        },
      }),
    );

    // A different plugin of the same name: the reason and where to act, never a dead Add.
    const clash = "Antigravity already has a different plugin named gmail.";
    agents = await show({ plugins: [] }, { ...gmail, disabledReason: clash });
    await vi.waitFor(() => expect(agents.textContent).toContain(clash));
    expect(buttonIn(agents, "Add to Antigravity")).toBeNull();
    expect(linkIn(agents, "Open Installed")?.getAttribute("href")).toBe(
      "/settings/extensions/installed",
    );

    agents = await show({ plugins: [] }, { ...gmail, installationStateKnown: false });
    await vi.waitFor(() => expect(agents.textContent).toContain("Checking…"));
  });

  describe("an Antigravity whose runtime can't add plugins", () => {
    const notCli = "Update Antigravity in this agent's settings to add its plugins.";
    const gmail = storeEntry("gmail", {
      displayName: "Gmail",
      storeUnavailable: true,
      storeUnavailableStep: "update",
      disabledReason: notCli,
    });
    const onPath = storeEntry("gmail", {
      displayName: "Gmail",
      storeUnavailable: true,
      storeUnavailableStep: "install",
      disabledReason: "The Antigravity runtime installed on this computer can't add plugins.",
    });
    const runtime = (patch: Partial<ProviderRuntimeSummary> = {}): ProviderRuntimeSummary => ({
      source: "scient_managed",
      supportTier: "fully_assisted",
      target: "darwin-arm64",
      actions: ["update", "repair", "remove"],
      managedVersion: "1.4.5",
      previousManagedVersion: null,
      operation: null,
      message: "An update moves Antigravity to Google's agy CLI.",
      ...patch,
    });
    const agy = (summary: ProviderRuntimeSummary, patch: Partial<ServerProvider> = {}) =>
      provider(antigravity, "antigravity", {
        displayName: "Antigravity",
        connection: {
          methods: ["antigravity_google"],
          canDisconnect: true,
          operation: null,
          runtime: summary,
        },
        ...patch,
      });
    const plan = (action: "update" | "install" | "remove", nativePlugins = true) => ({
      _tag: "Success",
      value: {
        instanceId: antigravity,
        action,
        target: "darwin-arm64",
        version: "1.0.0",
        downloadBytes: null,
        sourceLabel: "Official Google Antigravity CLI release",
        catalogRevision: `antigravity-cli:1.0.0:${action}`,
        nativePlugins,
        message: "Google's verified Antigravity CLI.",
      },
    });
    const show = async (
      fixture: ReturnType<typeof setup>,
      summary: ProviderRuntimeSummary,
      entry: ProviderStoreEntry = gmail,
    ) => {
      state.providersByEnvironment = { local: [agy(summary)] };
      state.storeEntry = entry;
      await fixture.render(<AccountServiceDetailPage serviceId="gmail" />);
      await vi.waitFor(() => expect(fixture.section("Your agents")).not.toBeNull());
      return fixture.section("Your agents");
    };

    it("runs Settings' update from the row and becomes Add on the same page", async () => {
      await using fixture = setup();
      const agents = await show(fixture, runtime());
      await vi.waitFor(() =>
        expect(agents.textContent).toContain("Update Antigravity to add its plugins"),
      );
      expect(buttonIn(agents, "Add to Antigravity")).toBeNull();
      state.commands.planRuntime.mockResolvedValue(plan("update"));
      const started = runtime({
        operation: {
          operationId: "op-1",
          action: "update",
          status: "downloading",
          startedAt: "2026-11-23T00:00:00.000Z",
          finishedAt: null,
          message: "Downloading Antigravity",
        },
      });
      state.commands.startRuntime.mockResolvedValue({
        _tag: "Success",
        value: { providers: [agy(started)] },
      });
      const update = buttonIn(agents, "Update Antigravity")!;
      update.focus();
      await userEvent.keyboard("{Enter}");
      // The same reviewed update Settings runs: plan it, then start that plan.
      await vi.waitFor(() =>
        expect(state.commands.startRuntime).toHaveBeenCalledWith({
          environmentId: "local",
          input: {
            instanceId: antigravity,
            action: "update",
            catalogRevision: "antigravity-cli:1.0.0:update",
          },
        }),
      );
      expect(state.commands.planRuntime).toHaveBeenCalledWith({
        environmentId: "local",
        input: { instanceId: antigravity, action: "update" },
      });
      await vi.waitFor(() => expect(update.textContent).toBe("Updating…"));
      // Focus stays on the control while the update runs.
      expect(document.activeElement).toBe(update);

      // The runtime switched; the change feed refetches the entry while the page stays open.
      state.providersByEnvironment = {
        local: [agy(runtime({ actions: ["repair", "remove"] }), { plugins: [] })],
      };
      state.storeEntry = storeEntry("gmail", { displayName: "Gmail" });
      await act(async () => state.publishRevision("local", 1));
      await fixture.render(<AccountServiceDetailPage serviceId="gmail" />);
      await vi.waitFor(() => expect(buttonIn(agents, "Add to Antigravity")).not.toBeNull());
      expect(fixture.section("Your agents")).toBe(agents);
    });

    it("keeps focus on the button and says why when the update can't start", async () => {
      await using fixture = setup();
      const agents = await show(fixture, runtime());
      state.commands.planRuntime.mockResolvedValue(plan("update"));
      state.commands.startRuntime.mockResolvedValue(extensionsError("The download failed."));
      const update = buttonIn(agents, "Update Antigravity")!;
      update.focus();
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() =>
        expect(agents.querySelector('[role="alert"]')?.textContent).toBe("The download failed."),
      );
      expect(update.textContent).toBe("Update Antigravity");
      expect(document.activeElement).toBe(update);
    });

    it("never starts a plan prepared for another action", async () => {
      await using fixture = setup();
      const agents = await show(fixture, runtime());
      // Settings' Remove plan, answered to this Update.
      state.commands.planRuntime.mockResolvedValue(plan("remove"));
      await userEvent.click(buttonIn(agents, "Update Antigravity")!);
      await vi.waitFor(() =>
        expect(agents.querySelector('[role="alert"]')?.textContent).toContain(
          "different runtime action",
        ),
      );
      expect(state.commands.startRuntime).not.toHaveBeenCalled();
    });

    it("never starts a release that can't add plugins", async () => {
      await using fixture = setup();
      const agents = await show(fixture, runtime());
      // The catalog chose a paired release after the store answered.
      state.commands.planRuntime.mockResolvedValue(plan("update", false));
      await userEvent.click(buttonIn(agents, "Update Antigravity")!);
      await vi.waitFor(() =>
        expect(agents.querySelector('[role="alert"]')?.textContent).toContain(
          "This Antigravity release can't add plugins.",
        ),
      );
      expect(state.commands.startRuntime).not.toHaveBeenCalled();
    });

    it("offers no step when the release Settings would install can't add plugins", async () => {
      await using fixture = setup();
      const paired = "Scient has no agy CLI release to switch it to yet.";
      const agents = await show(fixture, runtime({ source: "system", actions: ["install"] }), {
        ...onPath,
        storeUnavailableStep: undefined,
        disabledReason: paired,
      });
      await vi.waitFor(() => expect(agents.textContent).toContain(paired));
      expect(buttonIn(agents, "Use Scient-managed Antigravity")).toBeNull();
      expect(linkIn(agents, "Open Settings")?.getAttribute("href")).toBe("/settings/providers");
    });

    it("offers Use Scient-managed for an older runtime found on the computer", async () => {
      await using fixture = setup();
      const agents = await show(
        fixture,
        runtime({ source: "system", actions: ["install"] }),
        onPath,
      );
      await vi.waitFor(() =>
        expect(agents.textContent).toContain("Use Scient-managed Antigravity to add its plugins"),
      );
      expect(buttonIn(agents, "Update Antigravity")).toBeNull();
      state.commands.planRuntime.mockResolvedValue(plan("install"));
      state.commands.startRuntime.mockResolvedValue({
        _tag: "Success",
        value: { providers: [agy(runtime({ source: "system", actions: ["install"] }))] },
      });
      await userEvent.click(buttonIn(agents, "Use Scient-managed Antigravity")!);
      await vi.waitFor(() =>
        expect(state.commands.startRuntime).toHaveBeenCalledWith({
          environmentId: "local",
          input: {
            instanceId: antigravity,
            action: "install",
            catalogRevision: "antigravity-cli:1.0.0:install",
          },
        }),
      );
    });

    it("needs the grant that manages providers, not the settings grant", async () => {
      await using fixture = setup();
      state.canManageProviders = false;
      let agents = await show(fixture, runtime());
      await vi.waitFor(() => expect(buttonIn(agents, "Update Antigravity")).not.toBeNull());
      expect(buttonIn(agents, "Update Antigravity")!.disabled).toBe(true);
      await fixture.reset();
      state.canManageProviders = true;
      state.canWrite = false;
      agents = await show(fixture, runtime());
      await vi.waitFor(() => expect(buttonIn(agents, "Update Antigravity")?.disabled).toBe(false));
    });

    it("links to Settings when no update helps, and hides the row when the store fails", async () => {
      await using fixture = setup();
      // A custom runtime: the store's reason and where to change it.
      const agents = await show(fixture, runtime({ source: "custom", actions: [] }));
      await vi.waitFor(() => expect(agents.textContent).toContain(notCli));
      expect(buttonIn(agents, "Update Antigravity")).toBeNull();
      expect(linkIn(agents, "Open Settings")?.getAttribute("href")).toBe("/settings/providers");

      await fixture.reset();
      state.storeEntryError = "Antigravity's store did not answer.";
      await show(fixture, runtime());
      expect(fixture.section("Your agents")?.textContent).not.toContain("Antigravity");
    });
  });

  it("leaves Gmail off the Discover shelf, which its own page offers, but keeps it in the store", async () => {
    await using fixture = setup();
    withAntigravity();
    state.storePages[antigravity] = {
      entries: [storeEntry("gmail", { displayName: "Gmail" }), storeEntry("chemistry")],
      total: 2,
    };
    await fixture.render(<DiscoverPage />);
    // The Antigravity shelf's grid; Gmail's own row elsewhere on Discover is its service page.
    const shelves = () =>
      [
        ...fixture.container.querySelectorAll('[aria-label="From the Antigravity Marketplace"]'),
      ].flatMap((grid) => fixture.rowNames(grid));
    await vi.waitFor(() => expect(shelves()).toContain("Chemistry"));
    expect(shelves()).not.toContain("Gmail");
    await fixture.reset();
    await fixture.render(<ProviderStorePage instanceId="antigravity" />);
    await vi.waitFor(() =>
      expect(fixture.rowNames(fixture.section("Plugins"))).toEqual(["Gmail", "Chemistry"]),
    );
  });

  it("offers no Antigravity row for a partner service whose connection can't sign in from chat", async () => {
    await using fixture = setup();
    state.providersByEnvironment = {
      local: [
        provider(codex, "codex", {
          auth: { status: "authenticated", type: "chatgpt" },
          plugins: [],
          mcpServers: [
            {
              name: "Canva",
              status: "connected",
              scope: "chatgpt",
              connectUrl: "https://chatgpt.com/apps/canva/connector_canva",
            },
          ],
        }),
        provider(antigravity, "antigravity", { displayName: "Antigravity", plugins: [] }),
      ],
    };
    state.storeEntry = canva;
    await fixture.render(<AccountServiceDetailPage serviceId="canva" />);
    await vi.waitFor(() =>
      expect(fixture.section("Your agents").textContent).toContain("Through its ChatGPT account"),
    );
    // Canva's Antigravity plugin connects through an MCP server agy signs in only in its own
    // plugin manager, so the page offers no route that would not work in Scient's chats.
    expect(fixture.section("Your agents").textContent).not.toContain("Antigravity");
  });

  it("removes an added plugin from the user's Antigravity after saying what that affects", async () => {
    await using fixture = setup();
    withAntigravity({
      plugins: [
        {
          id: "gmail@antigravity-plugins-official",
          name: "gmail",
          displayName: "Gmail",
          marketplace: "antigravity-plugins-official",
          source: "local",
          enabled: true,
          canUninstall: true,
          canSetEnabled: true,
        },
      ],
    });
    state.storeEntry = storeEntry("gmail", { installed: true });
    state.confirm.mockResolvedValueOnce(true);
    state.commands.providerAct.mockResolvedValueOnce({ _tag: "Success", value: { providers: [] } });
    await fixture.render(
      <ProviderStoreDetailPage
        instanceId="antigravity"
        entryId="gmail@antigravity-plugins-official"
      />,
    );
    expect(fixture.container.textContent).not.toContain("makes this plugin");
    await userEvent.click(buttonIn(fixture.container, "Remove from Antigravity")!);
    expect(state.confirm.mock.calls[0]![0]).toContain("including the Antigravity app");
    await vi.waitFor(() =>
      expect(state.commands.providerAct).toHaveBeenCalledExactlyOnceWith({
        environmentId: "local",
        input: {
          instanceId: antigravity,
          action: { type: "uninstall", pluginId: "gmail@antigravity-plugins-official" },
        },
      }),
    );
  });
});

describe("Codex store connection", () => {
  it("shows connection actions from the owner's verified installation and refreshed app state", async () => {
    await using fixture = setup();
    state.storeEntry = {
      id: "sample",
      name: "sample",
      displayName: "Sample",
      description: "Search documents",
      marketplace: "remote",
      kind: "codex",
      installed: false,
      includes: [],
      apps: [],
      authPolicy: "ON_INSTALL",
    };
    state.commands.providerAct.mockResolvedValueOnce({ _tag: "Success", value: { providers: [] } });
    await fixture.render(<ProviderStoreDetailPage instanceId="codex" entryId="sample" />);
    expect(buttonIn(fixture.container, "Connect in ChatGPT")).toBeNull();
    await userEvent.click(buttonIn(fixture.container, "Add to Codex")!);
    expect(buttonIn(fixture.container, "Connect in ChatGPT")).toBeNull();
    state.storeEntry = {
      ...state.storeEntry,
      installed: true,
      apps: [
        {
          name: "Sample",
          connected: false,
          enabled: true,
          installUrl: "https://chatgpt.com/apps/sample/app",
        },
      ],
    };
    await fixture.render(<ProviderStoreDetailPage instanceId="codex" entryId="sample" />);
    await expect.element(page.getByRole("button", { name: "Added", exact: true })).toBeDisabled();
    // Each agent with its own step; this Codex has no ChatGPT sign-in, so it signs in first.
    await vi.waitFor(() =>
      expect(fixture.section("Apps 1").textContent).toContain("Sign in to Codex with ChatGPT"),
    );
    state.storeEntry = {
      ...state.storeEntry,
      apps: [{ name: "Sample", connected: true, enabled: true }],
    };
    await fixture.render(<ProviderStoreDetailPage instanceId="codex" entryId="sample" />);
    expect(buttonIn(fixture.container, "Connect in ChatGPT")).toBeNull();
    expect(fixture.section("Apps 1").textContent).toContain("Connected");
    state.storeEntry = {
      ...state.storeEntry,
      apps: [{ name: "Sample", connected: true, enabled: false }],
    };
    await fixture.render(<ProviderStoreDetailPage instanceId="codex" entryId="sample" />);
    expect(buttonIn(fixture.container, "Connect in ChatGPT")).toBeNull();
    expect(fixture.section("Apps 1").textContent).toContain("Disabled");
  });
});

it("groups app tools by read/write and opens their descriptions without installing", async () => {
  await using fixture = setup();
  state.storeEntry = {
    id: "sample",
    name: "sample",
    displayName: "Sample",
    description: "Search documents",
    marketplace: "remote",
    kind: "codex",
    installed: false,
    includes: [],
    apps: [],
  };
  state.contentApps = [
    {
      name: "Sample",
      connected: false,
      enabled: true,
      toolSummaries: [
        {
          name: "find",
          title: "Find pages",
          description: "Find a page",
          isReadOnly: true,
          isEnabled: true,
        },
        {
          name: "create",
          title: "Create page",
          description: "Create a new page",
          isReadOnly: false,
          isEnabled: true,
        },
      ],
    },
  ];
  await fixture.render(<ProviderStoreDetailPage instanceId="codex" entryId="sample" />);
  await userEvent.click(buttonIn(fixture.section("Apps 1"), "View Sample app")!);
  await expect
    .element(page.getByText("The Sample app contains 2 tools (1 write, 1 read)"))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Write 1", exact: true }));
  await expect.element(page.getByRole("button", { name: /Create page/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Find pages/ })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: /Create page/ }));
  await expect.element(page.getByRole("heading", { name: "Create page Tool" })).toBeVisible();
  expect(state.commands.providerAct).not.toHaveBeenCalled();
});
