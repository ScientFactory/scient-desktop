import type { GuestSignInInput } from "@t3tools/contracts/scient/accounts";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { captureFinishSignInLink, initialSignInRequest } from "~/lib/finishSignInLink";
import { watchGuestSignIn, type GuestView } from "./guestSignInSession";

const locator = "L".repeat(43);
const pending = {
  state: "pending",
  site: "accounts.example.org",
  computer: "Lab desktop",
  kind: "existing",
  expiresAt: "2026-12-15T10:01:00.000Z",
};
const approval = { state: "approval", code: "01234567" };
const claimed = { state: "claimed", threadId: "task", tabId: "tab", viewerKey: "V".repeat(43) };
const fetchGuest = vi.fn<typeof fetch>();
const show = vi.fn<(view: GuestView) => void>();
let dispose: () => void;
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
function view() {
  return show.mock.calls.at(-1)![0];
}
async function open() {
  const current = view();
  if (current.kind !== "review") throw new Error("Expected a review");
  current.open();
  current.open();
  await advance(0);
}

const url = (suffix: string) => "https://tunnel.example.org/finish" + suffix;
function reply(body: unknown) {
  fetchGuest.mockImplementationOnce(async () => Response.json(body));
}
function inputs() {
  return fetchGuest.mock.calls.map(
    ([, init]) => JSON.parse(String(init?.body)) as GuestSignInInput,
  );
}
const actions = () => inputs().map((input) => input.action);
async function mount(href = url("#" + locator)) {
  const location = Object.assign(new URL(href), { replace: vi.fn() });
  const history = {
    state: null,
    replaceState: () => {
      location.href = new URL("/finish", location).href;
    },
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location, history }));
  captureFinishSignInLink(window);
  // The first setup is immediately cleaned up under StrictMode.
  watchGuestSignIn(show)();
  dispose = watchGuestSignIn(show);
  await advance(0);
  expect(initialSignInRequest).toBeNull();
  expect(window.location.hash).toBe("");
}

beforeEach(() => {
  show.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T10:00:00.000Z"));
  vi.stubGlobal(
    "fetch",
    fetchGuest.mockReset().mockImplementation(async () => Response.json({ state: "unavailable" })),
  );
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["existing", "whatsapp"])(
  "requires Open, then approval for %s, and clears a lost claim",
  async (kind) => {
    reply({ ...pending, kind });
    reply(approval);
    reply(claimed);
    reply({ ...claimed, viewerKey: "R".repeat(43) });
    await mount();
    await advance(5_000);
    expect(actions()).toEqual(["inspect"]);
    expect(view()).toMatchObject({ kind: "review", details: { ...pending, kind } });
    await open();
    expect(view()).toMatchObject({ kind: "approval", code: approval.code });
    await advance(2_000);
    expect(view()).toMatchObject({ kind: "viewing", claim: claimed });
    await advance(2_000);
    expect(view()).toEqual({ kind: "ended" });
    expect(actions()).toEqual(["inspect", "claim", "claim", "inspect", "release"]);
    const { browserKey } = inputs()[0]!;
    expect(browserKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const [target, init] of fetchGuest.mock.calls) {
      expect(target).toBe("/api/preview-stream/sign-in");
      expect(init).toMatchObject({
        method: "POST",
        credentials: "omit",
        mode: "same-origin",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
      });
      expect(JSON.parse(String(init?.body))).toEqual({
        locator,
        browserKey,
        action: expect.any(String),
      });
    }
  },
);

it.each(["Finish", "Cancel"])("uses explicit %s for a separate profile", async (choice) => {
  reply({ ...pending, kind: "new" });
  reply(claimed);
  reply(claimed);
  reply({ state: "finished" });
  await mount();
  await open();
  await advance(2_000);
  expect(actions()).toEqual(["inspect", "claim", "inspect"]);
  const current = view();
  if (current.kind !== "viewing") throw new Error("Expected a viewer");
  if (choice === "Finish") {
    void current.finish();
    void current.finish();
  } else current.cancel();
  await advance(60_000);
  expect(actions()).toEqual([
    "inspect",
    "claim",
    "inspect",
    choice === "Finish" ? "finish" : "release",
  ]);
  expect(view()).toEqual({ kind: choice === "Finish" ? "finished" : "cancelled" });
});

it("sends the locator to the connected app only on activation", async () => {
  reply(pending);
  await mount();
  const current = view();
  if (current.kind !== "review") throw new Error("Expected a review");
  expect(window.location.replace).not.toHaveBeenCalled();
  current.connected();
  expect(window.location.replace).toHaveBeenCalledWith(
    DEFAULT_HOSTED_APP_URL + "/finish#" + locator,
  );
  expect(actions()).toEqual(["inspect"]);
});

it("clears approval, releases the old claim and uses a fresh key for the next fragment", async () => {
  reply(pending);
  reply(approval);
  reply({ state: "unavailable" });
  reply(pending);
  await mount();
  await open();
  const next = "M".repeat(43);
  window.location.href = url("#" + next);
  window.dispatchEvent(new Event("popstate"));
  window.dispatchEvent(new Event("hashchange"));
  await advance(3_000);
  expect(view().kind).toBe("review");
  expect(window.location.hash).toBe("");
  expect(actions()).toEqual(["inspect", "claim", "release", "inspect"]);
  expect(inputs()[3]?.locator).toBe(next);
  expect(inputs()[3]?.browserKey).not.toBe(inputs()[0]?.browserKey);
  expect(fetchGuest.mock.calls[2]?.[1]?.keepalive).toBe(true);
});

it("does not mount a late claim after expiry", async () => {
  reply(pending);
  const late = Promise.withResolvers<Response>();
  fetchGuest.mockReturnValueOnce(late.promise);
  await mount();
  await open();
  await advance(60_000);
  late.resolve(Response.json(claimed));
  await advance(0);
  expect(view()).toEqual({ kind: "ended" });
  expect(actions()).toEqual(["inspect", "claim", "release", "release"]);
});

it.each([
  url(""),
  url("?locator=" + locator),
  url("?q=1#" + locator),
  "http://tunnel.example.org/finish#" + locator,
])("ignores a missing, query or insecure link (%#)", async (href) => {
  await mount(href);
  expect(actions()).toEqual([]);
  expect(view()).toEqual({ kind: "unavailable" });
});

it("allows a busy link to be inspected again but never claims it automatically", async () => {
  reply({ state: "busy" });
  reply(pending);
  await mount();
  await advance(3_000);
  const current = view();
  if (current.kind !== "busy") throw new Error("Expected a busy link");
  current.retry();
  await advance(3_000);
  expect(view().kind).toBe("review");
  expect(actions()).toEqual(["inspect", "inspect"]);
});

it("drops the viewer and stops polling on pagehide", async () => {
  reply(pending);
  reply(claimed);
  await mount();
  await open();
  window.dispatchEvent(new Event("pagehide"));
  await advance(60_000);
  expect(view()).toEqual({ kind: "cancelled" });
  expect(actions()).toEqual(["inspect", "claim", "release"]);
});

it("does not claim success after an ambiguous Finish response", async () => {
  reply({ ...pending, kind: "new" });
  reply(claimed);
  fetchGuest.mockRejectedValueOnce(new Error("disconnected"));
  await mount();
  await open();
  const current = view();
  if (current.kind !== "viewing") throw new Error("Expected a viewer");
  await current.finish();
  expect(view()).toEqual({ kind: "unconfirmed" });
});

it("rejects a malformed approval response without putting its contents in view", async () => {
  reply(pending);
  reply({ state: "approval", code: claimed.viewerKey });
  await mount();
  await open();
  expect(view()).toEqual({ kind: "unavailable" });
  expect(JSON.stringify(show.mock.calls)).not.toContain(claimed.viewerKey);
  expect(actions()).toEqual(["inspect", "claim", "release"]);
});

it("clears the viewer if an inspection fails and never tries to reclaim it", async () => {
  reply(pending);
  reply(claimed);
  fetchGuest.mockRejectedValueOnce(new Error("offline"));
  await mount();
  await open();
  await advance(10_000);
  expect(view()).toEqual({ kind: "ended" });
  expect(actions()).toEqual(["inspect", "claim", "inspect", "release"]);
});

it("clears the viewer when history returns to a scrubbed URL without a fragment", async () => {
  reply(pending);
  reply(claimed);
  await mount();
  await open();
  window.dispatchEvent(new Event("popstate"));
  await advance(10_000);
  expect(view()).toEqual({ kind: "cancelled" });
  expect(actions()).toEqual(["inspect", "claim", "release"]);
});
