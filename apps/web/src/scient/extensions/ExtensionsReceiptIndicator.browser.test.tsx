import {
  ConnectorId,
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
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  canSignIn: true,
  command: vi.fn(),
  receipt: undefined as ExtensionDeliveryReceipt | undefined,
  mcpStatus: null as ThreadMcpStatusSnapshot | null,
  receiptAtom: vi.fn((target: unknown) => target),
  mcpStatusAtom: vi.fn((target: unknown) => target),
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { receipt: state.receipt, connectors: [] }, error: null }),
  useEnvironmentSubscription: () => ({ data: state.mcpStatus, error: null }),
  formatEnvironmentQueryError: () => "Error",
}));
vi.mock("../../state/environments", () => ({
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:3773",
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => state.command,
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
  startConnectorSignIn: { permissionAtom: () => Atom.make(state.canSignIn) },
  testConnector: { permissionAtom: () => Atom.make(true) },
}));

import { ExtensionsReceiptIndicator } from "./ExtensionsReceiptIndicator";
import { RequestedMcpSignInAction } from "./RequestedMcpSignIn";

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("thread-1");

function setup() {
  state.canSignIn = true;
  state.receipt = undefined;
  state.mcpStatus = null;
  state.receiptAtom.mockClear();
  state.mcpStatusAtom.mockClear();
}

describe("ExtensionsReceiptIndicator", () => {
  it("names a connector skipped for its service and says why", async () => {
    setup();
    state.receipt = {
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerSessionId: "session-1",
      issuedAt: "2026-10-21T00:00:00.000Z",
      delivered: [],
      skipped: [
        {
          entry: {
            kind: "connector",
            connectorId: ConnectorId.make("con_deepwiki01"),
            displayName: "DeepWiki",
            serverName: "deepwiki",
          },
          reason: "same-service",
        },
      ],
    };
    await using screen = await render(
      <ExtensionsReceiptIndicator environmentId={environmentId} threadId={threadId} />,
    );
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>("[data-extensions-receipt]")!,
    );
    const row = document.querySelector<HTMLElement>('[data-skip-reason="same-service"]');
    expect(row?.textContent).toBe("DeepWikiSame service already provided by another server");
  });
});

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
  it.each([
    ["ok", "Reachable"],
    ["needs-auth", "Sign in"],
    ["needs-auth", "Manage"],
    ["needs-setup", "Manage"],
    ["unreachable", "Unreachable"],
    ["error", "Check failed"],
    ["rpc-failure", "Check failed"],
  ])("reports %s with %s after retrying a managed service", async (outcome, label) => {
    setup();
    state.canSignIn = !(outcome === "needs-auth" && label === "Manage");
    state.mcpStatus = snapshot({
      source: "managed",
      managedId: "con_deepwiki01",
      status: "unreachable",
      action: "retry",
      detail: "Previous problem",
    });
    state.command.mockResolvedValueOnce(
      outcome === "rpc-failure"
        ? { _tag: "Failure" }
        : { _tag: "Success", value: { outcome, message: "Check your setup" } },
    );
    const indicator = (
      <ExtensionsReceiptIndicator environmentId={environmentId} threadId={threadId} />
    );
    await using screen = await render(indicator);
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>("[data-extensions-receipt]")!,
    );
    const row = () => document.querySelector<HTMLElement>('[data-mcp-server-source="managed"]')!;
    await userEvent.click(row().querySelector("button")!);
    expect(row().textContent).toContain(label);
    expect(row().textContent).not.toContain("Previous problem");
    if (outcome === "error") expect(row().textContent).toContain("Check your setup");
    if (label === "Manage")
      expect(row().querySelector("a")?.getAttribute("href")).toContain(
        "/item/connector/con_deepwiki01",
      );
    state.mcpStatus = snapshot({
      ...state.mcpStatus.servers[0],
      observedAt: IsoDateTime.make("2026-11-24T00:01:00.000Z"),
    });
    await screen.rerender(
      <ExtensionsReceiptIndicator environmentId={environmentId} threadId={threadId} />,
    );
    expect(row().textContent).toContain("Previous problem");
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
