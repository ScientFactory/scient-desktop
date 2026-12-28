import { render } from "../../../test/render";
import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { describe, expect, it, vi } from "vite-plus/test";

const runtime = vi.hoisted(() => ({ plan: vi.fn(), start: vi.fn() }));
const atoms = vi.hoisted(() => ({ plan: Symbol("planRuntime"), start: Symbol("startRuntime") }));

vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      planProviderRuntime: atoms.plan,
      startProviderRuntime: atoms.start,
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (atom: unknown) => async () => {
    if (atom === atoms.plan) return { _tag: "Success", value: await runtime.plan() };
    if (atom === atoms.start) return { _tag: "Success", value: await runtime.start() };
    return new Promise<never>(() => undefined);
  },
}));

vi.mock("./useProviderLifecycleController", () => {
  const never = () => new Promise<never>(() => undefined);
  const controller = {
    startConnection: never,
    cancelConnection: never,
    submitAuthorizationCode: never,
    disconnect: never,
    signInKey: { environmentId: "environment-test", instanceId: "sign-in-test" },
    openAuthorizationPage: never,
    planRuntime: runtime.plan,
    startRuntime: runtime.start,
    cancelRuntime: never,
    updateExternalRuntime: never,
    refresh: never,
  };
  return { useProviderLifecycleController: () => controller };
});
vi.mock("./useProviderEnableAction", () => ({
  useProviderEnableAction: () => ({ access: "granted", canEnable: true, enable: vi.fn() }),
}));

import { ProviderRuntimeSection } from "./ProviderRuntimeSection";

type Methods = NonNullable<ServerProvider["connection"]>["methods"];

function snapshot(driver: string, name: string, methods: Methods): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    displayName: name,
    enabled: true,
    installed: true,
    version: "1.2.3",
    status: "warning",
    auth: { status: "unauthenticated", required: true },
    checkedAt: "2026-09-27T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    connection: {
      methods,
      canDisconnect: false,
      operation: null,
      runtime: {
        source: "scient_managed",
        supportTier: "fully_assisted",
        target: "darwin-arm64",
        actions: ["repair", "remove"],
        managedVersion: "1.2.3",
        previousManagedVersion: null,
        operation: null,
        message: `Scient is using its private ${name} runtime.`,
      },
    },
  };
}

const isVisible = (element: Element | null) =>
  element !== null && element.getBoundingClientRect().width > 0;
const visibleButton = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find(
    (button) =>
      isVisible(button) &&
      button.closest("details")?.open !== false &&
      button.textContent!.trim() === label,
  );

describe("optional provider runtime summaries", () => {
  it.each([
    ["cursor", "Cursor", ["cursor_browser"]],
    ["droid", "Droid", ["droid_device_pairing"]],
  ] as const)(
    "keeps %s hook order when a summary appears and disappears",
    async (driver, name, methods) => {
      runtime.plan.mockReset();
      runtime.start.mockReset();
      const provider = snapshot(driver, name, [...methods]);
      const withoutRuntime: ServerProvider = {
        ...provider,
        connection: { methods: [...methods], canDisconnect: false, operation: null },
      };
      const section = (next: ServerProvider) => (
        <ProviderRuntimeSection
          displayName={name}
          environmentId={EnvironmentId.make("local")}
          provider={next}
        />
      );
      // The snapshot controls the section, independently of the route.
      await using screen = await render(section(withoutRuntime), { router: false });
      expect(screen.container.childElementCount).toBe(0);
      await screen.rerender(section(provider));
      expect(screen.container.textContent).toContain(
        driver === "cursor" ? "Cursor CLI managed by Scient" : "Managed by Scient",
      );
      expect(visibleButton(screen.container, "Repair")).toBeTruthy();
      await screen.rerender(section(withoutRuntime));
      expect(screen.container.childElementCount).toBe(0);
      expect(runtime.plan).not.toHaveBeenCalled();
      expect(runtime.start).not.toHaveBeenCalled();
    },
  );
});
