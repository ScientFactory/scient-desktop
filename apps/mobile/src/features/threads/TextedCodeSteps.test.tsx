import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  ACCOUNTS_PROTOCOL_5,
  type AccountHandoffInsertCodeInput,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import type { TextedCodeRead } from "./textedCodes";

const mocks = vi.hoisted(() => ({
  environments: [] as ReadonlyArray<WorkspaceEnvironment>,
  snapshots: new Map<string, AccountsSnapshot>(),
  reads: [] as Array<(read: TextedCodeRead) => void>,
  inserted: [] as Array<AccountHandoffInsertCodeInput>,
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
    handoffs: [{ handoffId, kind: "code", via: "text", site: "login.example.com" }],
  }) as unknown as AccountsSnapshot;

const nothingWaiting = () => ({ ...waitingForText("b"), handoffs: [] }) as AccountsSnapshot;

interface Card {
  readonly listeningFor: string | undefined;
  readonly canRead: (handoffId: string) => boolean;
  readonly read: (handoffId: string) => void;
}
let card: Card | undefined;
const seen = (rendered: Card) => {
  card = rendered;
};

/** Home filtered to one server: only that server's card is on screen. */
function HomeCard(props: { readonly environmentId: string }) {
  seen(
    useTextedCode(props.environmentId, mocks.snapshots.get(props.environmentId), (input) =>
      mocks.inserted.push(input),
    ),
  );
  return null;
}

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(Alert.alert).mockClear();
  card = undefined;
  mocks.reads.length = 0;
  mocks.inserted.length = 0;
  mocks.snapshots.clear();
  mocks.snapshots.set("mac", waitingForText("a"));
  const root = createRoot(document.createElement("div"));
  return {
    // The mocked query isn't reactive: a fresh server list re-renders every server.
    render: (linux: EnvironmentConnectionPhase = "connected") => {
      mocks.environments = [environment("mac", "connected"), environment("linux", linux)];
      return act(async () =>
        root.render(
          <>
            <TextedCodeSteps />
            <HomeCard environmentId="mac" />
          </>,
        ),
      );
    },
    async [Symbol.asyncDispose]() {
      try {
        await act(async () => root.unmount());
      } finally {
        vi.unstubAllGlobals();
      }
    },
  };
}

it("listens unasked only when one texted code step waits and every known server is seen", async () => {
  await using app = mount();
  // At startup the other server's snapshot hasn't loaded: a text could be for it.
  await app.render();
  expect(mocks.reads).toHaveLength(0);

  // It loads with nothing waiting: the one texted code step is listened for.
  mocks.snapshots.set("linux", nothingWaiting());
  await app.render();
  expect(mocks.reads).toHaveLength(1);

  // Each server waits for a texted code: a text could be for either, so the phone asks first.
  mocks.snapshots.set("linux", waitingForText("b"));
  await app.render();
  expect(card?.listeningFor).toBeUndefined();
  // The other server drops off: its code steps are unknown until it reports again.
  mocks.snapshots.set("linux", nothingWaiting());
  await app.render("reconnecting");
  expect(mocks.reads).toHaveLength(1);

  // It comes back with nothing waiting: the listen starts again.
  await app.render();
  expect(mocks.reads).toHaveLength(2);
});

it("still reads a text on a tap while another server is unknown", async () => {
  await using app = mount();
  await app.render();
  expect(mocks.reads).toHaveLength(0);
  expect(card?.canRead("a")).toBe(true);
  await act(async () => card?.read("a"));
  expect(mocks.reads).toHaveLength(1);
  expect(card?.listeningFor).toBe("a");
});

it("refuses a text bound to another site and says so, sending no code", async () => {
  await using app = mount();
  mocks.snapshots.set("linux", nothingWaiting());
  await app.render();
  expect(mocks.reads).toHaveLength(1);
  // The person allows the bank's text for a card payment made elsewhere.
  await act(async () =>
    mocks.reads[0]!({
      outcome: "read",
      text: "Bank code 123456\n@shop.example.net #123456 @acs.bank.example",
    }),
  );
  expect(mocks.inserted).toHaveLength(0);
  expect(Alert.alert).toHaveBeenLastCalledWith(
    "Code not inserted",
    expect.stringContaining("another site or a payment"),
  );
});

it("asks before inserting the number a code word names among others", async () => {
  await using app = mount();
  mocks.snapshots.set("linux", nothingWaiting());
  await app.render();
  await act(async () =>
    mocks.reads[0]!({ outcome: "read", text: "Your Example code is 200653. Ref 4471-XQ" }),
  );
  // Nothing goes in until the person says it is the code.
  expect(mocks.inserted).toHaveLength(0);
  const [title, , buttons] = vi.mocked(Alert.alert).mock.lastCall!;
  expect(title).toBe("Insert 200653?");
  expect(buttons?.map(({ text }) => text)).toEqual(["Cancel", "Insert"]);
  buttons?.find(({ text }) => text === "Insert")?.onPress?.();
  expect(mocks.inserted.map(({ handoffId }) => handoffId)).toEqual(["a"]);
});
