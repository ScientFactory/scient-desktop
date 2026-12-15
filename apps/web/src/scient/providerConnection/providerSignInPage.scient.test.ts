import { afterEach, expect, it, vi } from "vite-plus/test";
import { openProviderAuthorizationPage } from "./providerSignInPage";

const openExternal = vi.hoisted(() => vi.fn());
vi.mock("../../localApi", () => ({ ensureLocalApi: () => ({ shell: { openExternal } }) }));
const url = "https://example.org/authorize";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each(["unavailable", "rejected"])(
  "uses the system browser once when automatic Chrome is %s",
  async (state) => {
    const openProviderChrome = vi.fn(async () => {
      if (state === "rejected") throw new Error("IPC unavailable");
      return false;
    });
    vi.stubGlobal("window", { desktopBridge: { openProviderChrome } });
    await openProviderAuthorizationPage(url, null);
    expect(openProviderChrome).toHaveBeenCalledExactlyOnceWith(url, null);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
  },
);

it("does not substitute another account when an explicit profile cannot open", async () => {
  const openProviderChrome = vi.fn().mockRejectedValue(new Error("unavailable"));
  vi.stubGlobal("window", { desktopBridge: { openProviderChrome } });
  await expect(openProviderAuthorizationPage(url, "Profile 2")).rejects.toThrow();
  expect(openExternal).not.toHaveBeenCalled();
});

it("does not open a second page when Chrome starts", async () => {
  const openProviderChrome = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("window", { desktopBridge: { openProviderChrome } });
  await openProviderAuthorizationPage(url, null);
  expect(openExternal).not.toHaveBeenCalled();
});

it("keeps the regular system route with no profile choice or an older desktop", async () => {
  const openProviderChrome = vi.fn();
  vi.stubGlobal("window", { desktopBridge: { openProviderChrome } });
  await openProviderAuthorizationPage(url);
  expect(openProviderChrome).not.toHaveBeenCalled();
  vi.stubGlobal("window", { desktopBridge: {} });
  await openProviderAuthorizationPage(url, null);
  expect(openExternal).toHaveBeenCalledTimes(2);
});

it("keeps a selected profile private when the desktop has no Chrome handler", async () => {
  vi.stubGlobal("window", { desktopBridge: {} });
  await expect(openProviderAuthorizationPage(url, "Profile 2")).rejects.toThrow();
  expect(openExternal).not.toHaveBeenCalled();
});
