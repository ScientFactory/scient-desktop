/**
 * What people do in the Word, PowerPoint and Excel editors: docs/internals/scient-product-analytics.md.
 * Callers pass closed names, counts and times. No parameter takes what a document says or is
 * called, except the key of `lastProblems`, which stays here. No call can throw into an editor.
 */
import {
  isOfficeEdit,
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
import { clientDimensions, type Fields } from "../analytics/experience";
import { type OfficeFacts, readOfficeFacts } from "./officeFacts";
import { typingDelay } from "./typingDelay";

type Properties = Record<string, ScientAnalyticsUiEvent["properties"][string] | undefined>;
/** False while it is not known yet whether anything may be sent. */
export type OfficeSend = (name: string, properties: Properties) => boolean;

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
const MOST_FILES = 32;

const now = () => performance.now();
const whole = (ms: number) => Math.max(0, Math.round(ms));
const safely = (work: () => void) => {
  try {
    work();
  } catch {
    // The editor goes on as if nothing were measured.
  }
};

/** Sends under the consent that held when its work began, as `recordScientAnalyticsInContext` asks. */
export function officeSender(environmentId: EnvironmentId): OfficeSend {
  let context: string | undefined;
  let client: Fields | undefined;
  return (name, properties) => {
    context ??= scientAnalyticsProductContext(environmentId);
    if (context === undefined) return false;
    client ??= clientDimensions(environmentId);
    const known = Object.entries({ ...client, ...properties }).filter(
      (entry): entry is [string, ScientAnalyticsUiEvent["properties"][string]] =>
        entry[1] !== undefined,
    );
    recordScientAnalyticsInContext(environmentId, context, {
      name,
      properties: Object.fromEntries(known),
    });
    return true;
  };
}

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
  readonly sessionRef?: string | undefined;
}

/** By file, only in this window and never sent: the last problem that nothing has put right. */
const lastProblems = new Map<string, LastProblem>();
const failedOpenings = new Set<string>();
const remember = (file: string, problem: LastProblem) => {
  lastProblems.delete(file);
  lastProblems.set(file, problem);
  if (lastProblems.size > MOST_FILES) lastProblems.delete(lastProblems.keys().next().value!);
};

/** Names a file in this window. It is never sent. */
export const officeFileKey = (environmentId: string, cwd: string, path: string) =>
  JSON.stringify([environmentId, cwd, path]);

/** Someone turned to something else for this file. It counts only soon after a problem with it. */
function officeGaveUp(send: OfficeSend, file: string, how: OfficeGiveUp) {
  safely(() => {
    const last = lastProblems.get(file);
    if (last === undefined) return;
    lastProblems.delete(file);
    const afterMs = now() - last.at;
    if (afterMs > GIVE_UP_MS) return;
    const { app, sessionRef, step, result, reason, action } = last;
    send("office.gave_up", {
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
  /** The first content is there, where that comes before `ready`. */
  readonly shown: () => void;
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

/** One opening of a file, from the request until it can be used, fails or is left. */
export function officeOpening(options: {
  readonly send: OfficeSend;
  readonly app: OfficeApp;
  readonly surface: OfficeSurface;
  readonly file: string;
  readonly editing: OfficeSwitch;
}): OfficeOpening {
  const { send, app, surface, file, editing } = options;
  const startedAt = now();
  let shownAt: number | undefined;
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
    const afterFailure = failedOpenings.has(file);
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
    shown: () => {
      shownAt ??= now();
    },
    ready: ({ bytes, fileBytes, kept = false, limited = false } = {}) =>
      safely(() => {
        const at = now();
        finish(
          {
            outcome: "ready",
            kept,
            limited,
            ...(fileBytes !== undefined && { sizeBytes: fileBytes }),
            ...(!isUntimed && {
              readyMs: whole(at - startedAt),
              ...(shownAt !== undefined && { shownMs: whole(shownAt - startedAt) }),
            }),
          },
          bytes && readOfficeFacts(app, bytes),
        );
        failedOpenings.delete(file);
      }),
    failed: (reason: OfficeReason) =>
      safely(() => {
        if (isDone) return;
        finish({ outcome: "failed", reason });
        failedOpenings.add(file);
        remember(file, { app, step: "open", result: "failed", reason, shown: true, at: now() });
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

interface Tally {
  ok: number;
  problems: number;
  recovered: number;
}
/** One stretch of use, from its first moment on screen until its summary. */
interface Stretch {
  readonly ref: string;
  readonly continued: boolean;
  isAnnounced: boolean;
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
  readonly #send: OfficeSend;
  readonly #app: OfficeApp;
  readonly #file: string;
  #facts: OfficeFacts | undefined;
  #stretch: Stretch | undefined;
  #hasEnded = false;
  #isClosed = false;
  #isShown = false;
  #via: OfficeVia = "page";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #leaving: OfficeEnding | undefined;
  readonly #typing = typingDelay();
  readonly #stop: Array<() => void> = [];

  constructor(options: {
    readonly send: OfficeSend;
    readonly app: OfficeApp;
    readonly file: string;
    readonly bytes?: ArrayBuffer | Uint8Array | undefined;
  }) {
    this.#send = options.send;
    this.#app = options.app;
    this.#file = options.file;
    if (options.bytes)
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
    const input = (event: Event) => {
      const { target } = event;
      const element = target instanceof Element ? target : null;
      // A menu opens outside the editor's own element.
      if (element?.closest('[role="menu"], [role="menubar"]')) this.#via = "menu";
      else if (!inside(target)) return;
      else if (event.type === "keydown") {
        this.#via = "keyboard";
        this.#typing.key(event as KeyboardEvent);
      } else
        this.#via = element?.closest('button, select, input, [role="toolbar"], [role="combobox"]')
          ? "toolbar"
          : "page";
      this.#present(true);
    };
    const scroll = (event: Event) => {
      if (inside(event.target)) this.#present(false);
    };
    // Back at the window is not back at work: after a session ended, that takes a key or a click.
    const visibility = () => {
      if (this.#stretch !== undefined || !this.#hasEnded) this.show(this.#isShown);
    };
    const passive = { capture: true, passive: true } as const;
    page.addEventListener("keydown", input, passive);
    page.addEventListener("pointerdown", input, passive);
    page.addEventListener("wheel", scroll, passive);
    page.addEventListener("visibilitychange", visibility);
    const stopTyping = this.#typing.watch();
    const stop = () => {
      page.removeEventListener("keydown", input, passive);
      page.removeEventListener("pointerdown", input, passive);
      page.removeEventListener("wheel", scroll, passive);
      page.removeEventListener("visibilitychange", visibility);
      stopTyping();
    };
    this.#stop.push(stop);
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

  /** They did something, and it was done. */
  did(action: OfficeAction, via: OfficeVia = this.#via) {
    safely(() => {
      const stretch = this.#stretch ?? this.#begin();
      if (stretch === undefined) return;
      const at = now();
      if (action === "type") {
        const goesOn = at - stretch.typedAt < TYPING_RUN_MS;
        stretch.typedAt = at;
        if (goesOn) return;
      } else stretch.typedAt = -Infinity;
      const key = `${action} ${via}`;
      const known = stretch.actions.get(key);
      if (known) known.count += 1;
      else if (stretch.actions.size < MOST_ACTIONS)
        stretch.actions.set(key, { action, via, count: 1 });
      else stretch.otherActions += 1;
      if (isOfficeEdit(action)) this.#worked(stretch, "edit", action);
    });
  }

  /** A step worked: the file was saved, a draft came back, a slide was drawn. */
  worked(step: Exclude<OfficeSessionStep, "edit">, ms?: number) {
    safely(() => {
      const stretch = this.#stretch ?? this.#begin();
      if (stretch === undefined) return;
      this.#worked(stretch, step);
      if (step === "save" && ms !== undefined && stretch.saves.length < 500)
        stretch.saves.push(whole(ms));
    });
  }

  problem(problem: OfficeProblem) {
    safely(() => {
      const stretch = this.#stretch ?? this.#begin();
      if (stretch === undefined) return;
      const { step, result, reason, action, shown } = problem;
      // Nobody tried what was never offered, so it is no part of the rate.
      if (result !== "withheld") {
        this.#tally(stretch, step).problems += 1;
        const key = `${step} ${action ?? ""}`;
        stretch.open.set(key, (stretch.open.get(key) ?? 0) + 1);
      }
      const at = now();
      remember(this.#file, { ...problem, app: this.#app, sessionRef: stretch.ref, at });
      const key = `${step} ${action} ${reason} ${result}`;
      const count = (stretch.sent.get(key) ?? 0) + 1;
      stretch.sent.set(key, count);
      if (count > SAME_PROBLEM_EVENTS) return;
      this.#send("office.problem", {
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
    for (const stop of this.#stop.splice(0)) safely(stop);
    live.delete(this);
    if (live.size > 0) return;
    window.removeEventListener("pagehide", quit);
    window.removeEventListener("scient:quit", quit);
  }

  #begin(): Stretch | undefined {
    if (this.#isClosed) return undefined;
    const at = now();
    const isVisible = this.#isShown && document.visibilityState !== "hidden";
    const stretch: Stretch = {
      ref: Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
      continued: this.#hasEnded,
      isAnnounced: false,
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
    this.#announce(stretch);
    this.#wait(IDLE_MS);
    return stretch;
  }
  #announce(stretch: Stretch) {
    stretch.isAnnounced ||= this.#send("office.session.started", {
      app: this.#app,
      sessionRef: stretch.ref,
      continued: stretch.continued,
    });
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
          this.#announce(stretch);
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
    const key = `${step} ${action ?? ""}`;
    const before = stretch.open.get(key);
    if (before !== undefined) {
      stretch.open.delete(key);
      tally.recovered += before;
      const last = lastProblems.get(this.#file);
      if (last?.step === step && last.action === action) lastProblems.delete(this.#file);
    }
  }
  #end(by: OfficeEnding) {
    const stretch = this.#stretch;
    if (stretch === undefined) return;
    this.#stretch = undefined;
    this.#leaving = undefined;
    this.#hasEnded = true;
    clearTimeout(this.#timer);
    this.#rest(stretch);
    this.#announce(stretch);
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
    this.#send("office.session.ended", {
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
  readonly #send: OfficeSend;
  readonly #file: string;
  #opening: OfficeOpening | undefined;
  #session: OfficeSession | undefined;
  #isShown = true;
  #ending: OfficeEnding = "closed";

  constructor(
    app: OfficeApp,
    environmentId: EnvironmentId,
    cwd: string,
    path: string,
    send: OfficeSend = officeSender(environmentId),
  ) {
    this.#app = app;
    this.#send = send;
    this.#file = officeFileKey(environmentId, cwd, path);
  }

  /** The file was asked for. `isTimed` is false for a try that nobody saw begin. */
  open(isTimed = true) {
    this.#ending = "closed";
    safely(() => {
      this.#opening = officeOpening({
        send: this.#send,
        app: this.#app,
        surface: "editor",
        file: this.#file,
        editing: "on",
      });
      if (!isTimed) this.#opening.waits();
    });
  }
  shown() {
    this.#opening?.shown();
  }
  /** The document is there and takes edits. */
  ready(bytes: ArrayBuffer | Uint8Array) {
    if (this.#session) return;
    safely(() => {
      this.#opening?.ready({ bytes });
      this.#session = new OfficeSession({
        send: this.#send,
        app: this.#app,
        file: this.#file,
        bytes,
      });
      this.#session.show(this.#isShown);
    });
  }
  failed(reason: OfficeReason) {
    this.#opening?.failed(reason);
  }
  show(isShown: boolean) {
    this.#isShown = isShown;
    if (isShown) this.#ending = "closed";
    this.#session?.show(isShown);
  }
  /** Once `ready`: listens to where in the editor the person works. */
  watch(root: Element): () => void {
    return this.#session?.watch(root) ?? (() => {});
  }
  did(action: OfficeAction, via?: OfficeVia) {
    this.#session?.did(action, via);
  }
  worked(step: Exclude<OfficeSessionStep, "edit">, ms?: number) {
    this.#session?.worked(step, ms);
  }
  problem(problem: OfficeProblem) {
    this.#session?.problem(problem);
  }
  gaveUp(how: OfficeGiveUp) {
    officeGaveUp(this.#send, this.#file, how);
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
    this.#session = undefined;
  }
}

/** Another way out of a file in the file panel, for the reader and the editor alike. */
export function officeLeftFor(
  environmentId: EnvironmentId,
  cwd: string,
  path: string,
  how: OfficeGiveUp,
) {
  const file = officeFileKey(environmentId, cwd, path);
  if (lastProblems.has(file)) officeGaveUp(officeSender(environmentId), file, how);
}
