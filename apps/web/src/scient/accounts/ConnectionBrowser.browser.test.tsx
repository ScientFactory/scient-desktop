import "~/index.css";
import {
  ACCOUNT_CONNECTION_THREAD,
  AccountId,
  EnvironmentId,
  SAVED_KEY_CODE_ID,
  ThreadId,
  defaultAccountControls,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { BackgroundBrowserHost } from "./BackgroundBrowser";
import { useSignIn } from "./useSignIn";

const environmentId = EnvironmentId.make("synthetic");
const accountId = AccountId.make("acc_connection");
const threadId = ThreadId.make("original");
const tabId = "sign-in";
const state = vi.hoisted(() => ({
  start: vi.fn(),
  close: vi.fn(),
  insert: vi.fn(),
  typeSaved: vi.fn(),
  values: vi.fn(),
  native: false,
  navigate: vi.fn(),
  scratch: vi.fn(),
  panel: vi.fn(),
  attempts: [] as object[],
  handoffs: [] as object[],
  enabled: true,
  visible: true,
  listeners: new Set<() => void>(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => state.navigate,
}));
vi.mock("./useScratchThread", () => ({ useScratchThread: () => state.scratch }));
vi.mock("~/rightPanelStore", () => ({
  selectActiveRightPanelSurface: () => undefined,
  useRightPanelStore: { getState: () => ({ openBrowser: state.panel, byThreadKey: {} }) },
}));
vi.mock("~/components/preview/usePreviewSession", () => ({ usePreviewSession: () => undefined }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => state.close }));
vi.mock("~/previewStateStore", () => ({
  previewNavStatus: (session: { navStatus: unknown }) => session.navStatus,
  useThreadPreviewState: () => {
    const visible = useSyncExternalStore(
      (notify) => {
        state.listeners.add(notify);
        return () => state.listeners.delete(notify);
      },
      () => state.visible,
    );
    return {
      listLoaded: true,
      serverEpoch: "epoch",
      desktopByTabId: state.native ? { [tabId]: { hasWebContents: true } } : {},
      sessions: visible
        ? {
            [tabId]: {
              tabId,
              profileId: "school",
              runtime: "server",
              // As the server marks every connection: Scient's own run, not an agent's.
              automationOwner: `synthetic\0user-run:${ACCOUNT_CONNECTION_THREAD}\0${ACCOUNT_CONNECTION_THREAD}`,
              navStatus: { _tag: "Success", url: "https://idp.example.edu/login" },
            },
          }
        : {},
    };
  },
}));
vi.mock("~/browser/browserDefaults", () => ({
  useBrowserDefaults: () => ({ profileId: "main", profiles: [{ id: "school", name: "School" }] }),
}));
vi.mock("~/browser/previewRuntime", () => ({
  useRendersServerTabNatively: () => state.native,
}));
vi.mock("~/browser/ServerBrowserSurface", () => ({
  ServerBrowserSurface: () => <div>University login page</div>,
}));
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({
    data: {
      accountsProtocol: 10,
      supportsPaperHandoff: true,
      supportsSignInDialog: state.enabled,
      accounts: [
        {
          accountId,
          name: "Example University",
          details: {
            kind: "website",
            sites: ["idp.example.edu"],
            username: "student@example.edu",
            profileId: "school",
          },
          secrets: { password: { source: { type: "scient" } } },
          controls: defaultAccountControls("website"),
          status: "ready",
        },
      ],
      attempts: state.attempts,
      handoffs: state.handoffs,
    },
    canWrite: true,
  }),
  useAccountCommand: (command: { label: string }) => {
    switch (command.label) {
      case "accounts:fillValues":
        return state.values;
      case "accounts:signInAsPerson":
        return state.start;
      case "accounts:insertHandoffCode":
        return state.insert;
      case "accounts:useSavedInHandoff":
        return state.typeSaved;
      default:
        return vi.fn();
    }
  },
}));

function Connect() {
  const start = useSignIn(environmentId);
  return (
    <>
      <button onClick={() => void start(accountId, { university: true, threadId })}>Connect</button>
      <button onClick={() => void start(accountId)}>Reconnect</button>
      <BackgroundBrowserHost />
    </>
  );
}
const app = () => (
  <AppAtomRegistryProvider>
    <Connect />
  </AppAtomRegistryProvider>
);
const dialog = page.getByRole("dialog", { name: "Example University" });
const connect = () => page.getByRole("button", { name: "Connect", exact: true }).click();
const dismiss = () => page.getByRole("button", { name: "Close", exact: true }).click();

function reset() {
  vi.clearAllMocks();
  state.start.mockResolvedValue({
    ok: true,
    value: { threadId: ACCOUNT_CONNECTION_THREAD, tabId },
  });
  state.close.mockResolvedValue({ _tag: "Success" });
  state.enabled = true;
  state.native = false;
  state.visible = true;
  state.attempts = [];
  state.handoffs = [];
}

it("connects in place and offers only this tab's saved login and verification actions", async () => {
  reset();
  const step = {
    threadId: ACCOUNT_CONNECTION_THREAD,
    tabId,
    accountId,
    kind: "code",
    via: "text",
    useSaved: "",
    useSavedRevision: "revision",
    savedKey: true,
    codes: [{ source: "messages", codeId: "choice", at: "2026-12-16T00:00:00.000Z" }],
  };
  state.handoffs = [
    { ...step, tabId: "other", handoffId: "wrong" },
    { ...step, accountId: "acc_other", handoffId: "other-login" },
    { ...step, handoffId: "here" },
  ];
  await using _screen = await render(app(), { router: false });
  await connect();
  await expect.element(dialog).toBeVisible();
  expect(state.start).toHaveBeenCalledWith({
    threadId: ACCOUNT_CONNECTION_THREAD,
    accountId,
    quietUniversity: true,
  });
  expect(state.scratch).not.toHaveBeenCalled();
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.panel).not.toHaveBeenCalled();
  await expect.element(page.getByText("idp.example.edu", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Enter the code sent to your phone")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Insert code from Messages" }).click();
  expect(state.insert).toHaveBeenCalledWith({ handoffId: "here", codeId: "choice" });
  await page.getByRole("button", { name: "Insert authenticator code" }).click();
  expect(state.insert).toHaveBeenLastCalledWith({ handoffId: "here", codeId: SAVED_KEY_CODE_ID });
  await page.getByRole("button", { name: "Use saved password" }).click();
  expect(state.typeSaved).toHaveBeenCalledWith({ handoffId: "here", revision: "revision" });
  await page.getByRole("button", { name: "Saved sign-ins for idp.example.edu" }).click();
  await page.getByRole("button", { name: "Fill student@example.edu" }).click();
  expect(state.start).toHaveBeenLastCalledWith({
    accountId,
    threadId: ACCOUNT_CONNECTION_THREAD,
    tabId,
  });
  state.visible = false;
  state.listeners.forEach((notify) => notify());
  await expect.element(dialog).not.toBeInTheDocument();
  expect(state.close).not.toHaveBeenCalled();
});

it("reopens a connection in its own tab and closes only that tab on cancellation", async () => {
  reset();
  state.attempts = [{ accountId, threadId: ACCOUNT_CONNECTION_THREAD, tabId, state: "person" }];
  await using _screen = await render(app(), { router: false });
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect.element(dialog).toBeVisible();
  expect(state.start).not.toHaveBeenCalled();
  await dismiss();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(state.close).toHaveBeenCalledWith({
    environmentId,
    input: { threadId: ACCOUNT_CONNECTION_THREAD, tabId },
  });
});

it("keeps ordinary browser attempts in the existing panel and opens nothing on quiet completion", async () => {
  reset();
  state.attempts = [{ accountId, threadId, tabId, state: "person" }];
  await using screen = await render(app(), { router: false });
  await connect();
  expect(state.panel).toHaveBeenCalledWith({ environmentId, threadId }, tabId);
  expect(state.start).not.toHaveBeenCalled();
  state.attempts = [];
  state.start.mockResolvedValueOnce({ ok: true, value: { finished: true } });
  await screen.rerender(
    <AppAtomRegistryProvider>
      <Connect key="finished" />
    </AppAtomRegistryProvider>,
  );
  await connect();
  expect(state.start).toHaveBeenCalledTimes(1);
  expect(state.panel).toHaveBeenCalledTimes(1);
  await expect.element(dialog).not.toBeInTheDocument();
});

it("a resumed paper keeps its own tab when dismissed", async () => {
  reset();
  state.start.mockResolvedValueOnce({ ok: true, value: { threadId: "scient-paper-get", tabId } });
  await using _screen = await render(app(), { router: false });
  await connect();
  await expect.element(dialog).toBeVisible();
  await dismiss();
  expect(state.close).not.toHaveBeenCalled();
  expect(state.panel).not.toHaveBeenCalled();
});

it("keeps the panel path for a server without sign-in dialogs", async () => {
  reset();
  state.enabled = false;
  state.start.mockResolvedValueOnce({ ok: true, value: { threadId, tabId } });
  await using _screen = await render(app(), { router: false });
  await connect();
  expect(state.panel).toHaveBeenCalledWith({ environmentId, threadId }, tabId, undefined);
  await expect.element(dialog).not.toBeInTheDocument();
});

it("waits for the tab event when the cached session list predates the connection", async () => {
  reset();
  state.visible = false;
  await using _screen = await render(app(), { router: false });
  await page.getByRole("button", { name: "Reconnect" }).click();
  await vi.waitFor(() => expect(state.listeners.size).toBeGreaterThan(0));
  await expect.element(dialog).not.toBeInTheDocument();
  state.visible = true;
  state.listeners.forEach((notify) => notify());
  await expect.element(dialog).toBeVisible();
  await dismiss();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("fills the desktop connection on its original profile and runtime tab", async () => {
  reset();
  state.native = true;
  const runtimeId = JSON.stringify([environmentId, ACCOUNT_CONNECTION_THREAD, "epoch", tabId]);
  const origin = "https://idp.example.edu";
  const credentials = { username: "student@example.edu", password: "synthetic password" };
  state.values.mockResolvedValue({ ok: true, value: credentials });
  const fill = vi.fn().mockResolvedValue(true);
  const previous = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  using _bridge = {
    [Symbol.dispose]() {
      if (previous) Object.defineProperty(window, "desktopBridge", previous);
      else Reflect.deleteProperty(window, "desktopBridge");
    },
  };
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: {
        originBoundFill: true,
        fill,
        loginForm: async () => ({ url: origin, documentId: "current" }),
        onSignInCaptured: () => () => undefined,
      },
    },
  });
  await using _screen = await render(app(), { router: false });
  await connect();
  await expect.element(dialog).toBeVisible();
  await page.getByRole("button", { name: "Saved sign-ins for idp.example.edu" }).click();
  await page.getByRole("button", { name: "Fill student@example.edu" }).click();
  expect(state.values).toHaveBeenCalledWith(expect.objectContaining({ accountId, origin }));
  expect(fill).toHaveBeenCalledWith({
    tabId: runtimeId,
    expectedOrigin: origin,
    documentId: "current",
    ...credentials,
  });
  await dismiss();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("dismisses even when the server cannot close the connection tab", async () => {
  reset();
  state.close.mockResolvedValueOnce({ _tag: "Failure" });
  await using _screen = await render(app(), { router: false });
  await connect();
  await expect.element(dialog).toBeVisible();
  await dismiss();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(state.close).toHaveBeenCalledTimes(1);
});

it("does not offer a second server fill during the same sign-in", async () => {
  reset();
  state.attempts = [{ accountId, threadId: ACCOUNT_CONNECTION_THREAD, tabId, state: "person" }];
  await using _screen = await render(app(), { router: false });
  await connect();
  await page.getByRole("button", { name: "Saved sign-ins for idp.example.edu" }).click();
  await expect
    .element(page.getByRole("button", { name: "Fill student@example.edu" }))
    .toBeDisabled();
  await dismiss();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("keeps the page's shape in a short window, with no empty bands beside it", async () => {
  reset();
  const { innerWidth, innerHeight } = window;
  await using _screen = await render(app(), { router: false });
  await connect();
  const shown = page.getByText("University login page");
  await expect.element(shown).toBeVisible();
  try {
    for (const [width, height] of [
      [1280, 900],
      [1280, 600],
      [1024, 500],
    ] as const) {
      await page.viewport(width, height);
      await vi.waitFor(() => {
        const area = shown.element().closest(".relative.flex-col")!.getBoundingClientRect();
        // regression: at 1280 by 600 the page area was 830 by 444, with bands at its sides.
        expect(area.width / area.height).toBeCloseTo(1.6, 1);
        expect(dialog.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(height);
      });
    }
  } finally {
    await page.viewport(innerWidth, innerHeight);
  }
});
