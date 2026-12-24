import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  readSettings: vi.fn(),
  updateSettings: vi.fn(),
  query: vi.fn(),
  updateAtom: {},
  known: true,
  refreshRuntimeInventory: vi.fn(),
}));
vi.mock("~/state/environments", () => ({
  usePrimaryEnvironmentId: () => "local-server",
  useEnvironment: (id: string) => (mocks.known ? { environmentId: id, label: id } : null),
}));
vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentSettings: (id: string) => {
    mocks.readSettings(id);
    return { schemaVersion: 1, languages: {} };
  },
}));
vi.mock("~/state/server", () => ({
  serverEnvironment: { updateSettings: mocks.updateAtom },
  providersByEnvironmentIgnoringCheckedAtAtom: {},
}));
vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);
vi.mock("~/state/compute", () => ({
  computeEnvironment: {
    runtimeInventory: (target: unknown) => {
      mocks.query(target);
      return {};
    },
    refreshRuntimeInventory: mocks.refreshRuntimeInventory,
    managedRuntime: () => null,
    verifyRuntime: {},
    manageRuntime: {},
    cancelManagedRuntime: {},
  },
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data:
      atom === null
        ? null
        : {
            languages: [
              {
                descriptor: {
                  languageId: "matlab",
                  displayName: "MATLAB",
                  sourceExtensions: [".m"],
                  capabilities: [],
                },
                configuredExecutable: null,
                managedRuntime: null,
                toolkits: [],
                installations: [
                  {
                    executable: "/matlab",
                    source: "conventional",
                    version: "R2026a",
                    problem: null,
                  },
                ],
                failureMessage: null,
              },
            ],
          },
    isPending: false,
    isSuccess: atom !== null,
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (atom: unknown) =>
    atom === mocks.updateAtom ? mocks.updateSettings : mocks.refreshRuntimeInventory,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#language">{children}</a>,
}));
vi.mock("~/components/settings/settingsLayout", () => ({
  useSettingsSearchTarget: () => undefined,
  SettingsPageContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SettingsSection: ({
    children,
    headerAction,
  }: {
    children: ReactNode;
    headerAction?: ReactNode;
  }) => (
    <section>
      {headerAction}
      {children}
    </section>
  ),
  SettingsRow: ({
    title,
    description,
    control,
    children,
  }: {
    title?: ReactNode;
    description?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div>
      {title}
      {description}
      {control}
      {children}
    </div>
  ),
}));

import { ScientificComputingSettings } from "./ScientificComputingSettings";

describe("Scientific Computing environment ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.known = true;
    mocks.updateSettings.mockResolvedValue({ _tag: "Success", value: null });
    mocks.refreshRuntimeInventory.mockResolvedValue({ _tag: "Success", value: null });
  });

  it("does not fall back to local settings when the requested server is missing", () => {
    mocks.known = false;
    const markup = renderToStaticMarkup(
      <ScientificComputingSettings environmentId={EnvironmentId.make("removed-server")} />,
    );
    expect(markup).toContain("This server is unavailable");
    expect(mocks.readSettings).not.toHaveBeenCalled();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
