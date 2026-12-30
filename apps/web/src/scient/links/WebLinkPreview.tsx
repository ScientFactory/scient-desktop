import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  lazy,
  Suspense,
  useEffect,
  useState,
  type ReactElement,
  type ComponentPropsWithoutRef,
} from "react";
import { withSharedTooltip } from "~/components/ui/shared-tooltip";
import { useTooltipScrollTracker } from "~/components/ui/tooltip";

const loadPopup = () => import("./LinkPopup");
const Popup = lazy(loadPopup);

/** A pointer that only crosses a link asks nothing; one that stays this long starts the lookup. */
const LOOKUP_DELAY_MS = 80;
const OPEN_DELAY_MS = 280;
const CLOSE_DELAY_MS = 160;

export type WebLinkProps = {
  link: ReactElement<ComponentPropsWithoutRef<"a">>;
  href: string;
  threadRef?: ScopedThreadRef | undefined;
  environmentId?: EnvironmentId | null | undefined;
  onWatch?: (() => void) | undefined;
};

function makeHoverTimer() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let visit = 0;
  let awaitingMove = false;
  return {
    cancel: () => clearTimeout(timer),
    schedule: (fn: () => void, delay: number) => {
      clearTimeout(timer);
      timer = setTimeout(fn, delay);
    },
    /** Whether the pointer or focus is still on the link, for work that outlasts the visit. */
    startVisit: () => {
      const own = ++visit;
      return () => own === visit;
    },
    endVisit: () => {
      visit++;
      awaitingMove = false;
    },
    awaitMove: () => {
      awaitingMove = true;
    },
    /** True once, for the first movement after the pointer entered. */
    takeMove: () => {
      const first = awaitingMove;
      awaitingMove = false;
      return first;
    },
  };
}

// Links keep only hover handlers. The popup loads browser and Library state after intent, never
// when a virtualized message first renders.
export function WebLinkPreview(props: WebLinkProps) {
  const { link, href, environmentId, threadRef } = props;
  const [active, setActive] = useState<{
    anchor: HTMLElement;
    href: string;
    since: number;
  } | null>(null);
  const [timer] = useState(makeHoverTimer);
  const tracker = useTooltipScrollTracker();
  const cancel = timer.cancel;
  const close = () => {
    cancel();
    timer.endVisit();
    setActive(null);
    tracker?.release(timer);
  };
  const leave = () => {
    cancel();
    if (!active || active.anchor.hasAttribute("aria-busy")) close();
    else timer.schedule(close, CLOSE_DELAY_MS);
  };
  const enter = (anchor: HTMLElement, keyboard: boolean) => {
    cancel();
    if (active?.anchor === anchor && active.href === href) return;
    tracker?.hover(anchor, timer, close);
    const since = performance.now();
    const present = timer.startVisit();
    const show = () => setActive({ anchor, href, since });
    if (keyboard) return show();
    timer.schedule(() => {
      void loadPopup().then(({ warmLink }) => {
        if (present()) warmLink(href, environmentId, threadRef, present);
      });
      timer.schedule(show, OPEN_DELAY_MS - LOOKUP_DELAY_MS);
    }, LOOKUP_DELAY_MS);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a virtualized row can disappear without pointerleave
  useEffect(
    () => () => {
      timer.cancel();
      timer.endVisit();
      tracker?.release(timer);
    },
    [tracker, timer],
  );

  return (
    <>
      {withSharedTooltip(link, {
        onPointerEnter: (e) => {
          if (e.pointerType === "touch") return;
          if (active?.anchor === e.currentTarget) cancel();
          timer.awaitMove();
        },
        // Scrolling can bring a link under a resting pointer; only a movement asks for its card.
        onPointerMoveCapture: (e) => {
          if (e.pointerType !== "touch" && timer.takeMove()) enter(e.currentTarget, false);
        },
        onPointerLeave: leave,
        onPointerDown: close,
        onFocus: (e) => {
          if (e.currentTarget.matches(":focus-visible")) enter(e.currentTarget, true);
        },
        onBlur: leave,
      })}
      {active?.href === href ? (
        <Suspense fallback={null}>
          <Popup
            key={href}
            {...props}
            anchor={active.anchor}
            since={active.since}
            close={close}
            hold={cancel}
            leave={leave}
          />
        </Suspense>
      ) : null}
    </>
  );
}
