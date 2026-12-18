// SCIENT-OWNED: until a dictation destination is chosen, a ChatGPT sign-in makes the first mic press
// ask where to dictate, beside the mic; so does a press whose saved ChatGPT or engine cannot run.
// Nothing leaves this computer until ChatGPT is chosen.
import { useGT } from "gt-react";
import { useEffect, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle } from "../../components/ui/popover";

/** "settings" leads to the other engines in Transcription settings. */
export type DictationOfferChoice = "chatgpt" | "local" | "settings";

/** ChatGPT is offered ready to dictate, or as its sign-in, or not at all. */
export type DictationOfferChatGpt = "ready" | "sign-in" | null;

type PendingOffer = {
  readonly anchor: Element | null;
  readonly chatGpt: DictationOfferChatGpt;
  readonly settle: (choice: DictationOfferChoice | null) => void;
};

let pending: PendingOffer | null = null;
let mountedOffers = 0;
const listeners = new Set<() => void>();
let lastPress: { readonly target: Element; readonly at: number } | null = null;
const PRESS_ANCHOR_MS = 1_000;

if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.target instanceof Element) lastPress = { target: event.target, at: Date.now() };
    },
    true,
  );
}

function publish(next: PendingOffer | null) {
  pending = next;
  for (const listener of listeners) listener();
}

function anchorForPress(): Element | null {
  const press = lastPress && Date.now() - lastPress.at < PRESS_ANCHOR_MS ? lastPress.target : null;
  return (
    press?.closest("button") ??
    press ??
    (document.activeElement instanceof Element ? document.activeElement : null)
  );
}

/** Whether this window can show the offer. */
export function canOfferDictation(): boolean {
  return mountedOffers > 0 && typeof document !== "undefined";
}

/** Asks where to dictate. Resolves null when dismissed, or at once when no offer can show. */
export function requestDictationOffer(
  chatGpt: DictationOfferChatGpt = "ready",
): Promise<DictationOfferChoice | null> {
  if (!canOfferDictation()) return Promise.resolve(null);
  pending?.settle(null);
  return new Promise((resolve) => {
    const offer: PendingOffer = {
      anchor: anchorForPress(),
      chatGpt,
      settle: (choice) => {
        if (pending === offer) publish(null);
        resolve(choice);
      },
    };
    publish(offer);
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Mount once per window layer; only one offer is open at a time. */
export function DictationOffer() {
  const gt = useGT();
  const offer = useSyncExternalStore(
    subscribe,
    () => pending,
    () => null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts mounted hosts so a press without one is not left waiting
  useEffect(() => {
    mountedOffers += 1;
    return () => {
      mountedOffers -= 1;
      if (mountedOffers === 0) pending?.settle(null);
    };
  }, []);
  return (
    <Popover
      open={offer !== null}
      onOpenChange={(open) => {
        if (!open) offer?.settle(null);
      }}
    >
      <PopoverPopup anchor={offer?.anchor ?? undefined} side="top" align="end" width="sm">
        <div className="flex flex-col gap-2">
          <PopoverTitle size="compact">{gt`Dictate with`}</PopoverTitle>
          {offer?.chatGpt === "ready" ? (
            <Button size="sm" autoFocus onClick={() => offer.settle("chatgpt")}>
              ChatGPT
            </Button>
          ) : offer?.chatGpt === "sign-in" ? (
            <Button size="sm" variant="outline" onClick={() => offer.settle("chatgpt")}>
              {gt`Sign in to ChatGPT`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            autoFocus={offer?.chatGpt !== "ready"}
            onClick={() => offer?.settle("local")}
          >
            {gt`This computer`}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => offer?.settle("settings")}>
            {gt`Other engines`}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
