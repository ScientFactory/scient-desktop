import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  captureFinishSignInLink,
  clearFinishSignInLink,
  initialSignInRequest,
} from "./finishSignInLink";

const locator = "a_0-" + "b".repeat(39);

afterEach(clearFinishSignInLink);

function open(path: string) {
  const history = { state: { index: 4 }, replaceState: vi.fn() };
  captureFinishSignInLink({ location: new URL(path, "https://app.scientfactory.com"), history });
  return history.replaceState;
}

it("removes the fragment before startup and keeps only the in-memory request factory", () => {
  expect(open("/finish#" + locator)).toHaveBeenCalledWith({ index: 4 }, "", "/finish");
  const request = initialSignInRequest;
  clearFinishSignInLink();
  expect(initialSignInRequest).toBeNull();
  expect(request?.("inspect")).toEqual({ locator, action: "inspect" });
  expect(request?.("claim")).toEqual({ locator, action: "claim" });
});

it.each(["", "#invalid", "#" + locator + "a", "#%2F" + "a".repeat(40), "?token=bad#" + locator])(
  "scrubs an invalid sign-in link without accepting it (case %#)",
  (suffix) => {
    expect(open("/finish/" + suffix)).toHaveBeenCalledWith({ index: 4 }, "", "/finish");
    expect(initialSignInRequest).toBeNull();
  },
);

it("leaves pairing and other routes untouched", () => {
  expect(open("/pair#token=example")).not.toHaveBeenCalled();
  expect(initialSignInRequest).toBeNull();
});
