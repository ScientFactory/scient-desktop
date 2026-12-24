import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { type ReactNode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import type { ScientLatexToolchainReport } from "@t3tools/contracts/scientLatex";

const mocks = vi.hoisted(() => ({
  report: null as ScientLatexToolchainReport | null,
  target: null as string | null,
  /** `undefined`: no settings scope; `null`: a scope with no connected environment. */
  scopeEnvironmentId: undefined as string | null | undefined,
  readToolchain: vi.fn(),
  install: vi.fn(),
  pandocEnvironments: [] as string[],
  pandocRefresh: vi.fn(),
}));
vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => "local",
  usePrimaryEnvironment: () => ({ environmentId: "local", label: "local" }),
  useEnvironment: (id: string) => ({ environmentId: id, label: id }),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: (targets: { environmentId: string }[]) =>
    new Set(targets.map((target) => target.environmentId)),
}));
vi.mock("~/components/settings/settingsLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/settings/settingsLayout")>()),
  SettingsPageContainer: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  useSettingsSearchTargetId: () => mocks.target,
}));
vi.mock("~/components/settings/SettingsScopeContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/settings/SettingsScopeContext")>()),
  useOptionalSettingsScope: () =>
    mocks.scopeEnvironmentId === undefined
      ? null
      : {
          environment:
            mocks.scopeEnvironmentId === null ? null : { environmentId: mocks.scopeEnvironmentId },
          connectedEnvironments:
            mocks.scopeEnvironmentId === null ? [] : [{ environmentId: mocks.scopeEnvironmentId }],
          scope: { kind: "environment" },
          targets: [],
        },
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  usePrimarySettingsAvailable: () => true,
}));
vi.mock("../latex/client", () => ({
  readLatexToolchain: mocks.readToolchain,
  requestLatexToolchainInstall: mocks.install,
}));
vi.mock("../wordExport/usePandocTool", () => ({
  usePandocTool: (environmentId: string) => {
    mocks.pandocEnvironments.push(environmentId);
    return {
      status: null,
      view: { kind: "ready", detail: "", actionLabel: null, busy: false },
      act: vi.fn(),
      refresh: mocks.pandocRefresh,
    };
  },
}));
import { DocumentsSettings } from "./DocumentsSettings";

const report = (
  overrides: Partial<ScientLatexToolchainReport> = {},
): ScientLatexToolchainReport => ({
  kind: "latexmk",
  executable: "/Library/TeX/texbin/latexmk",
  version: "4.85",
  probedAtEpochMs: 1,
  source: "system",
  canInstallManaged: true,
  compilers: [
    { compiler: "pdflatex", available: true, executable: "pdflatex", version: "3.141592653" },
    { compiler: "xelatex", available: true, executable: "xelatex", version: "0.999997" },
    { compiler: "lualatex", available: false, executable: null, version: null },
  ],
  ...overrides,
});

describe("Settings ▸ Documents", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    localStorage.clear();
    mocks.report = report();
    mocks.pandocEnvironments = [];
    mocks.pandocRefresh.mockReset();
    mocks.target = null;
    mocks.scopeEnvironmentId = "remote";
    mocks.readToolchain.mockReset().mockImplementation(async () => mocks.report);
    mocks.install.mockReset().mockResolvedValue({
      state: "downloading",
      version: "2026.08",
      bytesReceived: null,
      totalBytes: null,
      failureReason: null,
      updatedAtEpochMs: 2,
    });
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
  const render = async (_fixture: _Fixture) => {
    await act(async () => {
      await _fixture.root0.rerender(<DocumentsSettings />);
      await Promise.resolve();
    });
  };
  const installButton = (_fixture: _Fixture) =>
    [
      ..._fixture.container.querySelectorAll<HTMLButtonElement>(
        "#latex-installation button, #latex-additional-compilers button",
      ),
    ].find((node) => node.textContent?.startsWith("Install"));
  const missing = () => {
    const { source: _source, ...found } = report();
    return { ...found, kind: null, executable: null, version: null, compilers: [] };
  };
  const select = (_fixture: _Fixture, label: string) =>
    _fixture.container.querySelector<HTMLElement>(
      `[data-slot="select-trigger"][aria-label="${label}"]`,
    )!;
  const choose = async (_fixture: _Fixture, label: string, option: string) => {
    await act(() => select(_fixture, label).click());
    const item = [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')].find(
      (node) => node.textContent === option,
    );
    expect(item, option).toBeDefined();
    await act(async () => {
      item!.click();
      await Promise.resolve();
    });
  };
  const stored = (key: string) => {
    const value = localStorage.getItem(key);
    return value === null ? null : JSON.parse(value);
  };

  // regression: c8699e134b feat(documents): add visual LaTeX authoring and reusable templates
  it("keeps compiler preferences editable offline without claiming server availability", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.scopeEnvironmentId = null;
    await render(_fixture);
    expect(_fixture.container.querySelector("#latex-installation")?.textContent).toContain(
      "Offline",
    );
    await choose(
      _fixture,
      "Default compiler for new documents",
      "XeLaTeX (recommended for Hebrew)",
    );
    expect(stored("scient.newDocumentCompiler")).toBe("xelatex");
    await act(async () => await _fixture.root0.unmount());
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
    await render(_fixture);
    expect(select(_fixture, "Default compiler for new documents").textContent).toBe(
      "XeLaTeX (recommended for Hebrew)",
    );
    expect(mocks.readToolchain).not.toHaveBeenCalled();
  });

  it("installs tools only after an explicit action, not mounting or changing the default", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.report = missing();
    await render(_fixture);
    expect(installButton(_fixture)).toBeDefined();
    expect(mocks.install).not.toHaveBeenCalled();
    await choose(
      _fixture,
      "Default compiler for new documents",
      "XeLaTeX (recommended for Hebrew)",
    );
    expect(mocks.install).not.toHaveBeenCalled();
    await choose(_fixture, "Default compiler for new documents", "Automatic");
    expect(mocks.install).not.toHaveBeenCalled();
    await act(async () => installButton(_fixture)!.click());
    expect(mocks.install).toHaveBeenCalledWith("remote");
    expect(
      _fixture.container.querySelector("#latex-installation [role=status]")?.textContent,
    ).toContain("Downloading");
    expect(installButton(_fixture)).toBeUndefined();
  });

  it("does not stay busy when the install cannot even be asked for", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.report = missing();
    mocks.install.mockImplementation(() => {
      throw new Error("This server is not connected.");
    });
    await render(_fixture);
    await act(async () => {
      installButton(_fixture)!.click();
      await Promise.resolve();
    });
    const row = _fixture.container.querySelector("#latex-installation")!;
    expect(row.textContent).toContain("This server is not connected.");
    expect(row.querySelector("[role=alert]")).not.toBeNull();
    const retry = row.querySelector<HTMLButtonElement>("button")!;
    await act(async () => retry.click());
    expect(mocks.install).toHaveBeenCalledTimes(2);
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
