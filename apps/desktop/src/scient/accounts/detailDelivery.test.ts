import { expect, it } from "vite-plus/test";
import { pageSealKey, sealPageSecrets } from "@t3tools/shared/scientPageSeal";
import { makeDetailDelivery } from "./detailDelivery.ts";

const key = pageSealKey("synthetic desktop");
const target = {
  tabId: "runtime",
  origin: "https://event.example",
  profileId: "work",
  token: "focus",
};
const request = (review: boolean, kind: string, revision = "one") => ({
  ...target,
  review,
  delivery: sealPageSecrets(
    key,
    {
      ...target,
      runtime: target.tabId,
      at: 100,
      offer: "detail-v1",
      kind,
      id: "entry",
      revision,
      review,
    },
    review && kind === "id" ? "•••• 123" : "sample",
  )!,
});
const focus = (kind: string) => ({ event: "focus", field: { kind }, token: target.token });

it("requires a matching live field, preview and revision, and consumes once", () => {
  const store = makeDetailDelivery(() => undefined);
  const tab = {};
  const preview = request(true, "id");
  const fill = request(false, "id");
  expect(store.open(tab, preview, key, 100)).toBeUndefined();
  store.focus(tab, focus("id"));
  expect(store.open(tab, fill, key, 100)).toBeUndefined();
  expect(store.open(tab, preview, key, 100)).toEqual({ preview: "•••• 123" });
  for (const change of [
    { tabId: "other" },
    { origin: "https://other.example" },
    { profileId: "other" },
    { token: "other" },
    { review: true },
  ])
    expect(store.open(tab, { ...fill, ...change }, key, 100)).toBeUndefined();
  expect(store.open(tab, request(false, "id", "two"), key, 100)).toBeUndefined();
  expect(store.open(tab, request(false, "email"), key, 100)).toBeUndefined();
  expect(store.open(tab, fill, pageSealKey("different desktop"), 100)).toBeUndefined();
  expect(store.open(tab, fill, key, 10100)).toBeUndefined();
  expect(store.open(tab, fill, key, 101)).toEqual({ value: "sample" });
  expect(store.open(tab, fill, key, 101)).toBeUndefined();
});
it("returns only a thumbnail for signature review and discards a cancelled offer", () => {
  const store = makeDetailDelivery(() => "thumbnail");
  const tab = {};
  store.focus(tab, focus("signature"));
  expect(store.open(tab, request(true, "signature"), key, 101)).toEqual({ preview: "thumbnail" });
  store.focus(tab, { event: "dismiss", token: target.token });
  expect(store.open(tab, request(false, "signature"), key, 102)).toBeUndefined();
});
it("an ordinary choice needs just the field and the current delivery", () => {
  const store = makeDetailDelivery(() => undefined);
  const tab = {};
  store.focus(tab, focus("email"));
  expect(store.open(tab, request(false, "email"), key, 101)).toEqual({ value: "sample" });
});
