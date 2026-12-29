import { useEffect, useRef } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { elapsed, observation, type Observe } from "./experience";

interface Timing {
  start: number;
  observe: Observe;
}
let navigation: (Timing & { thread: string }) | undefined;
let inputAt = -Infinity;
const requests = new Map<string, Timing & { id: EnvironmentId }>();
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
export function useComposerReadiness(id: EnvironmentId, thread: string, ready: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure after the compositor has had a frame to paint
  useEffect(() => {
    if (!ready || !visible()) return;
    let cancelled = false;
    const pending = navigation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    // Measure current visible readiness if consent discovery was still in flight on mount.
    const reportReady = () => {
      if (cancelled || !firstComposer || !visible()) return;
      const observe = observation(id, "experience");
      if (!observe) {
        if (++attempts < 5) timer = setTimeout(reportReady, 250);
        return;
      }
      firstComposer = false;
      observe("composer_ready", { elapsedMs: Math.round(performance.now()) });
    };
    nextPaint(() => {
      if (cancelled) return;
      reportReady();
      if (pending && navigation === pending && pending.thread === thread) {
        navigation = undefined;
        if (elapsed(pending.start) < 120_000)
          pending.observe("switch_ready", { elapsedMs: elapsed(pending.start) });
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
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
        entry.capture("reconnected", { elapsedMs: gapMs });
      }
    };
    arm();
    return () => clearTimeout(timer);
  }, [id, connected]);
}

/** Keys are transient, local only. Measure the command round trip separately from rendering. */
export function sent(id: EnvironmentId, message: string) {
  const observe = observation(id, "experience");
  if (!observe) return;
  const timing = { observe, id, start: performance.now() };
  requests.set(message, timing);
  if (requests.size > 64) requests.delete(requests.keys().next().value!);
  return (accepted: boolean) => {
    if (!accepted) requests.delete(message);
    observe(accepted ? "request_ack" : "send_failed", { elapsedMs: elapsed(timing.start) });
  };
}

export function observeResponse(
  id: EnvironmentId,
  runs: readonly { id: string; userMessageId: string | null }[],
  messages: readonly { id: string; role: string; runId?: string | null }[],
) {
  if (!requests.size || !visible() || typeof IntersectionObserver === "undefined") return;
  for (const [key, item] of requests) if (elapsed(item.start) > 1_800_000) requests.delete(key);
  for (let i = runs.length - 1; i >= Math.max(0, runs.length - 100); i--) {
    const run = runs[i]!;
    const key = run.userMessageId;
    if (!key) continue;
    const item = requests.get(key);
    if (!item || item.id !== id) continue;
    const response = messages.findLast((m) => m.role === "assistant" && m.runId === run.id);
    if (!response) continue;
    const element = document.querySelector(
      '[data-message-role="assistant"][data-message-id="' + CSS.escape(response.id) + '"]',
    );
    if (!element) continue;
    requests.delete(key);
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting) || !visible()) return;
      observer.disconnect();
      clearTimeout(timer);
      item.observe("first_visible", { elapsedMs: elapsed(item.start) });
    });
    const timer = setTimeout(() => observer.disconnect(), 30_000);
    observer.observe(element);
  }
}
