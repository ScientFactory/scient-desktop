import "~/index.css";
import {
  ConnectorId,
  type ConnectorSummary,
  type ConnectorTestResult,
  ExtensionsError,
  type RemovedConnectorSummary,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { ConnectorToolsSection } from "./ExtensionDetailPages";
import { type ConnectorActionsState, useConnectorActions } from "./extensionActions";
import { removeConnector, testConnector, undoConnector, updateConnector } from "./extensionsState";
import { RecentlyRemoved } from "./InstalledPage";

const state = vi.hoisted(() => ({
  toast: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  undo: vi.fn(),
  test: vi.fn(),
}));
vi.mock("./ExtensionsPage", async (importOriginal) => {
  const environment = {
    environmentId: "synthetic",
    canWrite: true,
    callbackOrigin: null,
    inventory: { removed: [] },
  };
  return {
    ...(await importOriginal<typeof import("./ExtensionsPage")>()),
    useExtensionsEnvironment: () => environment,
    useOptionalExtensionsEnvironment: () => environment,
  };
});
vi.mock("./extensionsState", async (importOriginal) => {
  const { Atom } = await import("effect/reactivity");
  const original = await importOriginal<typeof import("./extensionsState")>();
  return {
    ...original,
    actOnProviderPlugin: { ...original.actOnProviderPlugin, permissionAtom: () => Atom.make(true) },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === updateConnector
      ? state.update
      : command === removeConnector
        ? state.remove
        : command === undoConnector
          ? state.undo
          : command === testConnector
            ? state.test
            : vi.fn(),
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: state.toast } }));

const refusal = "This service is already connected as Linear (work).";
const refused = {
  _tag: "Failure" as const,
  cause: Cause.fail(new ExtensionsError({ reason: "provider-rejected", message: refusal })),
};
const linear = {
  connectorId: ConnectorId.make("con_linear0001"),
  displayName: "Linear",
  authRevision: 1,
  updatedAt: "2026-12-01T10:00:00.000Z",
  auth: { type: "oauth" },
} as unknown as ConnectorSummary;

function reset() {
  for (const mock of Object.values(state)) mock.mockReset();
}

async function renderActions() {
  const latest: { current: ConnectorActionsState | null } = { current: null };
  function Probe() {
    latest.current = useConnectorActions(linear);
    return null;
  }
  const screen = await render(<Probe />);
  return { screen, actions: () => latest.current! };
}

it("says why an Undo was refused, on its Recently removed row and from the Removed toast", async () => {
  reset();
  state.undo.mockResolvedValue(refused);
  const removed: RemovedConnectorSummary = {
    connectorId: linear.connectorId,
    displayName: "Linear",
    serverName: "linear",
    kind: "hosted",
    removedAt: "2026-12-01T10:00:00.000Z",
    expiresAt: "2026-12-31T10:00:00.000Z",
    removedBy: "you",
  };
  {
    await using screen = await render(<RecentlyRemoved removed={[removed]} canWrite />);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[role="alert"]')?.textContent).toBe(refusal),
    );
  }

  state.remove.mockResolvedValue({ _tag: "Success", value: undefined });
  const { screen, actions } = await renderActions();
  await using _screen = screen;
  await act(() => actions().remove());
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

it("leaves the stored address alone after Test finds a move, until Save new address", async () => {
  reset();
  const movedTo = "https://mcp.linear.example/mcp/";
  const moved: ConnectorTestResult = {
    connectorId: linear.connectorId,
    outcome: "unreachable",
    checkedAt: "2026-12-01T10:00:00.000Z",
    tools: [],
    movedTo,
  };
  state.test.mockResolvedValue({ _tag: "Success", value: moved });
  state.update.mockResolvedValue({ _tag: "Success", value: undefined });
  function Tools() {
    return <ConnectorToolsSection canTest actions={useConnectorActions(linear)} />;
  }
  await using screen = await render(<Tools />);
  await userEvent.click(screen.getByRole("button", { name: "See tools" }));
  await expect.element(screen.getByText(`Moved to ${movedTo}.`)).toBeVisible();
  expect(state.test).toHaveBeenCalledOnce();
  expect(state.update).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Save new address" }));
  await vi.waitFor(() => expect(state.update).toHaveBeenCalledOnce());
  expect(state.update.mock.calls[0]?.[0]).toMatchObject({
    input: { connectorId: linear.connectorId, url: movedTo },
  });
});
