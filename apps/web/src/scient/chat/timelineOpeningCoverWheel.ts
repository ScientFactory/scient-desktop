import { isHorizontalWheel } from "~/components/chat/timelineScrollTarget";

/**
 * The opening cover sits over the timeline until a restored thread is positioned
 * (MessagesTimeline.tsx). A wheel over it still moves the timeline, so the reader can take over:
 * the timeline sees the wheel as reader navigation, then scrolls by its distance.
 */
export function passCoverWheelToTimeline(event: WheelEvent, timeline: HTMLElement): void {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.deltaY === 0 ||
    isHorizontalWheel(event.deltaY, event)
  ) {
    return;
  }
  event.preventDefault();

  const forwarded = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    deltaZ: event.deltaZ,
    deltaMode: event.deltaMode,
    clientX: event.clientX,
    clientY: event.clientY,
    screenX: event.screenX,
    screenY: event.screenY,
    altKey: event.altKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  });
  if (!timeline.dispatchEvent(forwarded)) return;

  const pixelsPerUnit =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? timeline.clientHeight
        : 1;
  timeline.scrollBy({ top: event.deltaY * pixelsPerUnit });
}
