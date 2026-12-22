import { fakeTimers } from "../../../../test/render";
import { expect, it, vi } from "vite-plus/test";
import { withInkEdit, documentViewSubscription } from "./documentViewNotifications";

function fixture() {
  const listeners = new Set<() => void>();
  const subscribe = (f: () => void) => {
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  };
  const publish = () => listeners.forEach((f) => f());
  const view = vi.fn(),
    live = vi.fn();
  subscribe(live);
  const stop = documentViewSubscription(subscribe)(view);
  return { subscribe, publish, view, live, stop };
}
it("combines local display notifications without delaying edits or unrelated subscriptions", async () => {
  const a = fixture(),
    b = fixture();
  withInkEdit(a.subscribe, () => {
    a.publish();
    a.publish();
    b.publish();
  });
  expect(a.live).toHaveBeenCalledTimes(2);
  expect(a.view).not.toHaveBeenCalled();
  expect(b.view).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(a.view).toHaveBeenCalledTimes(1));
  a.stop();
  b.stop();
});
it("publishes external changes immediately and cancels pending work on release", () => {
  using _timers = fakeTimers();
  const a = fixture();
  withInkEdit(a.subscribe, a.publish);
  a.publish();
  expect(a.view).toHaveBeenCalledTimes(1);
  withInkEdit(a.subscribe, a.publish);
  a.stop();
  vi.advanceTimersByTime(300);
  expect(a.view).toHaveBeenCalledTimes(1);
});
