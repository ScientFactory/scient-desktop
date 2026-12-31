import { useEffect, useRef } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { clientDimensions, elapsed, observation, type Observe } from "./experience";
import { observeReadyComposer } from "./client";

interface Timing {
  start: number;
  observe: Observe;
}
let navigation: (Timing & { thread: string }) | undefined;
let inputAt = -Infinity;
interface RequestTiming extends Timing {
  id: EnvironmentId;
  thread: string;
  accepted?: boolean;
  seenMs?: number;
  dispose?: () => void;
}
const requests = new Map<string, RequestTiming>();
function drop(key: string) {
  requests.get(key)?.dispose?.();
  requests.delete(key);
}
export function leaveThread(thread: string) {
  for (const [key, item] of requests) if (item.thread === thread) drop(key);
}
const visible = () => document.visibilityState === "visible";
export function switchStarted(id: EnvironmentId, thread: string) {
  const observe = observation(id, "experience");
  navigation = observe && visible() ? { observe, thread, start: performance.now() } : undefined;
}

function nextPaint(f: () => void) {
  if (!visible() || typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (visible()) f();
    }),
  );
}

export function inputPaint(id: EnvironmentId) {
  if (!visible() || elapsed(inputAt) < 30_000) return;
  const observe = observation(id, "experience");
  if (!observe) return;
  inputAt = performance.now();
  const start = inputAt;
  nextPaint(() => observe("input_paint", { elapsedMs: elapsed(start) }));
}

let firstComposer = true;
let initialVisible = typeof document !== "undefined" && visible();
let readyPaint: number | undefined;
export function useComposerReadiness(id: EnvironmentId, thread: string, ready: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure after the compositor has had a frame to paint
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    const paint = () => {
      dispose?.();
      if (!visible()) {
        initialVisible = false;
        navigation = undefined;
        return;
      }
      const pending = navigation;
      nextPaint(() => {
        if (cancelled) return;
        if (firstComposer) {
          readyPaint ??= Math.round(performance.now());
          try {
            const fields = clientDimensions(id);
            dispose = observeReadyComposer(
              id,
              () =>
                firstComposer && !cancelled && visible()
                  ? {
                      name: "work.observed",
                      properties: {
                        ...fields,
                        signal: "experience",
                        step: "composer_ready",
                        ...(initialVisible && readyPaint !== undefined
                          ? { elapsedMs: readyPaint }
                          : {}),
                      },
                    }
                  : null,
              () => {
                firstComposer = false;
              },
            );
          } catch {
            /* A missing analytics service does not affect the composer. */
          }
        }
        if (pending && navigation === pending && pending.thread === thread) {
          navigation = undefined;
          if (elapsed(pending.start) < 120_000)
            pending.observe("switch_ready", { elapsedMs: elapsed(pending.start) });
        }
      });
    };
    paint();
    document.addEventListener("visibilitychange", paint);
    return () => {
      cancelled = true;
      dispose?.();
      document.removeEventListener("visibilitychange", paint);
    };
  }, [ready, id, thread]);
}

export function useConnectionTiming(id: EnvironmentId, connected: boolean) {
  const previous = useRef<{
    id: EnvironmentId;
    connected: boolean;
    capture?: Observe | undefined;
    gap?: Timing;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe connection transitions, excluding an initial pending handshake
  useEffect(() => {
    const prior = previous.current?.id === id ? previous.current : null;
    if (!connected) {
      if (!prior?.connected) {
        if (!prior) previous.current = { id, connected };
        return;
      }
      const observe = observation(id, "experience") ?? prior.capture;
      previous.current = {
        id,
        connected,
        ...(observe ? { gap: { observe, start: performance.now() } } : {}),
      };
      return;
    }
    const entry = { id, connected, capture: undefined as Observe | undefined };
    previous.current = entry;
    const gap = prior?.gap;
    const gapMs = gap ? elapsed(gap.start) : 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const arm = () => {
      if (previous.current !== entry) return;
      entry.capture = observation(id, "experience");
      if (!entry.capture) {
        if (++attempts < 5) timer = setTimeout(arm, 250);
        return;
      }
      // An outage cannot report through an absent connection. Send the pair once, only
      // after the same server context is verified again. Never cross a server restart.
      if (gap && gap.observe.context === entry.capture.context) {
        entry.capture("disconnected");
        entry.capture("reconnected", gapMs < 60_000 ? { elapsedMs: gapMs } : {});
      }
    };
    arm();
    return () => clearTimeout(timer);
  }, [id, connected]);
}

/** Keys are transient, local only. Measure the command round trip separately from rendering. */
export function sent(id: EnvironmentId, thread: string, message: string) {
  const observe = observation(id, "experience");
  if (!observe) return;
  const timing: RequestTiming = { observe, id, thread, start: performance.now() };
  drop(message);
  if (visible()) {
    const hide = () => {
      if (!visible()) drop(message);
    };
    document.addEventListener("visibilitychange", hide);
    const timer = setTimeout(() => drop(message), 120_000);
    timing.dispose = () => {
      document.removeEventListener("visibilitychange", hide);
      clearTimeout(timer);
    };
    requests.set(message, timing);
    if (requests.size > 64) drop(requests.keys().next().value!);
  }
  return (outcome: "accepted" | "queued" | "failed") => {
    observe(outcome === "failed" ? "send_failed" : "request_ack", {
      elapsedMs: elapsed(timing.start),
    });
    if (requests.get(message) !== timing) return;
    if (outcome !== "accepted") return drop(message);
    timing.accepted = true;
    reportSeen(message, timing);
  };
}

function reportSeen(key: string, item: RequestTiming) {
  if (!item.accepted || item.seenMs === undefined || !visible() || requests.get(key) !== item)
    return;
  drop(key);
  item.observe("first_visible", { elapsedMs: item.seenMs });
}

const watching = new WeakSet<RequestTiming>();
export function observeResponse(
  id: EnvironmentId,
  runs: readonly { id: string; userMessageId: string | null }[],
  messages: readonly { id: string; role: string; runId?: string | null }[],
) {
  if (!requests.size || !visible() || typeof IntersectionObserver === "undefined") return;

  for (let i = runs.length - 1; i >= Math.max(0, runs.length - 100); i--) {
    const run = runs[i]!;
    const key = run.userMessageId;
    if (!key) continue;
    const item = requests.get(key);
    if (!item || item.id !== id || item.seenMs !== undefined || watching.has(item)) continue;
    const response = messages.findLast((m) => m.role === "assistant" && m.runId === run.id);
    if (!response) continue;
    const element = document.querySelector(
      '[data-message-role="assistant"][data-message-id="' + CSS.escape(response.id) + '"]',
    );
    if (!element) continue;
    watching.add(item);
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting) || !visible()) return;
      observer.disconnect();
      item.seenMs = elapsed(item.start);
      reportSeen(key, item);
    });
    const previous = item.dispose;
    item.dispose = () => {
      previous?.();
      observer.disconnect();
    };
    observer.observe(element);
  }
}
