import type { MarkdownViewAnchor } from "../prosemirror/view";

/**
 * Switching one open document between Rendered and Source: never a save or an undo step. Both
 * views stay mounted; only the active one takes input. A dormant view catches up to the accepted
 * version just before it takes over, and takes over only if it then shows that exact version.
 */

/**
 * A place in the document, as UTF-16 offsets into the source version it was captured at. One
 * shape for both views: Rendered's editor defines it, Source captures and applies the same.
 */
export type { MarkdownViewAnchor };

export type MarkdownViewKind = "rendered" | "source";

/** The accepted document a view must show before it may take input. */
export interface MarkdownViewTarget {
  readonly source: string;
  readonly editVersion: number;
}

export interface MarkdownViewRequestOptions {
  /** One-based source line to show, from "open source at line". */
  readonly revealLine?: number;
  /** Whether the target takes keyboard focus. Defaults to true. */
  readonly focus?: boolean;
  /**
   * A step of the document's history the other view could not show. Source takes it as it takes
   * input, only if the document is still at `basedOnVersion`. It goes with this request alone:
   * dropped when the request is cancelled, fails, is held or replaced; a retry or an already
   * active target never takes it.
   */
  readonly historyStep?: MarkdownViewHistoryStep;
}

export interface MarkdownViewHistoryStep {
  readonly direction: "undo" | "redo";
  readonly basedOnVersion: number;
}

/** True once the view shows the accepted document; false when it cannot. */
export type MarkdownViewPreparation = boolean | Promise<boolean>;

export interface MarkdownViewParticipant {
  /** An input method is composing here; the switch waits until it ends. */
  isComposing(): boolean;
  /** Input this view must keep until it is corrected or undone. The switch is held with it. */
  holdReason(): string | null;
  /** The edit version this view shows exactly, or null. */
  shownVersion(): number | null;
  /**
   * Brings this view to `target` without giving it input. Synchronous for bounded changes; a
   * promise for cold or document-wide work, which must stop once `signal` aborts, and which
   * follows the document itself when it changes meanwhile.
   */
  prepare(target: MarkdownViewTarget, signal: AbortSignal): MarkdownViewPreparation;
  captureAnchor(): MarkdownViewAnchor | null;
  /** Takes input, and focus unless the request said otherwise; then its history step, if any. */
  activate(anchor: MarkdownViewAnchor | null, options: MarkdownViewRequestOptions): void;
  /** Loses input synchronously, before the other view takes it. */
  deactivate(): void;
  /** Shows a one-based source line in this view while it is already active. */
  reveal?(line: number): void;
  /** Takes keyboard focus back while active, with the caret it had. */
  focus?(): void;
}

export type MarkdownViewSwitchStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "preparing"; readonly target: MarkdownViewKind }
  /** Waiting for an input method to finish composing in the active view. */
  | { readonly kind: "deferred"; readonly target: MarkdownViewKind }
  | { readonly kind: "held"; readonly target: MarkdownViewKind; readonly reason: string }
  | { readonly kind: "failed"; readonly target: MarkdownViewKind; readonly error: unknown };

interface MarkdownViewSwitchState {
  readonly active: MarkdownViewKind;
  /** Views that have been asked for; each stays mounted from then on. */
  readonly mounted: ReadonlySet<MarkdownViewKind>;
  /** Bumped when a view is built anew from the document (it could not catch up otherwise). */
  readonly generation: Readonly<Record<MarkdownViewKind, number>>;
  /**
   * The active view is still catching up after the view with input failed: it is shown, but
   * takes no input and runs no catch-up of its own until it shows the accepted version.
   */
  readonly catchingUp: MarkdownViewKind | null;
  readonly status: MarkdownViewSwitchStatus;
}

type MarkdownViewRequestResult =
  | "active"
  | "switched"
  | "preparing"
  | "deferred"
  | "held"
  | "failed";

export interface MarkdownViewSwitch {
  getState(): MarkdownViewSwitchState;
  subscribe(listener: () => void): () => void;
  request(
    target: MarkdownViewKind,
    options?: MarkdownViewRequestOptions,
  ): MarkdownViewRequestResult;
  /** Gives up an unfinished request; the active view keeps input. */
  cancel(): void;
  /** Asks again for the view that failed or was held. */
  retry(): MarkdownViewRequestResult;
  /** An input method finished composing; a deferred request runs now. */
  compositionEnded(): void;
  /** The accepted source changed; a hold may have cleared. */
  sourceChanged(): void;
  /** Mounts a view ahead of a request, without changing which view is active. */
  prewarm(kind: MarkdownViewKind): void;
  register(kind: MarkdownViewKind, participant: MarkdownViewParticipant): () => void;
  /**
   * A view could not be built for the document (its text cannot be shown that way). It is
   * unmounted and a request for it fails; when it had input, the other view takes it. False
   * when the other view could not be built either: nothing can show the document.
   */
  mountFailed(kind: MarkdownViewKind, error: unknown): boolean;
  /** Gives the active view keyboard focus again, for a control that took it (Stop, Dismiss). */
  focusActive(): void;
  dispose(): void;
}

interface MarkdownViewSwitchOptions {
  readonly initial: MarkdownViewKind;
  /** Reads the accepted version now, synchronously. */
  readonly readTarget: () => MarkdownViewTarget;
  /** Closes the document's current typing group. Called once per completed switch. */
  readonly closeHistoryGroup?: () => void;
  readonly onActivated?: (kind: MarkdownViewKind) => void;
}

interface Desired {
  readonly id: number;
  readonly target: MarkdownViewKind;
  readonly options: MarkdownViewRequestOptions;
}

/** How often a deferred request looks again whether the composition it waits for has ended. */
const COMPOSITION_RECHECK_MS = 150;
/**
 * How long a requested Source view may go without registering (its editor attaching) before
 * the request fails and the next one mounts it anew. Rendered registers only once its text is
 * parsed, which a long file may take; its opening shows that and offers Stop.
 */
export const SOURCE_REGISTRATION_MS = 20_000;

export function createMarkdownViewSwitch(options: MarkdownViewSwitchOptions): MarkdownViewSwitch {
  const participants = new Map<MarkdownViewKind, MarkdownViewParticipant>();
  const listeners = new Set<() => void>();
  let state: MarkdownViewSwitchState = {
    active: options.initial,
    mounted: new Set([options.initial]),
    generation: { rendered: 0, source: 0 },
    catchingUp: null,
    status: { kind: "idle" },
  };
  let desired: Desired | null = null;
  let lastRequest: Desired | null = null;
  let nextId = 1;
  let inFlight: {
    readonly request: Desired;
    readonly accepted: MarkdownViewTarget;
    readonly controller: AbortController;
  } | null = null;
  let disposed = false;
  /** The view that took over from one that failed, catching up before it takes input. */
  let recovering: AbortController | null = null;
  /**
   * That view, until it takes input. A request for the other view pauses its catch-up; one that
   * ends without a switch (given up, failed or held) lets it go on.
   */
  let awaitingInput: MarkdownViewKind | null = null;
  /**
   * A request for the other view is open: the view left input waits, still without input, as
   * a cancelled, failed, held or reversed request lets it go on catching up.
   */
  const pauseRecovery = () => {
    recovering?.abort();
    recovering = null;
  };
  const stopRecovering = () => {
    pauseRecovery();
    if (state.catchingUp !== null) emit({ catchingUp: null });
  };
  /** Views that could not be built since they were last asked for. */
  const failedMounts = new Set<MarkdownViewKind>();

  const emit = (next: Partial<MarkdownViewSwitchState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  const setStatus = (status: MarkdownViewSwitchStatus) => {
    const current = state.status;
    if (
      current.kind === status.kind &&
      (current.kind === "idle" ||
        (status.kind !== "idle" &&
          current.target === status.target &&
          (status.kind !== "held" ||
            (current.kind === "held" && current.reason === status.reason))))
    )
      return;
    emit({ status });
  };
  const abortInFlight = () => {
    inFlight?.controller.abort();
    inFlight = null;
  };
  const isCurrent = (request: Desired) => desired === request && !disposed;
  const fail = (request: Desired, error: unknown): MarkdownViewRequestResult => {
    if (!isCurrent(request)) return "preparing";
    desired = null;
    stopWaitingForRegistration();
    abortInFlight();
    setStatus({ kind: "failed", target: request.target, error });
    resumeRecovery();
    return "failed";
  };
  let compositionCheck: ReturnType<typeof setTimeout> | null = null;
  const stopCompositionCheck = () => {
    if (compositionCheck !== null) clearTimeout(compositionCheck);
    compositionCheck = null;
  };
  let registration: {
    readonly request: Desired;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  const stopWaitingForRegistration = () => {
    if (registration !== null) clearTimeout(registration.timer);
    registration = null;
  };
  /** A requested Source that never registers fails, and is unmounted to be built anew. */
  const waitForRegistration = (request: Desired) => {
    if (request.target !== "source" || registration?.request === request) return;
    stopWaitingForRegistration();
    const timer = setTimeout(() => {
      registration = null;
      if (!isCurrent(request) || participants.has(request.target)) return;
      const mounted = new Set(state.mounted);
      mounted.delete(request.target);
      emit({
        mounted,
        generation: { ...state.generation, [request.target]: state.generation[request.target] + 1 },
      });
      fail(request, new Error(`The ${request.target} view did not open.`));
    }, SOURCE_REGISTRATION_MS);
    registration = { request, timer };
  };
  /**
   * Waits for the origin's composition to end. Besides its notice, the deferral checks again on
   * its own: a composition can end with no notice (its field removed, or an input method that
   * never ends it), and the request must not wait for one forever.
   */
  const defer = (request: Desired): MarkdownViewRequestResult => {
    setStatus({ kind: "deferred", target: request.target });
    stopCompositionCheck();
    const check = () => {
      compositionCheck = null;
      if (!isCurrent(request) || state.status.kind !== "deferred") return;
      if (participants.get(state.active)?.isComposing())
        compositionCheck = setTimeout(check, COMPOSITION_RECHECK_MS);
      else run();
    };
    compositionCheck = setTimeout(check, COMPOSITION_RECHECK_MS);
    return "deferred";
  };
  const hold = (request: Desired, reason: string): MarkdownViewRequestResult => {
    desired = null;
    stopWaitingForRegistration();
    abortInFlight();
    setStatus({ kind: "held", target: request.target, reason });
    resumeRecovery();
    return "held";
  };

  /** The document changed since `target` was asked for, and the view does not show it. */
  const movedPast = (view: MarkdownViewParticipant, target: MarkdownViewTarget) => {
    const { editVersion } = options.readTarget();
    return editVersion !== target.editVersion && editVersion !== view.shownVersion();
  };

  /** Builds the active view anew from the accepted document; it registers with input. */
  const rebuild = (kind: MarkdownViewKind) => {
    awaitingInput = null;
    participants.delete(kind);
    emit({
      generation: { ...state.generation, [kind]: state.generation[kind] + 1 },
      catchingUp: null,
    });
  };
  /**
   * The view that failed had input: the other one catches up to the accepted version and takes
   * input (and focus) there, keeping its blocks, undo and waiting uploads. One that cannot show the
   * text is built anew from the document. A view not built yet mounts now, with input, on the
   * accepted version.
   */
  const recover = (kind: MarkdownViewKind) => {
    recovering?.abort();
    recovering = null;
    const survivor = participants.get(kind);
    if (survivor === undefined) {
      awaitingInput = null;
      if (state.catchingUp !== null) emit({ catchingUp: null });
      return;
    }
    if (state.catchingUp !== kind) emit({ catchingUp: kind });
    const accepted = options.readTarget();
    const controller = new AbortController();
    const finish = (ready: boolean) => {
      if (disposed || controller.signal.aborted) return;
      if (recovering === controller) recovering = null;
      if (state.active !== kind || participants.get(kind) !== survivor) return;
      if (!ready || survivor.shownVersion() !== options.readTarget().editVersion)
        return rebuild(kind);
      awaitingInput = null;
      emit({ catchingUp: null });
      try {
        survivor.activate(null, {});
      } catch {
        // It cannot take input either: built anew from the document, with input.
        rebuild(kind);
      }
    };
    let prepared: MarkdownViewPreparation;
    try {
      prepared =
        survivor.shownVersion() === accepted.editVersion
          ? true
          : survivor.prepare(accepted, controller.signal);
    } catch {
      return finish(false);
    }
    if (typeof prepared === "boolean") return finish(prepared);
    recovering = controller;
    prepared.then(
      (ready) => {
        // The document moved again just as the view caught up.
        if (ready && recovering === controller && movedPast(survivor, accepted)) recover(kind);
        else finish(ready);
      },
      () => finish(false),
    );
  };
  /** Goes on catching up the view left input, once no request for the other view is open. */
  const resumeRecovery = () => {
    if (disposed || desired !== null || recovering !== null) return;
    if (awaitingInput !== null && awaitingInput === state.active) recover(awaitingInput);
  };

  /** A view that cannot show the document, or take input: see `mountFailed`. */
  const viewFailed = (kind: MarkdownViewKind, error: unknown): boolean => {
    if (disposed) return true;
    const other: MarkdownViewKind = kind === "rendered" ? "source" : "rendered";
    if (failedMounts.has(other)) return false;
    failedMounts.add(kind);
    if (state.active === kind) stopRecovering();
    // Whatever it registered before failing no longer shows the document.
    participants.delete(kind);
    if (inFlight?.request.target === kind) abortInFlight();
    const mounted = new Set(state.mounted);
    mounted.delete(kind);
    if (desired?.target === kind) {
      desired = null;
      stopWaitingForRegistration();
    }
    if (state.active === kind) {
      mounted.add(other);
      desired = null;
      abortInFlight();
      awaitingInput = other;
      emit({ active: other, mounted, status: { kind: "failed", target: kind, error } });
      options.onActivated?.(other);
      recover(other);
      return true;
    }
    emit({ mounted, status: { kind: "failed", target: kind, error } });
    resumeRecovery();
    return true;
  };

  const run = (): MarkdownViewRequestResult => {
    stopCompositionCheck();
    const request = desired;
    if (disposed || request === null) return "active";
    if (request.target === state.active) {
      desired = null;
      stopWaitingForRegistration();
      abortInFlight();
      setStatus({ kind: "idle" });
      resumeRecovery();
      if (request.options.revealLine !== undefined)
        participants.get(state.active)?.reveal?.(request.options.revealLine);
      return "active";
    }
    const origin = participants.get(state.active);
    if (origin?.isComposing()) return defer(request);
    const reason = origin?.holdReason() ?? null;
    if (reason !== null) return hold(request, reason);
    const target = participants.get(request.target);
    if (target === undefined) {
      // The view mounts now and registers once it can show the document.
      if (!state.mounted.has(request.target))
        emit({ mounted: new Set([...state.mounted, request.target]) });
      setStatus({ kind: "preparing", target: request.target });
      waitForRegistration(request);
      return "preparing";
    }
    stopWaitingForRegistration();
    // One preparation at a time; when it settles it runs the newest request.
    if (inFlight !== null) {
      setStatus({ kind: "preparing", target: request.target });
      return "preparing";
    }
    const accepted = options.readTarget();
    const controller = new AbortController();
    let prepared: MarkdownViewPreparation;
    try {
      prepared =
        target.shownVersion() === accepted.editVersion
          ? true
          : target.prepare(accepted, controller.signal);
    } catch (error) {
      return fail(request, error);
    }
    if (typeof prepared !== "boolean") {
      const flight = { request, accepted, controller };
      inFlight = flight;
      setStatus({ kind: "preparing", target: request.target });
      prepared.then(
        (ready) => settle(flight, ready, null),
        (error: unknown) => settle(flight, false, error),
      );
      return "preparing";
    }
    return commit(request, target, prepared, null);
  };

  const settle = (
    flight: NonNullable<typeof inFlight>,
    ready: boolean,
    error: unknown,
  ): MarkdownViewRequestResult | undefined => {
    if (inFlight !== flight) return undefined;
    inFlight = null;
    if (flight.controller.signal.aborted || disposed) return undefined;
    const request = desired;
    // A reversal or a newer request while this ran decides what happens now.
    if (request === null) return undefined;
    if (request !== flight.request) return run();
    const target = participants.get(request.target);
    if (target === undefined) return run();
    // The document moved again just as the view caught up; the origin view keeps input meanwhile.
    if (error === null && movedPast(target, flight.accepted)) return run();
    return commit(request, target, ready, error);
  };

  /** Hands input over if, right now, everything still holds. */
  const commit = (
    request: Desired,
    target: MarkdownViewParticipant,
    ready: boolean,
    error: unknown,
  ): MarkdownViewRequestResult => {
    if (!isCurrent(request)) return "preparing";
    // A refusal, or a view that still does not show the document, is a failure the writer can
    // retry; it is never retried on its own.
    if (!ready) return fail(request, error);
    if (target.shownVersion() !== options.readTarget().editVersion)
      return fail(request, new Error(`The ${request.target} view did not show the current text.`));
    const origin = participants.get(state.active);
    if (origin?.isComposing()) return defer(request);
    const reason = origin?.holdReason() ?? null;
    if (reason !== null) return hold(request, reason);
    const anchor = origin?.captureAnchor() ?? null;
    origin?.deactivate();
    desired = null;
    stopWaitingForRegistration();
    awaitingInput = null;
    emit({ active: request.target, catchingUp: null, status: { kind: "idle" } });
    options.closeHistoryGroup?.();
    try {
      target.activate(anchor, request.options);
    } catch (error) {
      // It cannot take input: unmounted (built anew when asked for again), and the view it came
      // from takes input back.
      if (!viewFailed(request.target, error))
        emit({ status: { kind: "failed", target: request.target, error } });
      return "failed";
    }
    options.onActivated?.(request.target);
    return "switched";
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    request: (target, requestOptions = {}) => {
      if (disposed) return "failed";
      // Asked for again (the text may have changed): it is built anew.
      failedMounts.delete(target);
      if (target !== state.active) pauseRecovery();
      desired = { id: nextId++, target, options: requestOptions };
      lastRequest = desired;
      return run();
    },
    cancel: () => {
      desired = null;
      stopWaitingForRegistration();
      stopCompositionCheck();
      abortInFlight();
      setStatus({ kind: "idle" });
      resumeRecovery();
    },
    retry: () => {
      if (disposed) return "failed";
      const status = state.status;
      if (status.kind !== "failed" && status.kind !== "held") return "active";
      // The view that failed, which may have had input rather than having been asked for.
      const asked = lastRequest?.target === status.target ? lastRequest.options : {};
      const { historyStep: _dropped, ...retried } = asked;
      failedMounts.delete(status.target);
      if (status.target !== state.active) pauseRecovery();
      desired = { id: nextId++, target: status.target, options: retried };
      lastRequest = desired;
      return run();
    },
    compositionEnded: () => {
      if (state.status.kind === "deferred") run();
    },
    sourceChanged: () => {
      if (disposed) return;
      if (state.status.kind === "held") {
        const reason = participants.get(state.active)?.holdReason() ?? null;
        if (reason === null) {
          setStatus({ kind: "idle" });
          resumeRecovery();
        } else setStatus({ ...state.status, reason });
      }
    },
    prewarm: (kind) => {
      if (disposed || state.mounted.has(kind) || failedMounts.has(kind)) return;
      emit({ mounted: new Set([...state.mounted, kind]) });
    },
    register: (kind, participant) => {
      participants.set(kind, participant);
      if (registration?.request.target === kind) stopWaitingForRegistration();
      if (kind !== state.active) participant.deactivate();
      // A request that mounted this view continues once the view can show the document.
      if (desired?.target === kind && inFlight === null) queueMicrotask(run);
      // A view replaced while it catches up (its editor attached anew) catches up as the new one.
      if (awaitingInput === kind)
        queueMicrotask(() => {
          if (participants.get(kind) !== participant || awaitingInput !== kind) return;
          recovering?.abort();
          recovering = null;
          resumeRecovery();
        });
      return () => {
        if (participants.get(kind) !== participant) return;
        participants.delete(kind);
        if (inFlight?.request.target === kind) abortInFlight();
        // A request waiting on it goes on once it registers again, or fails if it never does.
        if (!disposed && desired?.target === kind) waitForRegistration(desired);
      };
    },
    mountFailed: viewFailed,
    focusActive: () => {
      if (!disposed) participants.get(state.active)?.focus?.();
    },
    dispose: () => {
      disposed = true;
      stopRecovering();
      desired = null;
      stopCompositionCheck();
      stopWaitingForRegistration();
      abortInFlight();
      participants.clear();
      listeners.clear();
    },
  };
}
