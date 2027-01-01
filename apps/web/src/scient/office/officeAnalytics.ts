/**
 * What people do in the Word, PowerPoint and Excel editors: docs/internals/scient-product-analytics.md.
 * Callers pass closed names, counts and times. No parameter takes what a document says or is
 * called, except the key of `lastProblems`, which stays here. No call can throw into an editor.
 */
import {
  isOfficeEdit,
  OFFICE_REASONS,
  OFFICE_SESSION_STEPS,
  type OfficeAction,
  type OfficeApp,
  type OfficeEnding,
  type OfficeGiveUp,
  type OfficeReason,
  type OfficeResult,
  type OfficeSessionStep,
  type OfficeStep,
  type OfficeSurface,
  type OfficeSwitch,
  type OfficeVia,
} from "@scientfactory/analytics/office";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientAnalyticsUiEvent } from "@t3tools/contracts/scientAnalytics";

import { recordScientAnalyticsInContext, scientAnalyticsProductContext } from "../analytics/client";
import { clientDimensions } from "../analytics/experience";
import { type OfficeFacts, readOfficeFacts } from "./officeFacts";
import { safely } from "./safely";
import { typingDelay } from "./typingDelay";

type Properties = Record<string, ScientAnalyticsUiEvent["properties"][string] | undefined>;
export type OfficeSend = (name: string, properties: Properties) => void;
/** What may be sent from now on, under the consent that holds now. Undefined: record nothing. */
export type OfficeConsent = () => OfficeSend | undefined;

/** Without a key, click or scroll for this long a session is over; going on starts another one. */
export const IDLE_MS = 10 * 60_000;
/** Longer without a key or click is a pause, not work. */
const ACTIVE_GAP_MS = 30_000;
/** Typing goes on as one action until it rests for this long. */
const TYPING_RUN_MS = 2_000;
/** Leaving within this long of a problem counts as giving up because of it. */
const GIVE_UP_MS = 2 * 60_000;
/** After someone turns to the reader, what the editor still saves belongs to the session. */
const LAST_SAVE_MS = 5_000;
const SAME_PROBLEM_EVENTS = 3;
const MOST_ACTIONS = 32;
const MOST_EARLY = 16;
const MOST_FILES = 32;

const now = () => performance.now();
const whole = (ms: number) => Math.max(0, Math.round(ms));

/** A code can come from a draft that another version of Scient stored, so it is checked here too. */
const knownReason = (reason: OfficeReason): OfficeReason =>
  Object.hasOwn(OFFICE_REASONS, reason) ? reason : "other";

/** The same `OfficeSend` for as long as the consent stays the same. */
const senders = new Map<string, { readonly context: string; readonly send: OfficeSend }>();
export const officeConsent =
  (environmentId: EnvironmentId): OfficeConsent =>
  () => {
    const context = scientAnalyticsProductContext(environmentId);
    if (context === undefined) return undefined;
    const known = senders.get(environmentId);
    if (known?.context === context) return known.send;
    const send: OfficeSend = (name, properties) => {
      const all = Object.entries({ ...clientDimensions(environmentId), ...properties }).filter(
        (entry): entry is [string, ScientAnalyticsUiEvent["properties"][string]] =>
          entry[1] !== undefined,
      );
      // Dropped there once the consent is another one.
      recordScientAnalyticsInContext(environmentId, context, {
        name,
        properties: Object.fromEntries(all),
      });
    };
    senders.set(environmentId, { context, send });
    return send;
  };

export interface OfficeProblem {
  readonly step: OfficeSessionStep;
  readonly result: OfficeResult;
  readonly reason: OfficeReason;
  readonly action?: OfficeAction | undefined;
  /** Whether the person was told. */
  readonly shown: boolean;
}
interface LastProblem extends Omit<OfficeProblem, "step"> {
  readonly step: OfficeStep;
  readonly app: OfficeApp;
  readonly at: number;
  readonly send: OfficeSend;
  readonly sessionRef?: string | undefined;
}

/** By file, only in this window and never sent: the last problem that nothing has put right. */
const lastProblems = new Map<string, LastProblem>();
/** The files whose last opening failed, and under which consent. */
const failedOpenings = new Map<string, OfficeSend>();
const remember = <Value>(files: Map<string, Value>, file: string, value: Value) => {
  files.delete(file);
  files.set(file, value);
  if (files.size > MOST_FILES) files.delete(files.keys().next().value!);
};

/** Names a file in this window. It is never sent. */
export const officeFileKey = (environmentId: string, cwd: string, path: string) =>
  JSON.stringify([environmentId, cwd, path]);

/** Someone turned to something else for this file. It counts only soon after a problem with it. */
function officeGaveUp(file: string, how: OfficeGiveUp) {
  safely(() => {
    const last = lastProblems.get(file);
    if (last === undefined) return;
    lastProblems.delete(file);
    const afterMs = now() - last.at;
    if (afterMs > GIVE_UP_MS) return;
    const { app, sessionRef, step, result, reason, action } = last;
    last.send("office.gave_up", {
      app,
      sessionRef,
      how,
      step,
      result,
      reason,
      action,
      afterMs: whole(afterMs),
    });
  });
}

const factsOf = ({ sizeBytes, itemCount, contains, containsPartial }: OfficeFacts): Properties => ({
  sizeBytes,
  itemCount,
  contains,
  containsPartial,
});

export interface OfficeOpening {
  readonly ready: (known?: {
    readonly bytes?: ArrayBuffer | Uint8Array | undefined;
    /** How large the file itself is, where `bytes` can be a changed copy of it. */
    readonly fileBytes?: number | undefined;
    /** It was still in memory from a moment before. */
    readonly kept?: boolean;
    /** Not all of it can be shown. */
    readonly limited?: boolean;
  }) => void;
  readonly failed: (reason: OfficeReason) => void;
  /** It waits for the person, such as for a password: its times say nothing. */
  readonly waits: () => void;
  /** The view is gone. It says so only if nothing had come of the opening yet. */
  readonly left: () => void;
}

const nothing = () => {};
const UNSEEN: OfficeOpening = { ready: nothing, failed: nothing, waits: nothing, left: nothing };

/** One opening of a file, from the request until it can be used, fails or is left. */
export function officeOpening(options: {
  readonly consent: OfficeConsent;
  readonly app: OfficeApp;
  readonly surface: OfficeSurface;
  readonly file: string;
  readonly editing: OfficeSwitch;
}): OfficeOpening {
  const { consent, app, surface, file, editing } = options;
  const send = consent();
  if (send === undefined) return UNSEEN;
  const startedAt = now();
  let isDone = false;
  let isUntimed = document.visibilityState === "hidden";
  const onVisibility = () => {
    isUntimed ||= document.visibilityState === "hidden";
  };
  document.addEventListener("visibilitychange", onVisibility);
  const finish = (properties: Properties, facts?: Promise<OfficeFacts | undefined>) => {
    if (isDone) return;
    isDone = true;
    document.removeEventListener("visibilitychange", onVisibility);
    const afterFailure = failedOpenings.get(file) === send;
    const tell = (known?: OfficeFacts) =>
      safely(() => {
        send("office.opened", {
          app,
          surface,
          switch: editing,
          afterFailure,
          ...(known && factsOf(known)),
          ...properties,
        });
      });
    if (facts === undefined) tell();
    else void facts.then(tell, () => tell());
  };
  return {
    ready: ({ bytes, fileBytes, kept = false, limited = false } = {}) =>
      safely(() => {
        const at = now();
        finish(
          {
            outcome: "ready",
            kept,
            limited,
            ...(fileBytes !== undefined && { sizeBytes: fileBytes }),
            ...(!isUntimed && { readyMs: whole(at - startedAt) }),
          },
          bytes && readOfficeFacts(app, bytes),
        );
        failedOpenings.delete(file);
        if (lastProblems.get(file)?.step === "open") lastProblems.delete(file);
      }),
    failed: (given: OfficeReason) =>
      safely(() => {
        if (isDone) return;
        const reason = knownReason(given);
        finish({ outcome: "failed", reason });
        remember(failedOpenings, file, send);
        remember(lastProblems, file, {
          app,
          step: "open",
          result: "failed",
          reason,
          shown: true,
          at: now(),
          send,
        });
      }),
    waits: () => {
      isUntimed = true;
    },
    left: () =>
      safely(() =>
        finish({ outcome: "left", ...(!isUntimed && { waitedMs: whole(now() - startedAt) }) }),
      ),
  };
}

/**
 * What came of a draft or a merge before the document was on screen, and the consent it happened
 * under. The first stretch tells it.
 */
interface Early {
  readonly send: OfficeSend;
  readonly tell: (session: OfficeSession) => void;
}
const isEarly = (step: OfficeSessionStep) => step === "draft" || step === "merge";
function keepEarly(early: Early[], consent: OfficeConsent, tell: Early["tell"]) {
  safely(() => {
    const send = consent();
    if (send !== undefined && early.length < MOST_EARLY) early.push({ send, tell });
  });
}

interface Tally {
  ok: number;
  problems: number;
  recovered: number;
}
/** One stretch of use, from its first moment on screen until its summary. */
interface Stretch {
  readonly send: OfficeSend;
  readonly ref: string;
  shownAt: number | undefined;
  visibleMs: number;
  activeMs: number;
  activeAt: number;
  presentAt: number;
  typedAt: number;
  readonly actions: Map<string, { action: OfficeAction; via: OfficeVia; count: number }>;
  otherActions: number;
  readonly steps: Map<OfficeSessionStep, Tally>;
  /** How many problems nothing has put right yet, by step and action. */
  readonly open: Map<string, number>;
  readonly sent: Map<string, number>;
  readonly saves: number[];
}

const live = new Set<OfficeSession>();
const quit = (event: Event) => {
  if ("persisted" in event && event.persisted) return;
  for (const session of live) session.pause("quit");
};

/** One open editor. It makes one summary for each stretch of use in it. */
export class OfficeSession {
  readonly #consent: OfficeConsent;
  readonly #app: OfficeApp;
  readonly #file: string;
  readonly #early: Early[];
  #facts: OfficeFacts | undefined;
  #stretch: Stretch | undefined;
  /** The one before, for a problem that comes after its summary. */
  #ended: Stretch | undefined;
  #isClosed = false;
  #isShown = false;
  #via: OfficeVia = "page";
  /** What they last touched was in this editor, so a menu that is open now is its own. */
  #isHere = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #leaving: OfficeEnding | undefined;
  readonly #typing = typingDelay();
  readonly #stop = new Set<() => void>();

  constructor(options: {
    readonly consent: OfficeConsent;
    readonly app: OfficeApp;
    readonly file: string;
    readonly bytes?: ArrayBuffer | Uint8Array | undefined;
    readonly early?: Early[];
  }) {
    this.#consent = options.consent;
    this.#early = options.early ?? [];
    this.#app = options.app;
    this.#file = options.file;
    if (options.bytes && options.consent() !== undefined)
      void readOfficeFacts(options.app, options.bytes).then((facts) => {
        this.#facts = facts;
      });
    if (live.size === 0) {
      window.addEventListener("pagehide", quit);
      window.addEventListener("scient:quit", quit);
    }
    live.add(this);
  }

  /** Listens to where the person works. Which key it was is never kept. */
  watch(root: Element): () => void {
    const page = root.ownerDocument;
    const inside = (target: EventTarget | null) => target instanceof Node && root.contains(target);
    const input = (event: Event) =>
      safely(() => {
        const element = event.target instanceof Element ? event.target : null;
        // A menu opens outside the editor's own element.
        if (element?.closest('[role="menu"], [role="menubar"]') && !inside(element)) {
          if (!this.#isHere) return;
          this.#via = "menu";
        } else {
          this.#isHere = inside(element);
          if (!this.#isHere) return;
          if (element!.closest('[role="menu"], [role="menubar"]')) this.#via = "menu";
          else if (event.type === "keydown") this.#via = "keyboard";
          else
            this.#via = element!.closest(
              'button, select, input, [role="toolbar"], [role="combobox"]',
            )
              ? "toolbar"
              : "page";
        }
        this.#present(true);
        // Without a stretch nothing may be collected.
        if (this.#via === "keyboard" && event.type === "keydown" && this.#stretch !== undefined)
          this.#typing.key(event as KeyboardEvent);
      });
    const scroll = (event: Event) => {
      if (inside(event.target)) safely(() => this.#present(false));
    };
    // Back at the window is not back at work: after a session ended, that takes a key or a click.
    const visibility = () => {
      if (this.#stretch !== undefined || this.#ended === undefined) this.show(this.#isShown);
    };
    const passive = { capture: true, passive: true } as const;
    let stopTyping = nothing;
    const stop = () => {
      this.#stop.delete(stop);
      page.removeEventListener("keydown", input, passive);
      page.removeEventListener("pointerdown", input, passive);
      page.removeEventListener("wheel", scroll, passive);
      page.removeEventListener("visibilitychange", visibility);
      safely(stopTyping);
    };
    this.#stop.add(stop);
    page.addEventListener("keydown", input, passive);
    page.addEventListener("pointerdown", input, passive);
    page.addEventListener("wheel", scroll, passive);
    page.addEventListener("visibilitychange", visibility);
    safely(() => {
      stopTyping = this.#typing.watch();
    });
    return stop;
  }

  /** Whether the editor is the view that shows. */
  show(isShown: boolean) {
    safely(() => {
      this.#isShown = isShown;
      const isVisible = isShown && document.visibilityState !== "hidden";
      const stretch = isVisible ? (this.#stretch ?? this.#begin()) : this.#stretch;
      if (stretch === undefined) return;
      if (isVisible) {
        if (this.#leaving !== undefined) {
          this.#leaving = undefined;
          this.#wait(IDLE_MS);
        }
        if (stretch.shownAt === undefined) this.#present(false);
        stretch.shownAt ??= now();
      } else this.#rest(stretch);
    });
  }

  /** How they work in the editor now. Whoever reports later what was asked for takes this at once. */
  get via(): OfficeVia {
    return this.#via;
  }

  /** They did something, and it was done. */
  did(action: OfficeAction, via: OfficeVia = this.#via) {
    safely(() => {
      const stretch = this.#stretch ?? this.#begin();
      if (stretch === undefined) return;
      const at = now();
      // In a sheet each cell is a step of its own.
      if (action === "type" && this.#app !== "excel") {
        const goesOn = at - stretch.typedAt < TYPING_RUN_MS;
        stretch.typedAt = at;
        // What was put right is, also in the middle of a run.
        if (goesOn) return this.#recovered(stretch, "edit", action);
      } else stretch.typedAt = -Infinity;
      const key = `${action} ${via}`;
      const known = stretch.actions.get(key);
      if (known) known.count += 1;
      else if (stretch.actions.size < MOST_ACTIONS)
        stretch.actions.set(key, { action, via, count: 1 });
      else stretch.otherActions += 1;
      if (isOfficeEdit(action, this.#app)) this.#worked(stretch, "edit", action);
    });
  }

  /** A step worked: the file was saved, a draft came back, a slide was drawn. */
  worked(step: Exclude<OfficeSessionStep, "edit">, ms?: number) {
    safely(() => {
      // It can come of itself, behind a session that is over. Nobody went on with it for that.
      const stretch = this.#stretch;
      if (stretch === undefined) {
        if (isEarly(step) && this.#isUnseen) this.#keep((session) => session.worked(step, ms));
        return;
      }
      this.#worked(stretch, step);
      if (step === "save" && ms !== undefined && stretch.saves.length < 500)
        stretch.saves.push(whole(ms));
    });
  }

  problem(problem: OfficeProblem) {
    safely(() => {
      const { step, result, action, shown } = problem;
      const reason = knownReason(problem.reason);
      const isTried = result !== "withheld";
      // Only an edit is something they do. The rest can come of itself, after the summary.
      const stretch = this.#stretch ?? (step === "edit" && isTried ? this.#begin() : this.#ended);
      if (stretch === undefined) {
        if (isEarly(step) && this.#isUnseen) this.#keep((session) => session.problem(problem));
        return;
      }
      // Nobody tried what was never offered, so it is no part of a rate and no reason to leave.
      if (isTried) {
        this.#tally(stretch, step).problems += 1;
        const key = `${step} ${action ?? ""}`;
        stretch.open.set(key, (stretch.open.get(key) ?? 0) + 1);
        const { send, ref: sessionRef } = stretch;
        remember(lastProblems, this.#file, {
          ...problem,
          reason,
          app: this.#app,
          send,
          sessionRef,
          at: now(),
        });
      }
      const key = `${step} ${action} ${reason} ${result}`;
      const count = (stretch.sent.get(key) ?? 0) + 1;
      stretch.sent.set(key, count);
      if (count > SAME_PROBLEM_EVENTS) return;
      stretch.send("office.problem", {
        app: this.#app,
        surface: "editor",
        sessionRef: stretch.ref,
        step,
        result,
        reason,
        action,
        shown,
        ...(this.#facts && factsOf(this.#facts)),
      });
    });
  }

  /** They turned to something else, and the editor stays in memory behind it. */
  leave(by: OfficeEnding) {
    if (this.#stretch === undefined) return;
    this.#leaving = by;
    this.#wait(LAST_SAVE_MS);
  }

  /** Ends this stretch. What they do next begins another. */
  pause(by: OfficeEnding) {
    safely(() => this.#end(by));
  }

  /** The editor is gone. */
  close(by: OfficeEnding = "closed") {
    this.pause(by);
    this.#isClosed = true;
    for (const stop of this.#stop) stop();
    live.delete(this);
    if (live.size > 0) return;
    window.removeEventListener("pagehide", quit);
    window.removeEventListener("scient:quit", quit);
  }

  get #isUnseen() {
    return !this.#isClosed && this.#ended === undefined;
  }
  #keep(tell: Early["tell"]) {
    keepEarly(this.#early, this.#consent, tell);
  }
  #begin(): Stretch | undefined {
    const send = this.#isClosed ? undefined : this.#consent();
    if (send === undefined) return undefined;
    const at = now();
    const isVisible = this.#isShown && document.visibilityState !== "hidden";
    const stretch: Stretch = {
      send,
      ref: Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
      shownAt: isVisible ? at : undefined,
      visibleMs: 0,
      activeMs: 0,
      activeAt: -Infinity,
      presentAt: at,
      typedAt: -Infinity,
      actions: new Map(),
      otherActions: 0,
      steps: new Map(),
      open: new Map(),
      sent: new Map(),
      saves: [],
    };
    this.#stretch = stretch;
    send("office.session.started", {
      app: this.#app,
      sessionRef: stretch.ref,
      continued: this.#ended !== undefined,
    });
    this.#wait(IDLE_MS);
    for (const early of this.#early.splice(0)) if (early.send === send) early.tell(this);
    return stretch;
  }
  /** One timer, set again only when it runs out: a key costs none. */
  #wait(ms: number) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      () =>
        safely(() => {
          const stretch = this.#stretch;
          if (stretch === undefined) return;
          if (this.#leaving !== undefined) return this.#end(this.#leaving);
          const left = stretch.presentAt + IDLE_MS - now();
          if (left > 0) this.#wait(left);
          else this.#end(stretch.shownAt === undefined ? "hidden" : "idle");
        }),
      ms,
    );
  }
  #present(isActive: boolean) {
    const stretch = this.#stretch ?? (this.#isShown ? this.#begin() : undefined);
    if (stretch === undefined) return;
    const at = now();
    stretch.presentAt = at;
    if (!isActive) return;
    const gap = at - stretch.activeAt;
    if (gap < ACTIVE_GAP_MS) stretch.activeMs += gap;
    stretch.activeAt = at;
  }
  #rest(stretch: Stretch) {
    if (stretch.shownAt !== undefined) stretch.visibleMs += now() - stretch.shownAt;
    stretch.shownAt = undefined;
  }
  #tally(stretch: Stretch, step: OfficeSessionStep): Tally {
    const tally = stretch.steps.get(step) ?? { ok: 0, problems: 0, recovered: 0 };
    stretch.steps.set(step, tally);
    return tally;
  }
  #worked(stretch: Stretch, step: OfficeSessionStep, action?: OfficeAction) {
    const tally = this.#tally(stretch, step);
    tally.ok += 1;
    this.#recovered(stretch, step, action);
  }
  #recovered(stretch: Stretch, step: OfficeSessionStep, action?: OfficeAction) {
    const key = `${step} ${action ?? ""}`;
    const before = stretch.open.get(key);
    if (before !== undefined) {
      stretch.open.delete(key);
      this.#tally(stretch, step).recovered += before;
      const last = lastProblems.get(this.#file);
      if (last?.step === step && last.action === action) lastProblems.delete(this.#file);
    }
  }
  #end(by: OfficeEnding) {
    const stretch = this.#stretch;
    if (stretch === undefined) return;
    this.#stretch = undefined;
    this.#leaving = undefined;
    this.#ended = stretch;
    clearTimeout(this.#timer);
    this.#rest(stretch);
    const actions = [...stretch.actions.values()];
    const steps = OFFICE_SESSION_STEPS.flatMap((step) => {
      const tally = stretch.steps.get(step);
      // These two are the rates everything is measured by, so nothing done is said as well.
      if (tally === undefined && step !== "edit" && step !== "save") return [];
      const { ok, problems, recovered } = tally ?? { ok: 0, problems: 0, recovered: 0 };
      return [
        [`${step}Ok`, ok],
        [`${step}Problems`, problems],
        [`${step}Recovered`, recovered],
      ] as const;
    });
    const saves = stretch.saves.toSorted((a, b) => a - b);
    stretch.send("office.session.ended", {
      app: this.#app,
      sessionRef: stretch.ref,
      endedBy: by,
      visibleMs: whole(stretch.visibleMs),
      activeMs: whole(stretch.activeMs),
      ...(actions.length > 0 && {
        actions: actions.map(({ action }) => action),
        actionVia: actions.map(({ via }) => via),
        actionCounts: actions.map(({ count }) => count),
      }),
      ...(stretch.otherActions > 0 && { otherActions: stretch.otherActions }),
      ...Object.fromEntries(steps),
      ...(saves.length > 0 && {
        saveP50Ms: saves[Math.ceil(saves.length / 2) - 1],
        saveMaxMs: saves.at(-1),
      }),
      ...this.#typing.take(),
      ...(this.#facts && factsOf(this.#facts)),
    });
  }
}

/** One file open in an editor: the opening, and then the session in it. */
export class OfficeEditing {
  readonly #app: OfficeApp;
  readonly #consent: OfficeConsent;
  readonly #file: string;
  #hasFailed = false;
  #opening: OfficeOpening | undefined;
  #session: OfficeSession | undefined;
  /** The one that was closed, for a save that fails after it. */
  #closed: OfficeSession | undefined;
  #early: Early[] = [];
  #isShown = true;
  #ending: OfficeEnding = "closed";

  constructor(
    app: OfficeApp,
    environmentId: EnvironmentId,
    cwd: string,
    path: string,
    consent: OfficeConsent = officeConsent(environmentId),
  ) {
    this.#app = app;
    this.#consent = consent;
    this.#file = officeFileKey(environmentId, cwd, path);
  }

  /** The file was asked for. */
  open() {
    this.#ending = "closed";
    this.#hasFailed = false;
    this.#closed = undefined;
    safely(() => {
      this.#opening = officeOpening({
        consent: this.#consent,
        app: this.#app,
        surface: "editor",
        file: this.#file,
        editing: "on",
      });
    });
  }
  /** After a failure what comes next is of another try, which nobody saw begin. */
  #again() {
    if (!this.#hasFailed) return;
    this.open();
    this.#opening?.waits();
  }
  /** It waits for a password. */
  waits() {
    this.#opening?.waits();
  }
  get isReady() {
    return this.#session !== undefined;
  }
  /** The document is there and takes edits. */
  ready(bytes: ArrayBuffer | Uint8Array) {
    if (this.#session) return;
    safely(() => {
      this.#again();
      this.#opening?.ready({ bytes });
      this.#session = new OfficeSession({
        consent: this.#consent,
        app: this.#app,
        file: this.#file,
        bytes,
        early: this.#early,
      });
      this.#session.show(this.#isShown);
    });
  }
  /** It did not open. Once it is open this says nothing. */
  failed(reason: OfficeReason) {
    if (this.#session) return;
    this.#again();
    this.#opening?.failed(reason);
    this.#hasFailed = true;
  }
  show(isShown: boolean) {
    this.#isShown = isShown;
    if (isShown) this.#ending = "closed";
    this.#session?.show(isShown);
  }
  /** Once `ready`: listens to where in the editor the person works. */
  watch(root: Element): () => void {
    return this.#session?.watch(root) ?? nothing;
  }
  get via(): OfficeVia | undefined {
    return this.#session?.via;
  }
  did(action: OfficeAction, via?: OfficeVia) {
    this.#session?.did(action, via);
  }
  worked(step: Exclude<OfficeSessionStep, "edit">, ms?: number) {
    const session = this.#session ?? this.#closed;
    if (session) session.worked(step, ms);
    else if (isEarly(step)) keepEarly(this.#early, this.#consent, (one) => one.worked(step, ms));
  }
  problem(problem: OfficeProblem) {
    const session = this.#session ?? this.#closed;
    if (session) session.problem(problem);
    else if (isEarly(problem.step))
      keepEarly(this.#early, this.#consent, (one) => one.problem(problem));
  }
  gaveUp(how: OfficeGiveUp) {
    officeGaveUp(this.#file, how);
  }
  /** They decided about it, which puts nothing right, but it is no reason to leave any more. */
  settled(step: OfficeSessionStep) {
    if (lastProblems.get(this.#file)?.step === step) lastProblems.delete(this.#file);
  }
  /** They chose the reader. The editor closes for that, or stays hidden for when they return. */
  toReader() {
    this.#ending = "reader";
    this.gaveUp("reader");
    this.#session?.leave("reader");
  }
  close() {
    this.#opening?.left();
    this.#session?.close(this.#ending);
    this.#opening = undefined;
    this.#closed = this.#session ?? this.#closed;
    this.#session = undefined;
    this.#early = [];
  }
}

/** Another way out of a file in the file panel, for the reader and the editor alike. */
export function officeLeftFor(
  environmentId: EnvironmentId,
  cwd: string,
  path: string,
  how: OfficeGiveUp,
) {
  officeGaveUp(officeFileKey(environmentId, cwd, path), how);
}
