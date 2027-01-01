import type {
  DesktopCodeOffer,
  DesktopCodeOfferEvent,
} from "@t3tools/contracts/scient/desktopAccountsBridge";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { WebContents } from "electron";
import { DesktopPreviewTabInputSchema } from "@t3tools/contracts/ipc";
import type { CodeBox } from "./codeBox.ts";
import { drawCodeOfferScript, nextCodePressScript } from "./codeOfferView.ts";
import * as Channels from "./protocol.ts";

const Text = Schema.String.check(Schema.isMaxLength(400));
export const decodeCodeOffer = Schema.decodeUnknownOption(
  Schema.Struct({
    tabId: DesktopPreviewTabInputSchema.fields.tabId,
    offer: Schema.NullOr(
      Schema.Struct({
        buttons: Schema.Array(
          Schema.Struct({
            id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
            label: Text,
            short: Text,
            code: Schema.optional(
              Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
            ),
            note: Schema.optional(Text),
          }),
        ).check(Schema.isMaxLength(20)),
        dir: Schema.Literals(["ltr", "rtl"]),
        attempt: Schema.Int,
      }),
    ),
  }),
);
const Pixels = Schema.Number.check(Schema.isFinite());
const Size = Pixels.check(Schema.isGreaterThan(0));
const decodeBox = Schema.decodeUnknownOption(
  Schema.Struct({
    x: Pixels,
    y: Pixels,
    right: Pixels,
    bottom: Pixels,
    width: Size,
    height: Size,
    rtl: Schema.Boolean,
    dark: Schema.Boolean,
    room: Schema.NullOr(
      Schema.Struct({ left: Pixels, right: Pixels, end: Schema.Literals(["left", "right"]) }),
    ),
    controls: Schema.Array(
      Schema.Struct({ left: Pixels, top: Pixels, right: Pixels, bottom: Pixels }),
    ).check(Schema.isMaxLength(60)),
  }),
);

interface Live {
  readonly host: WebContents;
  readonly guest: WebContents;
  offer: DesktopCodeOffer;
  box: CodeBox | null;
  shown: boolean;
  readonly stop: () => void;
}

/**
 * The found codes at each tab's code box. The page's preload says where the box is; the codes are
 * drawn in Scient's frame around the page, and a press goes to the app window that offered them,
 * which asks the server to type the code. The digits go to that frame alone, never to the page.
 */
export function makeCodeOffers(
  frameOf: (tabId: string, guest: WebContents) => WebContents | undefined,
) {
  const tabs = new Map<string, Live>();
  const tell = (live: Live, event: DesktopCodeOfferEvent) => {
    if (!live.host.isDestroyed()) live.host.send(Channels.CODE_OFFER, event);
  };
  const run = (tabId: string, live: Live, script: string) => {
    const frame = frameOf(tabId, live.guest);
    return frame
      ? frame.executeJavaScript(script).then(
          (value: unknown) => value,
          () => undefined,
        )
      : Promise.resolve(undefined);
  };
  const show = (tabId: string, live: Live, shown: boolean) => {
    if (tabs.get(tabId) !== live || live.shown === shown) return;
    live.shown = shown;
    tell(live, { tabId, shown });
  };
  const redraw = (tabId: string) => {
    const live = tabs.get(tabId);
    if (!live || live.host.isDestroyed()) return;
    const zoom = live.host.getZoomFactor();
    void run(tabId, live, drawCodeOfferScript(live.offer, live.box, zoom)).then((shown) =>
      show(tabId, live, shown === true),
    );
  };
  const drop = (tabId: string, live: Live) => {
    if (tabs.get(tabId) !== live) return;
    show(tabId, live, false);
    tabs.delete(tabId);
    live.stop();
    void run(tabId, live, drawCodeOfferScript(null, null, 1));
  };
  const start = (tabId: string, host: WebContents, guest: WebContents, offer: DesktopCodeOffer) => {
    const watch = (on: boolean) => {
      if (!guest.isDestroyed()) guest.send(Channels.WATCH_CODE_BOX, on);
    };
    // A new page starts unwatched, and the old page's box is gone with it.
    const left = () => {
      live.box = null;
      redraw(tabId);
    };
    const loaded = () => watch(true);
    const gone = () => drop(tabId, live);
    guest.on("did-navigate", left);
    guest.on("dom-ready", loaded);
    guest.once("destroyed", gone);
    host.once("destroyed", gone);
    // The app window reloaded or crashed: what it was told is lost, and it offers again itself.
    host.once("did-navigate", gone);
    host.once("render-process-gone", gone);
    const live: Live = {
      host,
      guest,
      offer,
      box: null,
      shown: false,
      stop: () => {
        watch(false);
        guest.off("did-navigate", left);
        guest.off("dom-ready", loaded);
        guest.off("destroyed", gone);
        host.off("destroyed", gone);
        host.off("did-navigate", gone);
        host.off("render-process-gone", gone);
      },
    };
    tabs.set(tabId, live);
    watch(true);
    return live;
  };
  return {
    offer(tabId: string, host: WebContents, guest: WebContents, offer: DesktopCodeOffer) {
      let live = tabs.get(tabId);
      if (live && (live.host !== host || live.guest !== guest)) {
        drop(tabId, live);
        live = undefined;
      }
      live ??= start(tabId, host, guest, offer);
      live.offer = offer;
      const current = live;
      // Each offer listens for one press; asking again ends the wait of the one before.
      if (offer.buttons.length > 0)
        void run(tabId, live, nextCodePressScript).then((pressed) => {
          if (typeof pressed !== "string" || tabs.get(tabId) !== current) return;
          if (current.offer === offer) tell(current, { tabId, pressed });
        });
      redraw(tabId);
    },
    /** Only the window that made the offer ends it: a tab moved to another window has a new one. */
    end(tabId: string, hostId: number) {
      const live = tabs.get(tabId);
      if (live?.host.id === hostId) drop(tabId, live);
    },
    moved(guest: WebContents, raw: unknown) {
      for (const [tabId, live] of tabs) {
        if (live.guest !== guest) continue;
        live.box = Option.getOrNull(decodeBox(raw));
        redraw(tabId);
      }
    },
    redraw,
  };
}
