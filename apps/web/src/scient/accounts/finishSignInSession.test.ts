import { PreviewTabId } from "@t3tools/contracts/preview";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AccountHandoffAccess } from "@t3tools/contracts/scient/accounts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { reviewSignIn, type SignInView } from "./finishSignInSession";

const pending = {
  state: "pending",
  site: "login.example.org",
  profileName: "University",
  expiresAt: "2026-10-27T00:01:00.000Z",
} as const;
const claimed = {
  ...pending,
  state: "claimed",
  threadId: ThreadId.make("task"),
  tabId: PreviewTabId.make("task-tab"),
  viewerKey: "K".repeat(43),
} as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-27T00:00:00.000Z"));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function start(initial: AccountHandoffAccess = pending) {
  const request = vi
    .fn<Parameters<typeof reviewSignIn>[0]>()
    .mockResolvedValueOnce(initial)
    .mockResolvedValue(claimed);
  const show = vi.fn<(view: SignInView) => void>();
  const viewer = reviewSignIn(request, show);
  await vi.advanceTimersByTimeAsync(0);
  return {
    viewer,
    request,
    show,
    actions: () => request.mock.calls.map(([action]) => action),
    screen: () => show.mock.calls.at(-1)?.[0].kind,
  };
}

it("requires an explicit Open even after this device claimed the task earlier", async () => {
  const { viewer, screen, actions } = await start(claimed);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(screen()).toBe("review");
  expect(actions()).toEqual(["inspect"]);
  await Promise.all([viewer.open(), viewer.open()]);
  expect(screen()).toBe("viewing");
  viewer.stop();
  viewer.close();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(actions()).toEqual(["inspect", "claim", "release"]);
  expect(screen()).toBe("stopped");
});

it("never claims or polls a busy challenge and expires it locally", async () => {
  const { viewer, screen, actions } = await start({ ...pending, state: "busy" });
  expect(screen()).toBe("busy");
  await viewer.open();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(actions()).toEqual(["inspect"]);
  expect(screen()).toBe("unavailable");
});

it("releases a claim returned after the page closed without mounting the viewer", async () => {
  const { viewer, actions, show } = await start();
  const opened = viewer.open();
  viewer.close();
  await opened;
  expect(actions()).toEqual(["inspect", "claim", "release"]);
  expect(show).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "viewing" }));
});

it("rejects a claim for a different profile than the one reviewed", async () => {
  const { viewer, request, screen, actions } = await start();
  request.mockResolvedValueOnce({ ...claimed, profileName: "Personal" });
  await viewer.open();
  expect(screen()).toBe("unavailable");
  expect(actions()).toEqual(["inspect", "claim", "release"]);
});

it.each([
  { state: "unavailable" } as const,
  { ...pending, state: "busy" } as const,
  pending,
  { ...claimed, site: "another.example" },
  { ...claimed, expiresAt: "2026-10-27T00:01:01.000Z" },
  { ...claimed, tabId: PreviewTabId.make("different") },
  { ...claimed, threadId: ThreadId.make("different") },
  { ...claimed, viewerKey: "Y".repeat(43) },
])(
  "closes a changed or revoked claim without releasing another viewer's claim (#$#)",
  async (result) => {
    const { viewer, request, screen, actions } = await start();
    await viewer.open();
    request.mockResolvedValueOnce(result);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(screen()).toBe("ended");
    expect(actions()).toEqual(["inspect", "claim", "inspect"]);
  },
);

it("ignores stale reads across a disconnect and waits for the original claim after reconnect", async () => {
  const { viewer, request, screen, actions } = await start();
  await viewer.open();
  const stale = Promise.withResolvers<AccountHandoffAccess>();
  request.mockReturnValueOnce(stale.promise);
  await vi.advanceTimersByTimeAsync(2_000);
  viewer.setConnected(false);
  expect(screen()).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(5_000);
  request.mockResolvedValueOnce(null);
  viewer.setConnected(true);
  stale.resolve(claimed);
  await vi.advanceTimersByTimeAsync(0);
  expect(screen()).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(screen()).toBe("viewing");
  expect(actions()).toEqual(["inspect", "claim", "inspect", "inspect", "inspect"]);
});

it("expires even while the last inspection is still waiting on the connection", async () => {
  const { viewer, request, screen, actions } = await start();
  await viewer.open();
  const stale = Promise.withResolvers<AccountHandoffAccess>();
  request.mockReturnValueOnce(stale.promise);
  await vi.advanceTimersByTimeAsync(60_000);
  stale.resolve(claimed);
  await vi.advanceTimersByTimeAsync(0);
  expect(screen()).toBe("ended");
  expect(actions()).toEqual(["inspect", "claim", "inspect", "release"]);
});
