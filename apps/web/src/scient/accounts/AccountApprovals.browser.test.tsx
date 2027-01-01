import "../../index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AccountId, type AccountHandoff } from "@t3tools/contracts/scient/accounts";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopCodeOffer,
  DesktopCodeOfferEvent,
} from "@t3tools/contracts/scient/desktopAccountsBridge";
import { act, render } from "../../../test/render";
import { AccountHandoffs } from "./AccountApprovals";
import { accountsState } from "./accountsState";
import { CodesAtPage } from "./CodesAtPage";
import { BrowserCodeInsert } from "./HandoffCodes";

const state = vi.hoisted(() => ({
  link: vi.fn(),
  clipboard: vi.fn(),
  cancel: vi.fn(),
  show: vi.fn(),
  insert: vi.fn(),
  digits: vi.fn(),
  typeSaved: vi.fn(),
  protocol: 2,
  sessions: {} as object,
  handoffs: [] as object[],
}));
vi.mock("~/previewStateStore", async (original) => ({
  ...(await original<typeof import("~/previewStateStore")>()),
  useThreadPreviewState: () => ({
    sessions: state.sessions,
    desktopByTabId: {},
    serverEpoch: null,
  }),
}));
vi.mock("~/browser/previewRuntime", async (original) => ({
  ...(await original<typeof import("~/browser/previewRuntime")>()),
  useRendersServerTabNatively: () => false,
}));
vi.mock("~/browser/ServerBrowserSurface", () => ({ ServerBrowserSurface: () => null }));
vi.mock("~/hooks/useCopyToClipboard", async (original) => ({
  ...(await original<typeof import("~/hooks/useCopyToClipboard")>()),
  writeTextToClipboard: state.clipboard,
}));
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({
    data: { accountsProtocol: state.protocol, handoffs: state.handoffs },
    canWrite: true,
  }),
  useAccountCommand: (command: unknown) =>
    command === accountsState.signInLink
      ? state.link
      : command === accountsState.cancelHandoff
        ? state.cancel
        : command === accountsState.insertHandoffCode
          ? state.insert
          : command === accountsState.showHandoffCodes
            ? state.digits
            : command === accountsState.typeSavedInHandoff
              ? state.typeSaved
              : state.show,
}));

it("inserts the code the person picks, by its id, when Scient couldn't be sure which", async () => {
  state.insert.mockReset();
  const handoff: AccountHandoff = {
    handoffId: "synthetic-code",
    threadId: ThreadId.make("synthetic-thread"),
    accountId: AccountId.make("acc_synthetic01"),
    accountName: "Synthetic account",
    site: "example.com",
    kind: "code",
    codes: [
      { codeId: "first", source: "messages", at: "2026-10-27T00:00:10Z" },
      { codeId: "second", source: "mail", at: "2026-10-27T00:00:20Z" },
    ],
    startedAt: "2026-10-27T00:00:00Z",
    expiresAt: "2026-10-27T00:03:00Z",
  };
  // A server older than protocol 2 can't take the click: no Insert.
  state.protocol = 1;
  await using screen = await render(
    <AccountHandoffs
      environmentId={EnvironmentId.make("synthetic")}
      handoffs={[handoff]}
      canWrite
    />,
  );
  await expect.element(page.getByRole("button", { name: /Insert/ })).not.toBeInTheDocument();
  state.protocol = 2;
  await screen.rerender(
    <AccountHandoffs
      environmentId={EnvironmentId.make("synthetic")}
      handoffs={[{ ...handoff }]}
      canWrite
    />,
  );
  await page.getByRole("button", { name: /Insert · Mail/ }).click();
  expect(state.insert).toHaveBeenCalledWith({ handoffId: "synthetic-code", codeId: "second" });
});

it("sends the card's own revision with Use saved, and offers none without one", async () => {
  state.typeSaved.mockReset();
  state.sessions = {};
  const handoff: AccountHandoff = {
    handoffId: "synthetic-saved",
    threadId: ThreadId.make("synthetic-thread"),
    accountId: AccountId.make("acc_synthetic01"),
    accountName: "Synthetic account",
    site: "example.com",
    kind: "code",
    useSaved: "dana",
    useSavedRevision: "r2",
    startedAt: "2026-10-27T00:00:00Z",
    expiresAt: "2026-10-27T00:03:00Z",
  };
  const environmentId = EnvironmentId.make("synthetic");
  await using screen = await render(
    <AccountHandoffs environmentId={environmentId} handoffs={[handoff]} canWrite />,
  );
  await page.getByRole("button", { name: "Use saved dana" }).click();
  // regression: the click named only the hand-off, so a newer box under it could take it.
  expect(state.typeSaved).toHaveBeenCalledWith({ handoffId: handoff.handoffId, revision: "r2" });
  const { useSavedRevision: _revision, ...unbound } = handoff;
  await screen.rerender(
    <AccountHandoffs environmentId={environmentId} handoffs={[unbound]} canWrite />,
  );
  await expect
    .element(page.getByRole("button", { name: "Use saved dana" }))
    .not.toBeInTheDocument();
});

it("shares a live tab only on request and approves the typed code for that handoff", async () => {
  const handoff: AccountHandoff = {
    handoffId: "synthetic-sign-in",
    tabId: "synthetic-tab",
    threadId: ThreadId.make("synthetic-thread"),
    accountId: AccountId.make("acc_synthetic01"),
    accountName: "Synthetic account",
    site: "example.org",
    kind: "other",
    startedAt: "2026-10-27T00:00:00Z",
    expiresAt: "2026-10-27T00:03:00Z",
  };
  const { handoffId } = handoff;
  const url = "https://example.org/finish#synthetic-only";
  state.clipboard.mockResolvedValue(true);
  state.link
    .mockResolvedValueOnce({
      ok: true,
      value: { state: "ready", handoffId, url, expiresAt: handoff.expiresAt },
    })
    .mockResolvedValueOnce({ ok: true, value: { state: "unavailable" } })
    .mockResolvedValueOnce({ ok: true, value: { state: "approved" } })
    // The approved link ran out meanwhile: revoking it still closes the dialog.
    .mockResolvedValueOnce({ ok: true, value: { state: "unavailable" } });
  const card = (canWrite: boolean) => (
    <AccountHandoffs
      environmentId={EnvironmentId.make("synthetic")}
      handoffs={[handoff]}
      canWrite={canWrite}
    />
  );
  await using screen = await render(card(false));
  const open = page.getByRole("button", { name: "Sign in on another device" });
  await expect.element(open).toBeDisabled();
  state.sessions = { "synthetic-tab": { runtime: "server" } };
  await screen.rerender(card(true));
  const captures = import.meta.env.VITE_SCIENT_HANDOFF_CAPTURES;
  if (captures) {
    for (const theme of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      await page.screenshot({ path: `${captures}-${theme}.png` });
    }
    document.documentElement.classList.remove("dark");
  }
  await page.getByRole("button", { name: "Open in browser" }).click();
  expect(state.show).toHaveBeenCalledWith({ handoffId });
  await open.click();
  expect(state.link).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Copy link" }).click();
  expect(state.link).toHaveBeenCalledWith({ action: "share", handoffId }, { quiet: true });
  expect(state.clipboard).toHaveBeenCalledWith(url);
  expect(document.body.textContent).not.toContain(url);
  const code = page.getByLabelText("8-digit code");
  const approve = page.getByRole("button", { name: "Approve device" });
  await code.fill("1234567a");
  await expect.element(approve).toBeDisabled();
  await code.fill("12345678");
  await approve.click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(code).toHaveValue("");
  await code.fill("0123 4567");
  await approve.click();
  expect(state.link).toHaveBeenLastCalledWith(
    { action: "approve", handoffId, code: "01234567" },
    { quiet: true },
  );
  await expect.element(code).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Revoke link" }).click();
  expect(state.link).toHaveBeenLastCalledWith({ action: "cancel", handoffId }, { quiet: true });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("moves the toolbar's and the card's Insert beside the code box while it is in view", async () => {
  state.protocol = 15;
  using _protocol = { [Symbol.dispose]: () => void (state.protocol = 2) };
  state.digits.mockReset().mockResolvedValue({
    ok: true,
    value: { codes: [{ codeId: "first", code: "314159" }] },
  });
  state.insert.mockReset().mockResolvedValue({ ok: true });
  const environmentId = EnvironmentId.make("synthetic");
  const threadId = ThreadId.make("synthetic-thread");
  const waiting = (more: Partial<AccountHandoff> = {}): AccountHandoff => ({
    handoffId: "waiting",
    threadId,
    tabId: "tab",
    accountId: AccountId.make("acc_synthetic01"),
    accountName: "Synthetic account",
    site: "example.com",
    kind: "code",
    startedAt: "2026-12-30T00:00:00Z",
    expiresAt: "2026-12-30T00:10:00Z",
    ...more,
  });
  const code = (codeId: string) => ({
    codeId,
    source: "messages" as const,
    at: "2026-12-30T00:00:10Z",
  });
  const offers: Array<DesktopCodeOffer | null> = [];
  let tell: (event: DesktopCodeOfferEvent) => void = () => undefined;
  const previous = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  using _bridge = {
    [Symbol.dispose]() {
      state.handoffs = [];
      if (previous) Object.defineProperty(window, "desktopBridge", previous);
      else Reflect.deleteProperty(window, "desktopBridge");
    },
  };
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      accounts: {
        offerCodes: async (_tabId: string, offer: DesktopCodeOffer | null) =>
          void offers.push(offer),
        onCodeOffer: (listener: typeof tell) => {
          tell = listener;
          return () => undefined;
        },
      },
    },
  });
  const view = () => (
    <>
      <CodesAtPage threadRef={{ environmentId, threadId }} tabId="tab" runtimeTabId="runtime" />
      <BrowserCodeInsert environmentId={environmentId} tabId="tab" />
      <AccountHandoffs
        environmentId={environmentId}
        handoffs={state.handoffs as AccountHandoff[]}
        canWrite
        panelTabId="tab"
      />
    </>
  );
  const copies = page.getByRole("button", { name: /Insert code/ });
  const both = () => vi.waitFor(() => expect(copies.elements()).toHaveLength(2));
  const buttons = () => offers.at(-1)?.buttons.map(({ id }) => id);

  state.handoffs = [waiting()];
  await using screen = await render(view());
  // Watched before any code is here, so the code never shows in the toolbar first.
  await vi.waitFor(() => expect(buttons()).toEqual([]));
  await act(async () => tell({ tabId: "runtime", shown: true }));
  state.handoffs = [waiting({ codes: [code("first")] })];
  await screen.rerender(view());
  // Never without its digits first.
  await vi.waitFor(() =>
    expect(offers.at(-1)?.buttons).toEqual([
      { id: "first", label: "From Messages", short: "Messages", code: "314159" },
    ]),
  );
  expect(offers.flatMap((offer) => offer?.buttons ?? []).every(({ code }) => code)).toBe(true);
  expect(state.digits).toHaveBeenCalledExactlyOnceWith({ handoffId: "waiting" }, { quiet: true });
  await expect.element(copies).not.toBeInTheDocument();

  await act(async () => tell({ tabId: "another", pressed: "first" }));
  expect(state.insert).not.toHaveBeenCalled();
  await act(async () => tell({ tabId: "runtime", pressed: "first" }));
  expect(state.insert).toHaveBeenCalledExactlyOnceWith({ handoffId: "waiting", codeId: "first" });
  // Offered anew after a press: one the server refused can be pressed again.
  await vi.waitFor(() => expect(offers.at(-1)?.attempt).toBe(1));

  // Out of view, the toolbar has it.
  await act(async () => tell({ tabId: "runtime", shown: false }));
  await both();
  await act(async () => tell({ tabId: "runtime", shown: true }));
  await expect.element(copies).not.toBeInTheDocument();

  // Digits the server no longer gives leave the line without them.
  state.digits.mockResolvedValue({ ok: false });
  state.handoffs = [waiting({ codes: [code("second")], backupCodes: true })];
  await screen.rerender(view());
  await vi.waitFor(() =>
    expect(offers.at(-1)?.buttons).toEqual([
      { id: "second", label: "From Messages", short: "Messages" },
    ]),
  );
  await expect.element(copies).not.toBeInTheDocument();
  // A backup code is never offered over the page; it stays where it was.
  await expect
    .element(page.getByRole("button", { name: "Use a backup code" }).first())
    .toBeVisible();

  // regression: with the last found code gone, the authenticator's stayed away too.
  state.handoffs = [waiting({ savedKey: true })];
  await screen.rerender(view());
  await vi.waitFor(() =>
    expect(offers.at(-1)?.buttons).toEqual([
      { id: "saved-key", label: "Authenticator code", short: "Authenticator" },
    ]),
  );

  state.handoffs = [];
  await screen.rerender(view());
  await vi.waitFor(() => expect(offers.at(-1)).toBeNull());
});
