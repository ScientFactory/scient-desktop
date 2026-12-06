import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { type ReactNode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import {
  AuthSettingsWriteScope,
  ComputeLanguageId,
  ComputeToolkitId,
  EnvironmentId,
  type ComputeLanguageRuntimeInventory,
  type ComputeManagedRuntimeStatus,
  type ScientificComputingLanguageSettings,
} from "@t3tools/contracts";

const mocks = vi.hoisted(() => ({
  preferences: {} as Record<string, ScientificComputingLanguageSettings>,
  languages: [] as ComputeLanguageRuntimeInventory[],
  statuses: {} as Record<string, ComputeManagedRuntimeStatus | null>,
  hostKey: null as string | null,
  revision: 0,
  listeners: new Set<() => void>(),
  saveFails: false,
  releaseFails: false,
  calls: [] as string[],
  update: vi.fn(),
  manage: vi.fn(),
  verify: vi.fn(),
  cancel: vi.fn(),
}));
function notify() {
  mocks.revision++;
  for (const listener of mocks.listeners) listener();
}
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  squashAtomCommandFailure: (result: { cause: Error }) => result.cause,
}));
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => "local",
  usePrimaryEnvironment: () => ({ environmentId: "local", label: "local" }),
  useEnvironment: (id: string) => ({ environmentId: id, label: id }),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  // These interactions exercise a connected machine with settings-write permission.
  useEnvironmentScope: (id: EnvironmentId, scope: string) =>
    id === "local" && scope === AuthSettingsWriteScope,
  useEnvironmentsWithScope: (
    environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
    scope: string,
  ) =>
    new Set(
      environments
        .filter(
          ({ environmentId }) => environmentId === "local" && scope === AuthSettingsWriteScope,
        )
        .map(({ environmentId }) => environmentId),
    ),
  readEnvironmentScope: (id: EnvironmentId, scope: string) =>
    id === "local" && scope === AuthSettingsWriteScope,
}));
vi.mock("~/components/settings/settingsLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/settings/settingsLayout")>()),
  SettingsPageContainer: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/hooks/useSettings")>();
  const { useSyncExternalStore } = await import("react");
  return {
    ...original,
    usePrimarySettingsAvailable: () => true,
    useEnvironmentSettings: () => {
      useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener);
          return () => {
            mocks.listeners.delete(listener);
          };
        },
        () => mocks.revision,
      );
      return { schemaVersion: 1, languages: mocks.preferences };
    },
  };
});
vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  return {
    ...original,
    serverEnvironment: { ...original.serverEnvironment, updateSettings: "update" },
  };
});
vi.mock("~/state/compute", () => ({
  computeEnvironment: {
    runtimeInventory: () => ({ kind: "inventory" }),
    managedRuntime: ({ input }: { input: { languageId: string } }) => ({
      kind: "managed",
      languageId: input.languageId,
    }),
    manageRuntime: "manage",
    verifyRuntime: "verify",
    refreshRuntimeInventory: "refresh",
    cancelManagedRuntime: "cancel",
  },
}));
vi.mock("~/state/query", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await importOriginal<typeof import("~/state/query")>()),
    useEnvironmentQuery: (atom: { kind: string; languageId?: string } | null) => {
      useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener);
          return () => {
            mocks.listeners.delete(listener);
          };
        },
        () => mocks.revision,
      );
      return {
        data:
          atom?.kind === "inventory"
            ? {
                languages: mocks.languages,
                ...(mocks.hostKey ? { hostKey: mocks.hostKey } : {}),
              }
            : atom?.languageId
              ? (mocks.statuses[atom.languageId] ?? null)
              : null,
        isPending: false,
        isSuccess: true,
        error: null,
        refresh: vi.fn(),
      };
    },
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (atom: string) =>
    atom === "update"
      ? mocks.update
      : atom === "manage"
        ? mocks.manage
        : atom === "verify"
          ? mocks.verify
          : atom === "cancel"
            ? mocks.cancel
            : vi.fn(async () => ({ _tag: "Success", value: null })),
}));
// The pages link to each other; these tests check the address, not the navigation.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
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
    children?: ReactNode;
  }) => (
    <a
      href={to.replace(/\$([A-Za-z]+)/g, (_match, key: string) =>
        encodeURIComponent(params?.[key] ?? ""),
      )}
      {...props}
    >
      {children}
    </a>
  ),
}));
import { ComputeLanguagePage } from "./ComputeLanguagePage";
import { ScientificComputingSettings } from "./ScientificComputingSettings";

const managedPath = "/scient/python";
const systemPath = "/system/python";
const automaticRuntimeOption = "scient-runtime:automatic";
const status = (): ComputeManagedRuntimeStatus => ({
  installed: true,
  selection: "managed",
  updateAvailable: false,
  runtimeVersion: "3.12.13",
  toolkitRevision: null,
  generationId: "g1",
  operation: null,
  failureMessage: null,
});
function python(): ComputeLanguageRuntimeInventory {
  return {
    descriptor: {
      languageId: ComputeLanguageId.make("python"),
      displayName: "Python",
      sourceExtensions: [".py"],
      capabilities: [],
    },
    configuredExecutable: null,
    managedRuntime: status(),
    toolkits: [],
    failureMessage: null,
    installations: [
      { executable: managedPath, source: "managed", version: "3.12.13", problem: null },
      { executable: systemPath, source: "path", version: null, problem: null },
    ],
  };
}

const pythonToolkits = () =>
  [
    {
      toolkitId: ComputeToolkitId.make("python-data-and-figures"),
      languageId: ComputeLanguageId.make("python"),
      displayName: "Scientific Python",
      summary: "Data and figures.",
      required: true,
      packageRequirements: [{ name: "numpy", displayName: "NumPy", minimumVersion: null }],
    },
    {
      toolkitId: ComputeToolkitId.make("python-image-analysis"),
      languageId: ComputeLanguageId.make("python"),
      displayName: "Image analysis",
      summary: "Scientific images.",
      required: false,
      packageRequirements: [
        { name: "scikit-image", displayName: "scikit-image", minimumVersion: null },
      ],
    },
  ] as ComputeLanguageRuntimeInventory["toolkits"];

describe("Scientific Computing settings interactions", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    mocks.preferences = { python: { executable: "" } };
    mocks.languages = [python()];
    mocks.statuses = { python: status() };
    mocks.hostKey = null;
    mocks.saveFails = false;
    mocks.releaseFails = false;
    mocks.calls = [];
    mocks.update.mockReset().mockImplementation(async ({ environmentId, input }) => {
      expect(environmentId).toBe("remote");
      mocks.calls.push("save");
      if (mocks.saveFails) return { _tag: "Failure", cause: new Error("Save rejected") };
      mocks.preferences = { ...mocks.preferences, ...input.patch.scientificComputing.languages };
      notify();
      return { _tag: "Success", value: null };
    });
    mocks.manage.mockReset().mockImplementation(async ({ environmentId, input }) => {
      expect(environmentId).toBe("remote");
      mocks.calls.push(input.action);
      if (mocks.releaseFails) return { _tag: "Failure", cause: new Error("Busy operation") };
      const current = mocks.statuses[input.languageId];
      if (current && input.action === "remove") {
        mocks.statuses = {
          ...mocks.statuses,
          [input.languageId]: {
            ...current,
            installed: false,
            selection: "existing",
            runtimeVersion: null,
            toolkitRevision: null,
            generationId: null,
          },
        };
      } else if (current && ["use-managed", "use-existing"].includes(input.action))
        mocks.statuses = {
          ...mocks.statuses,
          [input.languageId]: {
            ...current,
            selection: input.action === "use-managed" ? "managed" : "existing",
          },
        };
      notify();
      return { _tag: "Success", value: mocks.statuses[input.languageId] };
    });
    mocks.verify.mockReset();
    mocks.cancel.mockReset().mockResolvedValue({ _tag: "Success", value: null });
    window.localStorage.clear();
    _fixture.container = document.createElement("div");
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    vi.unstubAllGlobals();
  }
  /** One language's page, as opened from the overview. */
  const render = async (_fixture: _Fixture, languageId = "python") => {
    await act(
      async () =>
        await _fixture.root0.rerender(
          <ComputeLanguagePage
            languageId={languageId}
            environmentId={EnvironmentId.make("remote")}
          />,
        ),
    );
  };
  /** Every language at a glance. */
  const renderOverview = async (_fixture: _Fixture) => {
    await act(
      async () =>
        await _fixture.root0.rerender(
          <ScientificComputingSettings environmentId={EnvironmentId.make("remote")} />,
        ),
    );
  };
  const runtimeSelect = (_fixture: _Fixture, languageName = "Python") => {
    const match = _fixture.container.querySelector<HTMLElement>(
      `[data-slot="select-trigger"][aria-label="Choose ${languageName} runtime"]`,
    );
    expect(match, `Choose ${languageName} runtime`).toBeDefined();
    return match!;
  };
  const runtimeValue = (_fixture: _Fixture, languageName = "Python") =>
    runtimeSelect(_fixture, languageName).getAttribute("data-compute-runtime");
  const chooseRuntime = async (_fixture: _Fixture, path: string, languageName = "Python") => {
    const picker = runtimeSelect(_fixture, languageName);
    await act(() => picker.click());
    const item = [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')].find(
      (node) => node.getAttribute("data-compute-runtime") === path,
    );
    expect(item, `runtime option ${path}`).toBeDefined();
    await act(async () => {
      item!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const button = (_fixture: _Fixture, label: string, scope: ParentNode = _fixture.container) => {
    const match = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === label,
    );
    expect(match, label).toBeDefined();
    return match!;
  };
  const click = async (_fixture: _Fixture, label: string, scope?: ParentNode) => {
    await act(async () => {
      button(_fixture, label, scope).click();
      await Promise.resolve();
    });
  };
  const openMaintenance = async (_fixture: _Fixture, languageName: string) => {
    const trigger = _fixture.container.querySelector<HTMLButtonElement>(
      `[aria-label="More ${languageName} actions"]`,
    );
    expect(trigger, `More ${languageName} actions`).toBeDefined();
    await act(async () => trigger!.click());
  };
  const menuItem = (label: string) => {
    const match = [...document.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')].find(
      (node) => node.textContent?.trim() === label,
    );
    expect(match, label).toBeDefined();
    return match!;
  };
  const clickMenuItem = async (label: string) => {
    await act(async () => menuItem(label).click());
  };
  /** The confirmation a menu item opens, once it has mounted. */
  const confirmation = async () => {
    const find = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
    await vi.waitFor(() => expect(find()).not.toBeNull());
    return find()!;
  };

  const installationRow = (_fixture: _Fixture, executable: string) => {
    const control = [...document.querySelectorAll<HTMLElement>("[data-compute-installation]")].find(
      (node) => node.dataset.computeInstallation === executable,
    );
    expect(control, executable).toBeDefined();
    return control!.closest<HTMLElement>("[data-slot=settings-row]")!;
  };
  const foundCard = () => document.querySelector<HTMLElement>('[data-slot="dialog-popup"]');
  const openFound = async (_fixture: _Fixture, languageId = "python") => {
    if (foundCard() !== null) return;
    const opener = _fixture.container.querySelector<HTMLButtonElement>(
      `#${languageId}-found [aria-haspopup="dialog"]`,
    );
    expect(opener, `${languageId} found on this computer`).toBeDefined();
    await act(() => opener!.click());
    await vi.waitFor(() => expect(foundCard()).not.toBeNull());
  };
  const closeFound = async (_fixture: _Fixture) => {
    const close = foundCard()?.querySelector<HTMLButtonElement>('[aria-label="Close"]');
    if (close) await act(() => close.click());
    await vi.waitFor(() => expect(foundCard()).toBeNull());
  };
  /** The Runtime row's Test, shown once the language is ready. */
  const testRuntime = async (_fixture: _Fixture, languageName = "Python") => {
    const test = _fixture.container.querySelector<HTMLButtonElement>(
      `[aria-label="Test ${languageName}"]`,
    );
    expect(test, `Test ${languageName}`).toBeDefined();
    await act(async () => {
      test!.click();
      await Promise.resolve();
    });
  };
  /** A found installation's own Test. */
  const testInstallation = async (_fixture: _Fixture, executable: string) => {
    const test = installationRow(_fixture, executable).querySelector<HTMLButtonElement>(
      'button[aria-label^="Test "]',
    );
    expect(test, `Test ${executable}`).toBeDefined();
    await act(async () => {
      test!.click();
      await Promise.resolve();
    });
  };
  const typePath = async (_fixture: _Fixture, value: string, languageName = "Python") => {
    const input = document.querySelector<HTMLInputElement>(
      `input[aria-label="${languageName} program path"]`,
    )!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  };
  const openInstallation = async (_fixture: _Fixture, executable: string) => {
    await act(() =>
      installationRow(_fixture, executable)
        .querySelector<HTMLButtonElement>("[data-slot=menu-trigger]")!
        .click(),
    );
  };

  it("tests a non-default installation read-only and shares its observed version with the picker", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.verify.mockImplementation(async ({ input }) => ({
      _tag: "Success",
      value: {
        profile: { executable: input.executable, languageVersion: "3.14.6" },
        readiness: "ready",
        connection: "verified",
      },
    }));
    await render(_fixture);
    await openFound(_fixture);
    expect(installationRow(_fixture, systemPath).textContent).not.toContain("3.14.6");
    await openInstallation(_fixture, systemPath);
    expect(
      [...document.querySelectorAll("[data-slot=menu-item]")].map((item) =>
        item.textContent?.trim(),
      ),
    ).toEqual(["Copy path"]);
    await act(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    await openFound(_fixture);
    await testInstallation(_fixture, systemPath);
    expect(mocks.verify).toHaveBeenCalledWith({
      environmentId: "remote",
      input: { cwd: null, languageId: "python", executable: systemPath },
    });
    expect(installationRow(_fixture, systemPath).textContent).toContain("3.14.6");
    expect(installationRow(_fixture, systemPath).textContent).toContain("Test passed");
    expect(runtimeValue(_fixture)).toBe(managedPath);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.manage).not.toHaveBeenCalled();
    await closeFound(_fixture);
    await act(() => runtimeSelect(_fixture).click());
    expect(
      [...document.querySelectorAll("[data-slot=select-item]")].find(
        (item) => item.getAttribute("data-compute-runtime") === systemPath,
      )?.textContent,
    ).toContain("3.14.6");
  });

  it("keeps an unavailable custom installation visible and forgets only its saved reference", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const path = "/missing/python";
    mocks.preferences.python = { executable: path };
    mocks.statuses.python = { ...status(), selection: "existing" };
    mocks.languages = [
      {
        ...python(),
        configuredExecutable: path,
        installations: [
          {
            executable: path,
            source: "configured",
            configured: true,
            version: null,
            problem: "Executable not found",
          },
          ...python().installations,
        ],
      },
    ];
    await render(_fixture);
    expect(runtimeValue(_fixture)).toBe(path);
    await openFound(_fixture);
    expect(installationRow(_fixture, path).textContent).toContain("Executable not found");
    expect(installationRow(_fixture, path).querySelector('button[aria-label^="Test "]')).toBeNull();
    await openInstallation(_fixture, path);
    await clickMenuItem("Forget path");
    expect(mocks.preferences.python?.executable).toBe("");
    expect(mocks.calls).toEqual(["save"]);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("shows and forgets only this machine's choice", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const path = "/opt/conda/envs/lab/bin/python";
    mocks.hostKey = "host-a";
    mocks.preferences.python = {
      executable: "",
      selections: { "host-a": path, "host-b": "/other/python" },
    };
    mocks.statuses.python = { ...status(), selection: "existing" };
    mocks.languages = [
      {
        ...python(),
        configuredExecutable: path,
        installations: [
          {
            executable: path,
            source: "configured",
            configured: true,
            version: null,
            problem: null,
          },
          ...python().installations,
        ],
      },
    ];
    await render(_fixture);
    expect(runtimeValue(_fixture)).toBe(path);
    await openFound(_fixture);
    expect(installationRow(_fixture, path).textContent).toContain("In use");
    await openInstallation(_fixture, path);
    await clickMenuItem("Forget path");
    expect(mocks.preferences.python).toEqual({
      executable: "",
      selections: { "host-a": "" },
    });
  });

  it("keeps the custom draft and previous default when saving fails", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.saveFails = true;
    await render(_fixture);
    await openFound(_fixture);
    await typePath(_fixture, "/new/python");
    await closeFound(_fixture);
    expect(document.querySelector('input[aria-label="Python program path"]')).toBeNull();
    await openFound(_fixture);
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Python program path"]')!.value,
    ).toBe("/new/python");
    expect(mocks.update).not.toHaveBeenCalled();
    await click(_fixture, "Use", foundCard()!);
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Python program path"]')!.value,
    ).toBe("/new/python");
    expect(mocks.preferences.python?.executable).toBe("");
    expect(runtimeValue(_fixture)).toBe(managedPath);
    expect(mocks.manage).not.toHaveBeenCalled();
  });

  it("does not turn a MATLAB installation test into a helper retarget or a default change", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const selected = "/MATLAB-A/bin/matlab";
    const other = "/MATLAB-B/bin/matlab";
    const helper = { ...status(), installationExecutable: selected };
    mocks.preferences = { matlab: { executable: selected } };
    mocks.statuses = { matlab: helper };
    mocks.languages = [
      {
        ...python(),
        descriptor: {
          ...python().descriptor,
          languageId: ComputeLanguageId.make("matlab"),
          displayName: "MATLAB",
        },
        configuredExecutable: selected,
        managedRuntime: helper,
        installations: [
          {
            executable: selected,
            source: "conventional",
            configured: true,
            version: "R2026a",
            problem: null,
          },
          { executable: other, source: "conventional", version: "R2025b", problem: null },
        ],
      },
    ];
    mocks.verify.mockResolvedValue({
      _tag: "Success",
      value: { readiness: "ready", connection: "verified" },
    });
    await render(_fixture, "matlab");
    await openFound(_fixture, "matlab");
    await testInstallation(_fixture, other);
    expect(mocks.verify).toHaveBeenCalledWith({
      environmentId: "remote",
      input: { cwd: null, languageId: "matlab", executable: other },
    });
    expect(runtimeValue(_fixture, "MATLAB")).toBe(selected);
    expect(mocks.manage).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(installationRow(_fixture, selected).textContent).toContain("In use");
    expect(installationRow(_fixture, other).textContent).not.toContain("In use");
    expect(_fixture.container.querySelector("#matlab-managed-runtime")!.textContent).toContain(
      "MATLAB connection",
    );
    expect(_fixture.container.querySelector("#matlab-managed-runtime")!.textContent).not.toContain(
      "In use",
    );
  });

  it("ignores an external runtime test's late metadata after refresh", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let finish!: (result: unknown) => void;
    mocks.verify.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render(_fixture);
    await openFound(_fixture);
    await testInstallation(_fixture, systemPath);
    await act(() =>
      _fixture.container
        .querySelector<HTMLButtonElement>('[aria-label="Refresh scientific runtimes"]')!
        .click(),
    );
    await act(async () =>
      finish({
        _tag: "Success",
        value: {
          readiness: "ready",
          connection: "verified",
          profile: { executable: systemPath, languageVersion: "3.14.6" },
        },
      }),
    );
    expect(installationRow(_fixture, systemPath).textContent).toContain("Python · System");
    expect(installationRow(_fixture, systemPath).textContent).not.toContain("Test passed");
    expect(_fixture.container.textContent).not.toContain("3.14.6");
  });

  it("sets up managed Python beside a working system runtime without switching it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const uninstalled = {
      ...status(),
      installed: false,
      selection: "existing" as const,
      generationId: null,
      runtimeVersion: null,
      toolkitIds: [],
    };
    mocks.preferences.python = { executable: systemPath };
    mocks.statuses.python = uninstalled;
    mocks.languages = [
      {
        ...python(),
        configuredExecutable: systemPath,
        managedRuntime: uninstalled,
        installations: [
          { executable: systemPath, source: "path", version: "3.12.13", problem: null },
        ],
        toolkits: pythonToolkits(),
      },
    ];
    await render(_fixture);
    // Toolkits belong to Scient-managed Python, so they wait until it is set up.
    expect(_fixture.container.querySelector("#scientific-computing-toolkits")).toBeNull();
    expect(_fixture.container.querySelector('[aria-label="Download Image analysis"]')).toBeNull();
    await click(_fixture, "Set up", _fixture.container.querySelector("#python-runtime")!);
    expect(mocks.manage).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        languageId: "python",
        action: "install",
        toolkitIds: ["python-data-and-figures"],
        selectionAfterInstall: "existing",
      },
    });
    expect(mocks.calls).toEqual(["install"]);
    expect(mocks.preferences.python?.executable).toBe(systemPath);
  });

  it("lets Scient-managed Python become the default when set up from Automatic", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const uninstalled = {
      ...status(),
      installed: false,
      selection: "existing" as const,
      generationId: null,
      runtimeVersion: null,
      toolkitIds: [],
    };
    mocks.statuses.python = uninstalled;
    mocks.languages = [
      {
        ...python(),
        managedRuntime: uninstalled,
        installations: [
          { executable: systemPath, source: "path", version: "3.12.13", problem: null },
        ],
        toolkits: pythonToolkits(),
      },
    ];
    await render(_fixture);
    await click(_fixture, "Set up", _fixture.container.querySelector("#python-runtime")!);
    expect(mocks.manage).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        languageId: "python",
        action: "install",
        toolkitIds: ["python-data-and-figures"],
      },
    });
    expect(mocks.calls).toEqual(["install"]);
    expect(mocks.preferences.python?.executable).toBe("");
  });

  it("downloads each Toolkit immediately without changing runtime selection", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const installed = {
      ...status(),
      selection: "existing" as const,
      toolkitIds: [ComputeToolkitId.make("python-data-and-figures")],
    };
    mocks.statuses.python = installed;
    mocks.languages = [{ ...python(), managedRuntime: installed, toolkits: pythonToolkits() }];
    await render(_fixture);
    expect(_fixture.container.textContent).not.toContain("Apply changes");
    expect(_fixture.container.textContent).not.toContain("Discard");
    expect(_fixture.container.querySelector('[aria-label="Include Image analysis"]')).toBeNull();
    await click(_fixture, "Download");
    expect(mocks.manage).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        languageId: "python",
        action: "update",
        toolkitIds: ["python-data-and-figures", "python-image-analysis"],
      },
    });
    expect(mocks.statuses.python?.selection).toBe("existing");
    expect(mocks.update).not.toHaveBeenCalled();
    expect(button(_fixture, "Download")).toBeDefined();
  });

  it("removes only the selected Toolkit and keeps all other installed Toolkit ids", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const installed = {
      ...status(),
      toolkitIds: ["python-data-and-figures", "python-image-analysis", "python-other"].map((id) =>
        ComputeToolkitId.make(id),
      ),
    };
    mocks.statuses.python = installed;
    mocks.languages = [{ ...python(), managedRuntime: installed, toolkits: pythonToolkits() }];
    await render(_fixture);
    await act(() =>
      _fixture.container
        .querySelector<HTMLButtonElement>('[aria-label="Manage Image analysis"]')!
        .click(),
    );
    await act(() => menuItem("Remove").click());
    expect(mocks.manage).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        languageId: "python",
        action: "update",
        toolkitIds: ["python-data-and-figures", "python-other"],
      },
    });
    expect(_fixture.container.textContent).toContain("Installed");
  });

  it("keeps progress inline and accepts another Toolkit while a build is running", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const kits = pythonToolkits();
    const image = kits[1]!;
    const second = {
      ...image,
      toolkitId: ComputeToolkitId.make("python-large-data"),
      displayName: "Large data",
    };
    const installed: ComputeManagedRuntimeStatus = {
      ...status(),
      toolkitIds: [kits[0]!.toolkitId],
      toolkitChanges: [
        { toolkitId: image.toolkitId, install: true, state: "running", error: null },
      ],
      operation: {
        operationId: "build",
        action: "update",
        phase: "installing-packages",
        startedAt: "2026-09-16T00:00:00.000Z",
        downloadedBytes: null,
        totalBytes: null,
      },
    };
    mocks.statuses.python = installed;
    mocks.languages = [{ ...python(), managedRuntime: installed, toolkits: [...kits, second] }];
    await render(_fixture);
    expect(_fixture.container.querySelectorAll('[data-compute-notice="block"]')).toHaveLength(0);
    expect(
      _fixture.container.querySelectorAll(
        '[role="status"][aria-label="Image analysis: Installing…"]',
      ),
    ).toHaveLength(1);
    expect(button(_fixture, "Download").disabled).toBe(false);
    await click(_fixture, "Download");
    expect(mocks.manage).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        languageId: "python",
        action: "update",
        toolkitChange: { toolkitId: second.toolkitId, action: "install" },
      },
    });
    let finishCancellation!: () => void;
    mocks.manage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCancellation = () =>
            resolve({ _tag: "Success", value: { ...installed, toolkitChanges: [] } });
        }),
    );
    const cancelToolkit = _fixture.container.querySelector<HTMLButtonElement>(
      '[aria-label="Cancel Image analysis"]',
    )!;
    const previousCalls = mocks.manage.mock.calls.length;
    await act(() => {
      cancelToolkit.click();
      cancelToolkit.click();
    });
    expect(mocks.manage).toHaveBeenCalledTimes(previousCalls + 1);
    expect(cancelToolkit.disabled).toBe(true);
    expect(
      _fixture.container.querySelector('[role="status"][aria-label="Image analysis: Cancelling…"]'),
    ).not.toBeNull();
    expect(mocks.manage).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        languageId: "python",
        action: "update",
        toolkitChange: { toolkitId: image.toolkitId, action: "cancel" },
      },
    });
    expect(mocks.cancel).not.toHaveBeenCalled();
    await act(() => finishCancellation());
    expect(_fixture.container.querySelector('[aria-label="Cancel Image analysis"]')).toBeNull();
    expect(_fixture.container.textContent).toContain("Cancelling…");
    expect(button(_fixture, "Cancel").disabled).toBe(true);
    await act(() => {
      mocks.statuses.python = { ...installed, toolkitChanges: [], operation: null };
      notify();
    });
    expect(_fixture.container.textContent).not.toContain("Cancelling…");
  });

  it("shows server-owned queued and failed rows on first mount and retries the exact intent", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const kits = pythonToolkits();
    const image = kits[1]!;
    const installed: ComputeManagedRuntimeStatus = {
      ...status(),
      toolkitIds: [kits[0]!.toolkitId],
      toolkitChanges: [{ toolkitId: image.toolkitId, install: true, state: "queued", error: null }],
    };
    mocks.statuses.python = installed;
    mocks.languages = [{ ...python(), managedRuntime: installed, toolkits: kits }];
    await render(_fixture);
    expect(_fixture.container.textContent).toContain("Queued");
    await act(() => {
      mocks.statuses.python = {
        ...installed,
        toolkitChanges: [
          { toolkitId: image.toolkitId, install: true, state: "failed", error: "Download failed" },
        ],
      };
      notify();
    });
    await click(_fixture, "Retry");
    expect(mocks.manage).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: {
        languageId: "python",
        action: "update",
        toolkitChange: { toolkitId: image.toolkitId, action: "install" },
      },
    });
  });

  it("treats Test passed as a started-and-closed session, not a metadata probe", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.verify.mockImplementation(async ({ environmentId, input }) => {
      expect(environmentId).toBe("remote");
      mocks.calls.push("verify");
      return {
        _tag: "Success",
        value: {
          profile: {
            languageId: input.languageId,
            source: "managed",
            executable: input.executable,
            languageVersion: "3.12.13",
            architecture: null,
            displayName: "Python",
          },
          readiness: "ready",
          connection: "verified",
          missingRequirements: [],
          packages: [],
          message: "Connection verified. The test session was closed.",
        },
      };
    });
    await render(_fixture);
    await testRuntime(_fixture);
    expect(mocks.calls).toEqual(["verify"]);
    expect(_fixture.container.querySelector('[role="status"]')?.textContent).toBe("Test passed");
    expect(mocks.manage).not.toHaveBeenCalled();
    await act(() => {
      mocks.statuses.python = { ...status() };
      notify();
    });
    expect(_fixture.container.querySelector('[role="status"]')?.textContent).toBe("Test passed");
    await act(() =>
      _fixture.container
        .querySelector<HTMLButtonElement>('[aria-label="Refresh scientific runtimes"]')!
        .click(),
    );
    expect(_fixture.container.textContent).not.toContain("Test passed");
    expect(
      _fixture.container.querySelector<HTMLButtonElement>(
        '[aria-label="More Python runtime actions"]',
      )!,
    ).toBeDefined();
    expect(mocks.verify).toHaveBeenCalledOnce();
    await testRuntime(_fixture);
    expect(_fixture.container.querySelector('[role="status"]')?.textContent).toBe("Test passed");
    await act(() => {
      mocks.statuses.python = { ...status(), generationId: "replacement-helper" };
      notify();
    });
    expect(_fixture.container.textContent).not.toContain("Test passed");
    await act(() => {
      mocks.statuses.python = status();
      notify();
    });
    expect(_fixture.container.textContent).not.toContain("Test passed");
  });

  it("recovers from a rejected verification request", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // Commands settle a lost connection into a Failure result; they never reject.
    mocks.verify.mockResolvedValueOnce({ _tag: "Failure", cause: new Error("Connection lost") });
    await render(_fixture);
    await testRuntime(_fixture);
    expect(button(_fixture, "Test failed").getAttribute("aria-label")).toContain("Connection lost");
    expect(button(_fixture, "Test failed").disabled).toBe(false);
  });

  it("does not treat a Python probe as Test passed or send people to Repair", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.verify.mockImplementation(async () => ({
      _tag: "Success",
      value: {
        profile: {
          languageId: "python",
          source: "managed",
          executable: managedPath,
          languageVersion: "3.12.13",
          architecture: null,
          displayName: "Python",
        },
        readiness: "ready",
        missingRequirements: [],
        packages: [],
        message: null,
      },
    }));
    await render(_fixture);
    await testRuntime(_fixture);
    expect(_fixture.container.textContent).not.toContain("Test passed");
    expect(button(_fixture, "Test failed").getAttribute("aria-label")).toContain(
      "The connection could not be verified",
    );
    expect(mocks.manage).not.toHaveBeenCalled();
  });

  it("surfaces one update action for an older selected managed toolkit", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.statuses.python = { ...status(), updateAvailable: true };
    mocks.languages = [{ ...python(), managedRuntime: mocks.statuses.python }];
    await renderOverview(_fixture);
    expect(
      _fixture.container.querySelector('li[data-compute-language="python"]')?.textContent,
    ).toContain("3.12.13");
    await render(_fixture);
    expect(
      [..._fixture.container.querySelectorAll("button")].filter(
        (candidate) => candidate.textContent?.trim() === "Update",
      ),
    ).toHaveLength(1);
    await click(_fixture, "Update");
    expect(mocks.calls).toEqual(["update"]);
  });

  it("restores cancellation after a failed request and does not mark later operations as cancelling", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const running: ComputeManagedRuntimeStatus = {
      ...status(),
      operation: {
        operationId: "first-build",
        action: "update",
        phase: "verifying",
        startedAt: "2026-09-17T00:00:00.000Z",
        downloadedBytes: null,
        totalBytes: null,
      },
    };
    mocks.statuses.python = running;
    mocks.languages = [{ ...python(), managedRuntime: running }];
    mocks.cancel.mockResolvedValueOnce({
      _tag: "Failure",
      cause: new Error("Cancellation request failed"),
    });
    await render(_fixture);
    await click(_fixture, "Cancel");
    expect(_fixture.container.textContent).not.toContain("Cancelling…");
    expect(button(_fixture, "Cancel").disabled).toBe(false);
    expect(_fixture.container.textContent).toContain("Cancellation failed");
    await click(_fixture, "Cancel");
    expect(mocks.cancel).toHaveBeenCalledTimes(2);
    expect(_fixture.container.textContent).toContain("Cancelling…");
    await act(() => {
      mocks.statuses.python = {
        ...running,
        operation: { ...running.operation!, operationId: "second-build" },
      };
      notify();
    });
    expect(_fixture.container.textContent).not.toContain("Cancelling…");
    expect(button(_fixture, "Cancel").disabled).toBe(false);
    await click(_fixture, "Cancel");
    expect(mocks.cancel).toHaveBeenCalledTimes(3);
  });

  it("selects system Python by saving first and releasing managed precedence exactly once", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await chooseRuntime(_fixture, systemPath);
    await chooseRuntime(_fixture, systemPath);
    expect(mocks.calls).toEqual(["save", "use-existing"]);
    expect(mocks.preferences.python?.executable).toBe(systemPath);
    expect(runtimeValue(_fixture)).toBe(systemPath);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("does not switch or release managed Python when saving fails", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.saveFails = true;
    await render(_fixture);
    await chooseRuntime(_fixture, systemPath);
    expect(mocks.calls).toEqual(["save"]);
    expect(runtimeValue(_fixture)).toBe(managedPath);
    expect(_fixture.container.textContent).toContain("Settings were not saved");
  });

  it("keeps the real managed default when release fails and allows retry", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.releaseFails = true;
    await render(_fixture);
    await chooseRuntime(_fixture, systemPath);
    expect(runtimeValue(_fixture)).toBe(managedPath);
    expect(_fixture.container.textContent).toContain("still selected");
    mocks.releaseFails = false;
    await chooseRuntime(_fixture, systemPath);
    expect(runtimeValue(_fixture)).toBe(systemPath);
    expect(_fixture.container.textContent).not.toContain("still selected");
  });

  it("resets automatic discovery without leaving managed precedence active", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.preferences.python = { executable: "/old/python" };
    await render(_fixture);
    await chooseRuntime(_fixture, automaticRuntimeOption);
    expect(mocks.calls).toEqual(["save", "use-existing"]);
    expect(mocks.preferences.python?.executable).toBe("");
    expect(runtimeValue(_fixture)).toBe(systemPath);
  });

  it("does not save a custom path on blur or closing the list; saves only on explicit submission", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await openFound(_fixture);
    const input = await typePath(_fixture, "/custom/python");
    await act(() => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.blur();
    });
    expect(mocks.update).not.toHaveBeenCalled();
    // Closing the list is the way out now; it must not save either.
    await closeFound(_fixture);
    expect(mocks.update).not.toHaveBeenCalled();
    await openFound(_fixture);
    const next = await typePath(_fixture, "/custom/python");
    await act(() =>
      next.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(mocks.preferences.python?.executable).toBe("/custom/python");
    expect(mocks.calls).toEqual(["save", "use-existing"]);
  });

  it("ties helper maintenance to the selected MATLAB, not an inventory of rows", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const a = "/MATLAB-A/bin/matlab";
    const b = "/MATLAB-B/bin/matlab";
    const helper = {
      ...status(),
      displayName: "MATLAB connection helper",
      installationExecutable: a,
    };
    mocks.preferences = { matlab: { executable: b } };
    mocks.statuses = { matlab: helper };
    mocks.languages = [
      {
        ...python(),
        descriptor: {
          ...python().descriptor,
          languageId: ComputeLanguageId.make("matlab"),
          displayName: "MATLAB",
        },
        managedRuntime: helper,
        configuredExecutable: b,
        installations: [
          { executable: a, source: "conventional", version: "R2025b", problem: null },
          {
            executable: b,
            source: "conventional",
            version: "R2026a",
            problem: null,
            configured: true,
          },
        ],
      },
    ];
    await render(_fixture, "matlab");
    expect(_fixture.container.textContent).toContain("Set up connection");
    await openMaintenance(_fixture, "MATLAB connection");
    expect(menuItem("Remove").getAttribute("aria-label")).toBe("Remove MATLAB connection helper");
    expect(document.body.textContent).not.toContain("Rebuild connection");
    await openMaintenance(_fixture, "MATLAB connection");
    await chooseRuntime(_fixture, a, "MATLAB");
    expect(mocks.calls).toEqual(["save"]);
    expect(_fixture.container.textContent).not.toContain("Set up connection");
    await openMaintenance(_fixture, "MATLAB connection");
    expect(menuItem("Rebuild").getAttribute("aria-label")).toBe("Rebuild MATLAB connection");
  });

  it("repairs a helper for the newly selected MATLAB instead of activating a stale helper", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const previousMatlab = "/MATLAB-A/bin/matlab";
    const selectedMatlab = "/MATLAB-B/bin/matlab";
    const helper = {
      ...status(),
      displayName: "MATLAB connection helper",
      installationExecutable: previousMatlab,
      selection: "existing" as const,
    };
    mocks.preferences = { matlab: { executable: selectedMatlab } };
    mocks.statuses = { matlab: helper };
    mocks.languages = [
      {
        ...python(),
        descriptor: {
          ...python().descriptor,
          languageId: ComputeLanguageId.make("matlab"),
          displayName: "MATLAB",
        },
        managedRuntime: helper,
        configuredExecutable: selectedMatlab,
        installations: [
          {
            executable: selectedMatlab,
            source: "conventional",
            version: "R2026a",
            problem: null,
          },
        ],
      },
    ];
    await render(_fixture, "matlab");
    await openMaintenance(_fixture, "MATLAB connection");
    await clickMenuItem("Set up Scient connection");
    expect(mocks.calls).toEqual(["repair"]);
    expect(mocks.calls).not.toContain("use-managed");
  });

  it("requires confirmation before removal and keeps cancellation non-mutating", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture);
    await openMaintenance(_fixture, "Python runtime");
    await clickMenuItem("Remove");
    expect(mocks.manage).not.toHaveBeenCalled();
    const dialog = await confirmation();
    expect(dialog.textContent).toContain(
      "System installations and project environments are untouched",
    );
    await click(_fixture, "Cancel", dialog);
    expect(mocks.manage).not.toHaveBeenCalled();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
