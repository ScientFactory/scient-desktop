import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { ACCOUNTS_PROTOCOL_5, type AccountsSnapshot, EnvironmentId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import type { TextedCodeRead } from "./textedCodes";

const mocks = vi.hoisted(() => ({
  environments: [] as ReadonlyArray<WorkspaceEnvironment>,
  snapshots: new Map<string, AccountsSnapshot>(),
  reads: [] as Array<(read: TextedCodeRead) => void>,
}));

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => mocks.environments,
}));
vi.mock("../../state/accounts", () => ({
  accountsEnvironment: { snapshot: (key: { environmentId: string }) => key.environmentId },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: string | null) => ({
    data: atom === null ? null : (mocks.snapshots.get(atom) ?? null),
  }),
}));
vi.mock("../../native/smsCodes", async () => {
  const { makeTextedCodeReader } = await import("./textedCodes");
  return {
    textedCodeReader: makeTextedCodeReader({
      read: () => new Promise<TextedCodeRead>((resolve) => void mocks.reads.push(resolve)),
      stop: () => undefined,
    }),
  };
});

import { TextedCodeSteps } from "./TextedCodeSteps";
import { useTextedCode } from "./useTextedCode";

const environment = (id: string, connectionState: EnvironmentConnectionPhase) =>
  ({
    environmentId: EnvironmentId.make(id),
    environmentLabel: id,
    displayUrl: "",
    isRelayManaged: false,
    isEnabled: true,
    isPinned: false,
    connectionState,
    connectionError: null,
    connectionErrorTraceId: null,
  }) satisfies WorkspaceEnvironment;

const waitingForText = (handoffId: string) =>
  ({
    accountsProtocol: ACCOUNTS_PROTOCOL_5,
    approvals: [],
    handoffs: [{ handoffId, kind: "code", via: "text" }],
  }) as unknown as AccountsSnapshot;

/** Home filtered to one server: only that server's card is on screen. */
function HomeCard(props: { readonly environmentId: string }) {
  useTextedCode(props.environmentId, mocks.snapshots.get(props.environmentId), () => undefined);
  return null;
}

it("listens unasked only when one texted code step waits across every known server", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const render = () =>
    act(async () =>
      root.render(
        <>
          <TextedCodeSteps />
          <HomeCard environmentId="mac" />
        </>,
      ),
    );
  mocks.environments = [environment("mac", "connected"), environment("linux", "connected")];
  mocks.snapshots.set("mac", waitingForText("a"));
  mocks.snapshots.set("linux", waitingForText("b"));
  await render();
  // Each server waits for a texted code: a text could be for either, so the phone asks first.
  expect(mocks.reads).toHaveLength(0);

  // The other server drops off: its last code step still counts until it reports again.
  mocks.environments = [environment("mac", "connected"), environment("linux", "reconnecting")];
  await render();
  expect(mocks.reads).toHaveLength(0);

  // It comes back with nothing waiting: the one texted code step left is listened for.
  mocks.environments = [environment("mac", "connected"), environment("linux", "connected")];
  mocks.snapshots.set("linux", { ...waitingForText("b"), handoffs: [] } as AccountsSnapshot);
  await render();
  expect(mocks.reads).toHaveLength(1);
  act(() => root.unmount());
});
