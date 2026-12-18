import "~/index.css";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { captureFinishSignInLink, initialSignInRequest } from "~/lib/finishSignInLink";
import { FinishSignIn } from "./FinishSignIn";

const fixture = vi.hoisted(() => ({
  change: () => {},
  access: vi.fn(),
  stream: vi.fn(),
  stop: vi.fn(),
  streamAccess: { url: "ws://preview.test", token: "synthetic" },
  computers: [] as { environmentId: string; label: string; connection: { phase: string } }[],
}));

vi.mock("~/hostedPairing", () => ({ isHostedStaticApp: () => true }));
vi.mock("~/hooks/useSettings", () => ({ useClientSettings: () => "24-hour" }));
vi.mock("~/state/environments", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (changed: () => void) => {
    fixture.change = changed;
    return () => {
      fixture.change = () => {};
    };
  };
  return {
    useEnvironments: () => ({
      isReady: true,
      environments: useSyncExternalStore(subscribe, () => fixture.computers),
    }),
  };
});
vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentsWithScope: () => new Set(["home", "lab", "no-accounts", "offline"]),
}));
vi.mock("./accountsState", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    accountsState: {
      accessHandoff: { permissionAtom: (id: string) => Atom.make(id !== "no-accounts") },
    },
  };
});
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => fixture.access }));
vi.mock("~/state/previewStream", () => ({
  usePreviewStreamAccess: (id: string) => (id === "lab" ? fixture.streamAccess : null),
}));
vi.mock("@t3tools/client-runtime/preview/server-browser-stream", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/preview/server-browser-stream")>()),
  createPreviewStreamClient: fixture.stream,
}));

const locator = "L".repeat(43);
const pending = { state: "pending", site: "login.example.org", profileName: "University" };
const claimed = {
  ...pending,
  state: "claimed",
  threadId: "task",
  tabId: "specific-tab",
  viewerKey: "V".repeat(43),
};
const success = (value: object) => ({ _tag: "Success", value });
const lab = { environmentId: "lab", label: "Lab desktop", connection: { phase: "connected" } };
const app = () => (
  <StrictMode>
    <FinishSignIn />
  </StrictMode>
);

const expiresAt = "2026-12-15T09:45:00.000Z";
function setup() {
  fixture.access.mockReset();
  fixture.stop.mockReset();
  fixture.stream.mockReset().mockReturnValue({
    send: vi.fn(),
    stop: fixture.stop,
    setPaused: vi.fn(),
    setFrameCap: () => true,
  });
  fixture.computers = [
    { ...lab, environmentId: "home", label: "Home" },
    { ...lab, environmentId: "no-accounts", label: "No accounts" },
    { ...lab, environmentId: "no-preview", label: "No preview" },
    { ...lab, environmentId: "offline", label: "Offline", connection: { phase: "reconnecting" } },
    lab,
  ];
  return vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-15T09:40:00.000Z"));
}

function link() {
  captureFinishSignInLink({
    location: new URL("https://app.scientfactory.com/finish#" + locator),
    history: { state: null, replaceState: vi.fn() },
  });
}

async function show() {
  await page.viewport(375, 812);
  const container = document.createElement("div");
  container.className = "h-dvh";
  return render(app(), { container, router: false });
}

it("sends nothing until review and opens only the confirmed computer's private task tab", async () => {
  using _clock = setup();
  link();
  fixture.access
    .mockResolvedValueOnce(success({ ...pending, expiresAt }))
    .mockResolvedValue(success({ ...claimed, expiresAt }));
  await using screen = await show();
  expect(initialSignInRequest).toBeNull();
  expect(screen.getByRole("button").elements()).toHaveLength(2);
  expect(fixture.access).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /Lab desktop/ }).click();
  expect(fixture.access).toHaveBeenCalledExactlyOnceWith({
    environmentId: "lab",
    input: { locator, action: "inspect" },
  });
  for (const value of [lab.label, pending.site, pending.profileName])
    await expect.element(screen.getByText(value)).toBeVisible();
  expect(fixture.stream).not.toHaveBeenCalled();
  const open = screen.getByRole("button", { name: "Open sign-in page" });
  await userEvent.keyboard("{Tab}");
  await expect.element(open).toHaveFocus();
  await open.click();
  expect(fixture.access).toHaveBeenNthCalledWith(2, {
    environmentId: "lab",
    input: { locator, action: "claim" },
  });
  await vi.waitFor(() => expect(fixture.stream).toHaveBeenCalled());
  expect(fixture.stream.mock.calls.at(-1)?.[0]).toMatchObject({
    access: fixture.streamAccess,
    privateSignIn: claimed.viewerKey,
    threadId: "task",
    tabId: "specific-tab",
  });
  const canvas = screen.container.querySelector("canvas")!;
  expect(canvas.getBoundingClientRect().height).toBeGreaterThan(700);
  for (const value of [locator, claimed.viewerKey]) {
    expect(screen.container.innerHTML).not.toContain(value);
    expect(JSON.stringify(localStorage)).not.toContain(value);
    expect(JSON.stringify(sessionStorage)).not.toContain(value);
    expect(window.location.href).not.toContain(value);
  }
  fixture.computers = [];
  await act(() => fixture.change());
  await expect.element(screen.getByText("Reconnecting…")).toBeVisible();
  expect(screen.container.querySelector("canvas")).toBeNull();
  fixture.computers = [lab];
  await act(() => fixture.change());
  await vi.waitFor(() => expect(screen.container.querySelector("canvas")).not.toBeNull());
  expect(fixture.access).toHaveBeenLastCalledWith({
    environmentId: "lab",
    input: { locator, action: "inspect" },
  });
  await screen.getByRole("button", { name: "Stop viewing" }).click();
  await expect.element(screen.getByText("You stopped viewing")).toBeVisible();
  expect(screen.container.querySelector("canvas")).toBeNull();
  expect(fixture.access).toHaveBeenLastCalledWith({
    environmentId: "lab",
    input: { locator, action: "release" },
  });
});

it("does not open a busy sign-in, even after retrying on the chosen host", async () => {
  using _clock = setup();
  link();
  fixture.access
    .mockResolvedValueOnce(
      success({
        ...pending,
        state: "busy",
        expiresAt,
      }),
    )
    .mockResolvedValue(success({ state: "unavailable" }));
  await using screen = await show();
  await screen.getByRole("button", { name: /Lab desktop/ }).click();
  await expect.element(screen.getByText("This sign-in is open on another device.")).toBeVisible();
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(screen.getByText("Sign-in unavailable")).toBeVisible();
  expect(fixture.access.mock.calls.map(([request]) => request.input.action)).toEqual([
    "inspect",
    "inspect",
  ]);
  expect(fixture.stream).not.toHaveBeenCalled();
});

it("scrubs the next link in the same tab and releases the previous claim before a fresh review", async () => {
  using _clock = setup();
  link();
  fixture.access
    .mockResolvedValueOnce(success({ ...pending, expiresAt }))
    .mockResolvedValueOnce(success({ ...claimed, expiresAt }))
    .mockResolvedValue(success({ state: "unavailable" }));
  await using screen = await show();
  await screen.getByRole("button", { name: /Lab desktop/ }).click();
  await screen.getByRole("button", { name: "Open sign-in page" }).click();
  await expect.element(screen.getByText("Stop viewing")).toBeVisible();
  const next = "M".repeat(43);
  const { href } = window.location;
  const state = window.history.state;
  try {
    await act(() => {
      window.history.replaceState(null, "", "/finish#" + next);
      window.dispatchEvent(new PopStateEvent("popstate"));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(window.location.hash).toBe("");
    expect(screen.container.querySelector("canvas")).toBeNull();
    expect(fixture.access).toHaveBeenLastCalledWith({
      environmentId: "lab",
      input: { locator, action: "release" },
    });
    await screen.getByRole("button", { name: /Home/ }).click();
    expect(fixture.access).toHaveBeenLastCalledWith({
      environmentId: "home",
      input: { locator: next, action: "inspect" },
    });
  } finally {
    window.history.replaceState(state, "", href);
  }
});

it.each(["missing", "unpaired"])("offers help without a request when %s", async (state) => {
  using _clock = setup();
  if (state === "unpaired") {
    link();
    fixture.computers = [];
  }
  await using screen = await show();
  await expect.element(screen.getByText(/Open the latest link/)).toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(0);
  expect(fixture.access).not.toHaveBeenCalled();
  expect(fixture.stream).not.toHaveBeenCalled();
});

it.each(["fr", "he", "ru"])(
  "keeps the full reviewed site readable on a narrow phone (%s)",
  async (locale) => {
    using _clock = setup();
    link();
    await page.viewport(320, 640);
    const site = "accounts.institution.long-host-name.example.org";
    fixture.access.mockResolvedValueOnce(success({ ...pending, expiresAt, site }));
    const container = document.createElement("div");
    container.className = "h-dvh";
    container.dir = locale === "he" ? "rtl" : "ltr";
    await using screen = await render(app(), { container, locale, router: false });
    await screen.getByRole("button", { name: /Lab desktop/ }).click();
    await expect.element(screen.getByText(site)).toBeVisible();
    for (const element of container.querySelectorAll("section,dl,dd,button")) {
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
      expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(320);
    }
  },
);
