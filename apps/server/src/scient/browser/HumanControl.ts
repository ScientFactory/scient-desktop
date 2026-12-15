import { BrowserControlInterrupted, type SessionControl } from "../../preview/SessionControl.ts";

const IDLE_MS = 5_000;

type Focus = {
  readonly editable?: boolean;
  readonly composing?: boolean;
  readonly pressed?: boolean;
};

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
  private pressed = false;
  private idleAt = 0;

  constructor(control: SessionControl, now: () => number = () => performance.now()) {
    this.control = control;
    this.now = now;
  }

  get paused() {
    return this.active || this.needsSnapshot;
  }

  get ready() {
    return (
      this.paused &&
      !this.control.isClosed &&
      !this.changingDocument &&
      !this.editable &&
      !this.composing &&
      !this.pressed &&
      this.now() >= this.idleAt
    );
  }

  get guidance() {
    return this.ready
      ? "Take a fresh snapshot and check what the person completed before acting."
      : "A person is using this tab. After they leave or spend five idle seconds outside an editable field, take a fresh snapshot and check what they completed.";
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
    this.idleAt = this.now() + IDLE_MS;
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
    this.changingDocument = false;
    this.changed({ editable: false, composing: false, pressed: false });
    this.idleAt = this.now();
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
