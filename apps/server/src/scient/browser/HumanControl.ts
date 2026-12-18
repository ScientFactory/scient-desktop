// oxlint-disable effecttsgo/global-timers -- A bounded wait for input on one browser tab, outside its action queue.
import { BrowserControlInterrupted, type SessionControl } from "../../preview/SessionControl.ts";

const IDLE_MS = 5_000;
const EDITOR_IDLE_MS = 15_000;
export const QUIET_WAIT_MS = 25_000;
export const RESUME_GUIDANCE =
  "Continue from this fresh snapshot without waiting for a message. Preserve the person's edits. Check what already happened and do not replay interrupted actions.";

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
 * A gesture interrupts agent work, but does not grant control to a different agent.
 * Only a successful observation begun after the person stopped editing can clear it.
 * There is no deferred action to run after a Stop, a new gesture or a lost connection.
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

  constructor(control: SessionControl, now: () => number = () => performance.now()) {
    this.control = control;
    this.now = now;
  }

  get usedByPerson() {
    return this.revision !== 0;
  }

  get paused() {
    return this.active || this.needsSnapshot;
  }

  get ready() {
    return (
      this.paused &&
      !this.control.isClosed &&
      !this.changingDocument &&
      !this.streamedComposition &&
      !this.composing &&
      !this.pressed &&
      this.now() >= this.idleAt
    );
  }

  /** How long ago the person's last use stopped holding the tab. */
  get quietFor() {
    return this.now() - this.idleAt;
  }

  get guidance() {
    return this.ready
      ? "Call preview_snapshot now. " + RESUME_GUIDANCE
      : "A person is using this tab. Call preview_snapshot to wait for them to leave or pause for 5 seconds (15 in a text field). Keep their edits and do not replay actions.";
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

  // The IME is in the viewer's textarea. Focus reports from the remote page
  // cannot tell us when that composition ends.
  composition(active: boolean) {
    this.streamedComposition = active;
    this.input();
  }

  input(state: Focus = {}) {
    if (this.control.isClosed) return false;
    const interrupted = !this.active;
    if (interrupted) this.control.interruptAgent();
    this.left = false;
    this.changingDocument = false;
    this.active = true;
    this.changed(state);
    return interrupted;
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

  private changed(state: Focus) {
    this.editable = state.editable ?? this.editable;
    this.composing = state.composing ?? this.composing;
    this.pressed = state.pressed ?? this.pressed;
    this.idleAt = this.now() + (this.editable ? EDITOR_IDLE_MS : IDLE_MS);
    this.revision++;
  }

  /** Submitting a form leaves its document while the person is still using the tab. */
  documentChanging() {
    if (!this.active || this.left || this.control.isClosed) return;
    this.changingDocument = true;
    this.revision++;
  }

  documentChanged(state: Focus = {}) {
    if (!this.active || this.left || this.control.isClosed) return;
    this.changingDocument = false;
    this.changed({ editable: false, composing: false, pressed: false, ...state });
  }

  leave() {
    if (!this.active || this.left) return;
    this.left = true;
    this.streamedComposition = false;
    this.changingDocument = false;
    this.changed({ editable: false, composing: false, pressed: false });
    this.idleAt = this.now();
  }

  /** The person is done with the tab. Scient's own work goes on; an agent looks at it first. */
  settle() {
    if (!this.ready || this.control.controller !== null) return;
    this.active = false;
    this.needsSnapshot = true;
  }

  /** Capture this before an await and use it again just before dispatching subsequent input. */
  assertWritable(forSignIn = false) {
    const generation = this.control.generation;
    const check = () => {
      if (this.control.isClosed)
        throw new BrowserControlInterrupted({ reason: "closed", message: "This tab is closed." });
      if (this.active || (this.needsSnapshot && !forSignIn))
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
