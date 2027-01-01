import * as NodeEvents from "node:events";
import type { DesktopCodeOffer } from "@t3tools/contracts/scient/desktopAccountsBridge";
import type { WebContents } from "electron";
import { expect, it, vi } from "vite-plus/test";
import { decodeCodeOffer, makeCodeOffers } from "./codeOffers.ts";
import { drawCodeOfferScript, nextCodePressScript } from "./codeOfferView.ts";
import { CODE_OFFER, WATCH_CODE_BOX } from "./protocol.ts";

const box = {
  x: 10,
  y: 20,
  right: 110,
  bottom: 50,
  width: 800,
  height: 600,
  rtl: false,
  dark: false,
  room: null,
  controls: [],
};
const offer = (id: string, attempt = 0): DesktopCodeOffer => ({
  buttons: [{ id, label: "From Messages", short: "Messages", code: "314159" }],
  dir: "ltr",
  attempt,
});
const contents = () =>
  Object.assign(new NodeEvents.EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
    getZoomFactor: () => 1,
  }) as unknown as WebContents;

function setup() {
  const waits: Array<(id: string | null) => void> = [];
  const drawn: string[] = [];
  let inView = true;
  const frame = {
    executeJavaScript: (script: string) => {
      if (script === nextCodePressScript) {
        waits.at(-1)?.(null);
        return new Promise((resolve) => waits.push(resolve));
      }
      drawn.push(script);
      return Promise.resolve(inView && script.includes('"right":110'));
    },
  } as unknown as WebContents;
  const host = contents();
  const guest = contents();
  return {
    host,
    guest,
    waits,
    drawn,
    outOfView: () => (inView = false),
    offers: makeCodeOffers((_tabId, asked) => (asked === guest ? frame : undefined)),
    told: () =>
      vi
        .mocked(host.send)
        .mock.calls.map(([channel, event]) => (channel === CODE_OFFER ? event : null)),
  };
}

it("says when the box comes into view and leaves it, and passes on only the offer on show", async () => {
  const { offers, host, guest, waits, told, outOfView } = setup();
  offers.offer("tab", host, guest, offer("first"));
  expect(guest.send).toHaveBeenLastCalledWith(WATCH_CODE_BOX, true);
  offers.moved(guest, box);
  await vi.waitFor(() => expect(told()).toEqual([{ tabId: "tab", shown: true }]));
  offers.offer("tab", host, guest, offer("second"));
  // A press on the buttons that were replaced types nothing.
  waits[0]!("first");
  waits[1]!("second");
  await vi.waitFor(() => expect(told()).toHaveLength(2));
  expect(told()[1]).toEqual({ tabId: "tab", pressed: "second" });
  outOfView();
  offers.redraw("tab");
  await vi.waitFor(() => expect(told().at(-1)).toEqual({ tabId: "tab", shown: false }));
});

it("watches the next page afresh and stops for the window that made the offer", async () => {
  const { offers, host, guest, told, drawn } = setup();
  offers.offer("tab", host, guest, offer("first"));
  offers.moved(guest, box);
  await vi.waitFor(() => expect(told()).toEqual([{ tabId: "tab", shown: true }]));
  // Another page's box never keeps the old page's place.
  guest.emit("did-navigate");
  await vi.waitFor(() => expect(told().at(-1)).toEqual({ tabId: "tab", shown: false }));
  vi.mocked(guest.send).mockClear();
  guest.emit("dom-ready");
  expect(guest.send).toHaveBeenCalledWith(WATCH_CODE_BOX, true);
  offers.end("tab", -1);
  expect(guest.send).not.toHaveBeenCalledWith(WATCH_CODE_BOX, false);
  offers.end("tab", host.id);
  expect(guest.send).toHaveBeenLastCalledWith(WATCH_CODE_BOX, false);
  expect(guest.listenerCount("dom-ready")).toBe(0);
  const count = drawn.length;
  offers.moved(guest, box);
  expect(drawn).toHaveLength(count);
});

// regression: after a reload the buttons stayed up with the toolbar's copy beside them.
it("takes the buttons down when the app window reloads, and says so again when it offers", async () => {
  const { offers, host, guest, told, drawn } = setup();
  offers.offer("tab", host, guest, offer("first"));
  offers.moved(guest, box);
  await vi.waitFor(() => expect(told()).toEqual([{ tabId: "tab", shown: true }]));
  host.emit("did-navigate");
  expect(drawn.at(-1)).toBe(drawCodeOfferScript(null, null, 1));
  expect(host.listenerCount("render-process-gone")).toBe(0);
  offers.offer("tab", host, guest, offer("first"));
  offers.moved(guest, box);
  await vi.waitFor(() =>
    expect(told()).toEqual([
      { tabId: "tab", shown: true },
      { tabId: "tab", shown: false },
      { tabId: "tab", shown: true },
    ]),
  );
});

it("ignores a place that isn't one, and refuses an offer without its parts", async () => {
  const { offers, host, guest, drawn } = setup();
  offers.offer("tab", host, guest, offer("first"));
  offers.moved(guest, { ...box, width: 0 });
  offers.moved(guest, { ...box, x: Number.NaN });
  offers.moved(guest, { ...box, room: { left: 10, right: 90, end: "top" } });
  offers.moved(contents(), box);
  expect(drawn.some((script) => script.includes('"right":110'))).toBe(false);
  expect(decodeCodeOffer({ tabId: "tab", offer: offer("a") })._tag).toBe("Some");
  expect(decodeCodeOffer({ tabId: "tab", offer: null })._tag).toBe("Some");
  expect(decodeCodeOffer({ tabId: "tab", offer: { buttons: [] } })._tag).toBe("None");
});
