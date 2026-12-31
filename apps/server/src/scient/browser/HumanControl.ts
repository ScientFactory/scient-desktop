// oxlint-disable effecttsgo/global-timers -- A bounded wait for input on one browser tab, outside its action queue.
import { BrowserControlInterrupted, type SessionControl } from "../../preview/SessionControl.ts";

// A person pauses between words longer than between clicks.
const IDLE_MS = 1_000;
const EDITOR_IDLE_MS = 3_000;
/** Past this the person has likely changed what an agent was working on, so it looks first. */
const LONG_USE_MS = 10_000;
export const QUIET_WAIT_MS = 25_000;
export const RESUME_GUIDANCE =
  "The person used this tab while you worked. Continue from this fresh snapshot without waiting for a message. Preserve the person's edits. Check what already happened and do not replay interrupted actions.";

type Focus = {
  readonly editable?: boolean;
  readonly composing?: boolean;
  readonly pressed?: boolean;
};

/**
 * A relay answers a refused press with its message alone, so Playwright fails the action with an
 * error of its own. `run` fails with what `check` threw instead.
 */
export function keepInterruption(check: () => void) {
  let stopped: unknown;
  return {
    check: () => {
      try {
        check();
      } catch (error) {
        stopped = error;
        throw error;
      }
    },
    run: async <A>(work: () => Promise<A>) => {
      try {
        return await work();
      } catch (error) {
        throw stopped ?? error;
      }
    },
  };
}

/**
 * An agent waits while the person uses its tab and goes on once they pause. A long use, or one
 * that changed the page, stops its next step until a look begun after the pause succeeds. A
 * gesture never grants control to another agent; nothing deferred runs after a Stop.
 */
export class HumanControl {
  private readonly control: SessionControl;
  private readonly now: () => number;
  private revision = 0;
  private active = false;
  private left = false;
  private changingDocument = false;
  private needsSnapshot = false;
  private editable = false;
  private composing = false;
  private streamedComposition = false;
  private pressed = false;
  private idleAt = 0;
  /** When the current use began, and how long it has lasted to the person's last input. */
  private since = 0;
  private usedFor = 0;
  /** The page changed while the person used it. */
  private moved = false;
  /** When the person last pressed, typed or composed in the tab. */
  private inputAt = Number.NEGATIVE_INFINITY;

  constructor(control: SessionControl, now: () => number = () => performance.now()) {
    this.control = control;
    this.now = now;
  }

  get usedByPerson() {
    return this.revision !== 0;
  }

  get lastInputAt() {
    return this.inputAt;
  }

  get paused() {
    this.endShortUse();
    return this.active || this.needsSnapshot;
  }

  /** The person is in the middle of using the tab: an agent's next step waits for their pause. */
  get busy() {
    this.endShortUse();
    return this.active && !this.quiet;
  }

  private get quiet() {
    return (
      !this.control.isClosed &&
      !this.changingDocument &&
      !this.streamedComposition &&
      !this.composing &&
      !this.pressed &&
      this.now() >= this.idleAt
    );
  }

  get ready() {
    return this.paused && this.quiet;
  }

  /** How long ago the person's last use stopped holding the tab. */
  get quietFor() {
    return this.now() - this.idleAt;
  }

  get guidance() {
    return this.needsSnapshot
      ? `The person used this tab for ${Math.max(1, Math.round(this.usedFor / 1000))} seconds. Call preview_snapshot now. ` +
          RESUME_GUIDANCE
      : "A person is using this tab. Call preview_snapshot to wait until they pause. Keep their edits and do not replay actions.";
  }

  // A temporary streamed viewer holds control until the agent's look hands it back, so its use
  // ends only that way.
  private endShortUse() {
    if (!this.active || !this.quiet || this.control.controller !== null) return;
    this.active = false;
    if (this.moved || this.usedFor >= LONG_USE_MS) this.needsSnapshot = true;
  }

  // The status read waits outside the input queue. Check the lease in memory so a
  // change of owner, leaving the tab or disconnecting ends the wait promptly.
  async waitForQuiet(canWait: () => boolean, deadline: number) {
    const end = Math.min(deadline, this.now() + QUIET_WAIT_MS);
    while (this.paused && !this.control.isClosed && canWait()) {
      const left = end - this.now();
      if (left <= 0) break;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, left)));
    }
  }

  /**
   * Holds the agent's next step while the person uses the tab. Returns once they pause, at the
   * deadline, or once the use has gone on so long that the agent must look first.
   */
  async waitForPerson(deadline = Number.POSITIVE_INFINITY) {
    for (;;) {
      if (!this.busy) return;
      const now = this.now();
      if (now - this.since >= LONG_USE_MS) {
        this.usedFor = Math.max(this.usedFor, now - this.since);
        this.needsSnapshot = true;
        return;
      }
      const left = Math.min(deadline, this.since + LONG_USE_MS) - now;
      if (left <= 0) return;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, left)));
    }
  }

  // The IME is in the viewer's textarea. Focus reports from the remote page
  // cannot tell us when that composition ends.
  composition(active: boolean) {
    this.streamedComposition = active;
    this.input();
  }

  holdForReview() {
    this.input();
    this.needsSnapshot = true;
  }

  /** Returns whether this input began a use, which viewers are told about. */
  input(state: Focus = {}) {
    if (this.control.isClosed) return false;
    this.endShortUse();
    const began = !this.active;
    if (began) {
      this.since = this.now();
      this.usedFor = 0;
      this.moved = false;
    }
    this.left = false;
    this.changingDocument = false;
    this.active = true;
    this.inputAt = this.now();
    this.changed(state);
    return began;
  }

  typing(state: Focus) {
    if (this.active && !this.left && !this.control.isClosed) this.changed(state);
  }

  focus(state: Focus) {
    if (!this.active || this.left || this.control.isClosed) return;
    if (
      (state.editable ?? this.editable) !== this.editable ||
      (state.composing ?? this.composing) !== this.composing ||
      (state.pressed ?? this.pressed) !== this.pressed
    )
      this.changed(state);
  }

  private changed(state: Focus, used = true) {
    this.editable = state.editable ?? this.editable;
    this.composing = state.composing ?? this.composing;
    this.pressed = state.pressed ?? this.pressed;
    this.idleAt = this.now() + (this.editable ? EDITOR_IDLE_MS : IDLE_MS);
    if (used) this.usedFor = Math.max(this.usedFor, this.now() - this.since);
    this.revision++;
  }

  /** Submitting a form leaves its document while the person is still using the tab. */
  documentChanging() {
    if (!this.active || this.left || this.control.isClosed) return;
    this.changingDocument = true;
    this.moved = true;
    this.revision++;
  }

  documentChanged(state: Focus = {}) {
    if (!this.active || this.left || this.control.isClosed) return;
    this.changingDocument = false;
    this.moved = true;
    this.changed({ editable: false, composing: false, pressed: false, ...state });
  }

  leave() {
    if (!this.active || this.left) return;
    this.left = true;
    this.streamedComposition = false;
    this.changingDocument = false;
    this.changed({ editable: false, composing: false, pressed: false }, false);
    this.idleAt = this.now();
  }

  /** The person is done with the tab. Scient's own work goes on; an agent looks at it first. */
  settle() {
    if (!this.ready || this.control.controller !== null) return;
    this.active = false;
    this.needsSnapshot = true;
  }

  /**
   * Capture this before an await and use it again just before dispatching subsequent input.
   * The person's use in progress is waited out where input is sent, not refused here.
   */
  assertWritable(forSignIn = false, input?: unknown) {
    // An editor selection is valid only until the person next uses this tab.
    // The same check runs when input is admitted after a short pause.
    const selectedAt = (input as { scientSelectionSince?: unknown } | undefined)
      ?.scientSelectionSince;
    const generation = this.control.generation;
    const check = () => {
      if (this.control.isClosed)
        throw new BrowserControlInterrupted({ reason: "closed", message: "This tab is closed." });
      if (typeof selectedAt === "number" && this.lastInputAt >= selectedAt)
        throw new BrowserControlInterrupted({
          reason: "humanControl",
          message:
            "The person used the tab after Find began. Check the selection and document before continuing.",
        });
      if (this.paused && this.needsSnapshot && !forSignIn)
        throw new BrowserControlInterrupted({
          reason: "humanControl",
          message: this.guidance,
        });
      if (this.control.controller !== null)
        throw new BrowserControlInterrupted({
          reason: "humanControl",
          message: "A human controls this tab.",
        });
      if (generation !== this.control.generation) throw new BrowserControlInterrupted();
    };
    check();
    return check;
  }

  async resume<A>(read: () => Promise<A>) {
    if (!this.ready || this.control.controller !== null) throw new BrowserControlInterrupted();
    const result = await this.observe(read);
    // A second gesture or takeover during the read invalidates its refs.
    this.assertWritable();
    return result;
  }

  async observe<A>(read: () => Promise<A>, forSignIn = false) {
    const eligible = this.ready && this.control.controller === null;
    const revision = this.revision;
    const generation = this.control.generation;
    const result = await read();
    if (
      eligible &&
      revision === this.revision &&
      generation === this.control.generation &&
      !this.control.isClosed
    ) {
      this.active = false;
      // The sign-in engine inspected only its own fields. The agent still needs
      // to see what the person completed before acting on the rest of the page.
      this.needsSnapshot = forSignIn;
    }
    return result;
  }
}
