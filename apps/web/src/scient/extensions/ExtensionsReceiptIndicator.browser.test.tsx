import {
  EnvironmentId,
  type ExtensionDeliveryReceipt,
  IsoDateTime,
  NonNegativeInt,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  type ThreadMcpStatusSnapshot,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  receipt: undefined as ExtensionDeliveryReceipt | undefined,
  mcpStatus: null as ThreadMcpStatusSnapshot | null,
  receiptAtom: vi.fn((target: unknown) => target),
  mcpStatusAtom: vi.fn((target: unknown) => target),
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { receipt: state.receipt }, error: null }),
  useEnvironmentSubscription: () => ({ data: state.mcpStatus, error: null }),
  formatEnvironmentQueryError: () => "Error",
}));
vi.mock("../../state/environments", () => ({
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:3773",
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn(async () => ({ _tag: "Success", value: {} })),
}));
vi.mock("../../components/chat/McpSignInAction", () => ({
  McpSignInAction: ({ server }: { readonly server: string }) => (
    <button type="button" data-native-sign-in={server}>
      Sign in
    </button>
  ),
}));
vi.mock("./extensionsState", () => ({
  extensionsDeliveryReceipt: state.receiptAtom,
  threadMcpStatus: state.mcpStatusAtom,
  extensionsInventory: vi.fn((target: unknown) => target),
  startConnectorSignIn: { permissionAtom: () => Atom.make(true) },
  testConnector: { permissionAtom: () => Atom.make(true) },
}));

import { RequestedMcpSignInAction } from "./RequestedMcpSignIn";

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("thread-1");

function setup() {
  state.receipt = undefined;
  state.mcpStatus = null;
  state.receiptAtom.mockClear();
  state.mcpStatusAtom.mockClear();
}

describe("RequestedMcpSignInAction", () => {
  const snapshot = (
    server: Partial<ThreadMcpStatusSnapshot["servers"][number]> = {},
  ): ThreadMcpStatusSnapshot => ({
    threadId,
    revision: NonNegativeInt.make(1),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    providerThreadId: ProviderThreadId.make("pt-1"),
    sessionActive: true,
    servers: [
      {
        id: "native:guru",
        name: "guru",
        displayName: "guru",
        source: "native",
        status: "needs-sign-in",
        observedAt: IsoDateTime.make("2026-11-24T00:00:00.000Z"),
        providerThreadId: ProviderThreadId.make("pt-1"),
        sessionActive: true,
        ...server,
      },
    ],
  });
  const action = () => (
    <RequestedMcpSignInAction
      environmentId={environmentId}
      threadId={threadId}
      providerThreadId={ProviderThreadId.make("pt-1")}
      server="guru"
      noticeAt={0}
    />
  );

  it("offers the sign-in only while the chat's live session still needs it", async () => {
    setup();
    state.mcpStatus = snapshot();
    await using screen = await render(action());
    expect(screen.container.querySelector('[data-native-sign-in="guru"]')).not.toBeNull();
    expect(state.mcpStatusAtom).toHaveBeenCalledWith({ environmentId, input: { threadId } });

    // Signed in anywhere, on this device or another, the request row keeps no button.
    state.mcpStatus = snapshot({ status: "ready" });
    await screen.rerender(action());
    expect(screen.container.querySelector("[data-native-sign-in]")).toBeNull();

    // A later session owns the server now: this older request no longer targets it.
    state.mcpStatus = snapshot({ providerThreadId: ProviderThreadId.make("pt-2") });
    await screen.rerender(action());
    expect(screen.container.querySelector("[data-native-sign-in]")).toBeNull();
  });
});
