// oxlint-disable effecttsgo/global-date -- CDP input uses Unix seconds. DOM events use the document's monotonic time origin.
import {
  DESKTOP_AGENT_ACTS_PARAM,
  DESKTOP_INPUT_DEADLINE_PARAM,
} from "@t3tools/contracts/desktopBrowser";
import type { CDPSession, Frame, Page } from "playwright-core";
import type { HumanControl } from "./HumanControl.ts";

/**
 * Sent on a person's streamed view's own CDP session through the desktop relay, which answers it
 * itself: that session's input is the person's and never waits for them.
 */
export const PERSON_SESSION_METHOD = "Scient.personSession";

const WORLD = "scient-browser-activity";
const BINDING = "__scientBrowserActivity";

// Runs before page scripts in an isolated world, including in child frames. Report only
// gesture timing and focus state. A key, field value or clipboard content never crosses here.
const PRELOAD = `(() => {
  const report = globalThis.${BINDING};
  if (!report) return;
  globalThis.__scientActivityStop?.();
  const controller = new AbortController();
  globalThis.__scientActivityStop = () => controller.abort();
  const listen = (type, run) => window.addEventListener(type, run,
    {capture:true, passive:true, signal:controller.signal});
  let composing = false;
  const editable = () => {
    let field = document.activeElement;
    while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
    if (!field || field.disabled || field.readOnly) return false;
    if (field.isContentEditable || field.matches("textarea,[role=textbox],[role=searchbox]")) return true;
    if (field.matches("input")) return !["button","checkbox","color","file","hidden","image","radio","range","reset","submit"].includes(field.type);
    // A focused frame or opaque custom element can hold an editor we cannot inspect.
    return field.matches("iframe,frame,fencedframe,object,embed") ||
      (field.localName.includes("-") && !field.shadowRoot);
  };
  const send = (kind, event) => {
    if (!event.isTrusted) return;
    report(JSON.stringify([kind, performance.timeOrigin + event.timeStamp, editable(), composing]));
  };
  // A keyboard edit and a local drag each produce a second trusted event.
  // Their initial press was already attributed. Menu edits and external drops
  // have no such press inside the page.
  let shortcut = false;
  let dragging = false;
  listen("keydown", event => {
    if (!event.isTrusted) return;
    shortcut = event.ctrlKey || event.metaKey || event.shiftKey;
    send("keydown", event);
  });
  listen("keyup", event => { if (event.isTrusted) shortcut = false; });
  listen("pointerdown", event => {
    if (!event.isTrusted) return;
    shortcut = false;
    send("pointerdown", event);
  });
  for (const name of ["paste", "cut"]) {
    listen(name, event => { if (!shortcut) send(name, event); });
  }
  listen("dragstart", event => { if (event.isTrusted) dragging = true; });
  listen("dragend", event => { if (event.isTrusted) dragging = false; });
  listen("drop", event => { if (!dragging) send("drop", event); });
  listen("beforeinput", event => {
    // A paste sent through Input.insertText into an already focused editor
    // produces neither a keydown nor a focus transition.
    send(event.inputType === "insertReplacementText" ? "edit" : "typing", event);
  });
  listen("compositionstart", event => {
    if (event.isTrusted) { composing = true; send("edit", event); }
  });
  listen("compositionend", event => {
    if (event.isTrusted) { composing = false; send("focus", event); }
  });
  for (const name of ["pointerup", "pointercancel"]) {
    listen(name, event => { if (!event.buttons) send("released", event); });
  }
  listen("focusin", event => send("focus", event));
  listen("focusout", event => {
    composing = false;
    queueMicrotask(() => { if (document.hasFocus()) send("focus", event); });
  });
  if (window === window.top) {
    // Chrome can hide the old document during a form submission. Only losing
    // the actual tab or window lets automation resume without the quiet period.
    let departing = false;
    listen("pagehide", event => {
      if (!event.isTrusted) return;
      departing = true;
      send("pagehide", event);
    });
    listen("pageshow", event => {
      if (!event.isTrusted) return;
      departing = false;
      send(event.persisted ? "restored" : "focus", event);
    });
    listen("visibilitychange", event => {
      if (!departing) send(document.hidden ? "leave" : "focus", event);
    });
    listen("blur", event => {
      if (!departing && event.target === window && !document.hasFocus()) {
        shortcut = false;
        send("leave", event);
      }
    });
  } else {
    // A focused iframe removed from the page gets no focusout.
    listen("pagehide", event => { if (document.hasFocus()) send("frameGone", event); });
  }
})()`;

type Dispatch = { kind: "keydown" | "pointerdown"; stamp: number; id?: number };

/** Key/button releases finish an already dispatched press. Never strand the modifiers. */
const writes = (method: string, type: unknown) =>
  (method.startsWith("Input.") && type !== "keyUp" && type !== "mouseReleased") ||
  method === "DOM.setFileInputFiles" ||
  method === "Page.navigate";

/** How long a dispatched press can wait for its event, so a busy computer isn't a person. */
const ECHO_MS = 3_000;

/** One instance per debugger connection. Both the installed Chrome relay and the
 * desktop WebSocket see the actual Playwright dispatches, including individual keys.
 */
export class BrowserActivity {
  private human?: HumanControl;
  private readonly sent: Dispatch[] = [];
  private assertWritable: () => void = () => this.human?.assertWritable();
  private acceptsInput: () => boolean = () => true;
  private action: () => unknown = () => undefined;
  /** When, in epoch milliseconds, the running agent action gives up. */
  private deadline: () => number | undefined = () => undefined;
  /** Whether an agent action that can change the page runs now, rather than a read. */
  private acts: () => boolean = () => false;
  /** CDP sessions of a person's streamed views. */
  private readonly personSessions = new Set<string>();

  get paused() {
    return this.human?.paused === true;
  }

  leave() {
    if (this.acceptsInput()) this.human?.leave();
  }

  /**
   * Holds the agent's input while the person uses the tab; it goes on once they pause. Input
   * from an action that ended meanwhile is never sent late.
   */
  async hold(method: string, params: Record<string, unknown>) {
    const human = this.human;
    if (!human?.busy || !writes(method, params.type)) return;
    const action = this.action();
    await human.waitForPerson();
    if (this.action() !== action)
      throw new Error(
        "The action ended while the person used the tab, so this input was not sent.",
      );
  }

  /** Electron's Playwright transport forwards raw CDP. A rejected dispatch gets its own
   * protocol reply so the viewer can keep using this connection. Frames go in order, so one
   * held for the person holds those after it. The agent's input carries its action's
   * deadline, so the desktop never sends what it held for the person after that. */
  async forward(
    raw: string,
  ): Promise<{ message: string } | { rejected: string } | { reply: string }> {
    // A script an acting agent action runs can start a download the agent owns; Playwright's
    // reads never carry the mark, so they never claim the person's download.
    if (this.acts() && /"method"\s*:\s*"Runtime\.(?:evaluate|callFunctionOn)"/.test(raw)) {
      const command = JSON.parse(raw) as {
        sessionId?: string;
        params?: Record<string, unknown>;
      };
      if (command.sessionId !== undefined && this.personSessions.has(command.sessionId))
        return { message: raw };
      return {
        message: JSON.stringify({
          ...command,
          params: { ...command.params, [DESKTOP_AGENT_ACTS_PARAM]: true },
        }),
      };
    }
    if (
      !/"method"\s*:\s*"(?:Input\.|Page\.navigate"|DOM\.setFileInputFiles"|Scient\.personSession")/.test(
        raw,
      )
    )
      return { message: raw };
    const command = JSON.parse(raw) as {
      id: number;
      sessionId?: string;
      method: string;
      params?: Record<string, unknown>;
    };
    if (command.method === PERSON_SESSION_METHOD) {
      if (command.sessionId !== undefined) this.personSessions.add(command.sessionId);
      return {
        reply: JSON.stringify({ id: command.id, sessionId: command.sessionId, result: {} }),
      };
    }
    if (
      !this.human ||
      (command.sessionId !== undefined && this.personSessions.has(command.sessionId))
    )
      return { message: raw };
    try {
      await this.hold(command.method, command.params ?? {});
      const stamped = this.command(command.method, command.params ?? {}, command.id);
      const deadline = command.method.startsWith("Input.") ? this.deadline() : undefined;
      const params =
        deadline === undefined ? stamped : { ...stamped, [DESKTOP_INPUT_DEADLINE_PARAM]: deadline };
      return { message: params === command.params ? raw : JSON.stringify({ ...command, params }) };
    } catch (error) {
      return {
        rejected: JSON.stringify({
          id: command.id,
          sessionId: command.sessionId,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : "Input interrupted.",
          },
        }),
      };
    }
  }

  /** A press the page refused leaves no event behind, so the next one is the person's. */
  answered(raw: string) {
    if (!this.sent.length || !raw.includes('"error"')) return;
    const answer = JSON.parse(raw) as { id?: number; error?: unknown };
    if (answer.id === undefined || !answer.error) return;
    const index = this.sent.findIndex((item) => item.id === answer.id);
    if (index >= 0) this.sent.splice(index, 1);
  }

  command(method: string, params: Record<string, unknown>, id?: number) {
    if (!this.human) return params;
    const type = params.type;
    if (writes(method, type)) this.assertWritable();
    const kind =
      method === "Input.dispatchKeyEvent" && (type === "rawKeyDown" || type === "keyDown")
        ? "keydown"
        : method === "Input.dispatchMouseEvent" && type === "mousePressed"
          ? "pointerdown"
          : undefined;
    if (!kind) return params;
    const stamp = Date.now();
    this.sent.push({ kind, stamp, ...(id === undefined ? {} : { id }) });
    if (this.sent.length > 16) this.sent.shift();
    return { ...params, timestamp: stamp / 1_000 };
  }

  // Each press accounts for one event. The clocks can disagree (sendInputEvent carries no time, and
  // sleep drifts them), so the oldest press still waiting takes an undated one. A person's press
  // taken that way leaves the agent's own over, which still pauses the tab.
  private echoed(kind: string, stamp: number) {
    const recent = Date.now() - ECHO_MS;
    while (this.sent[0] && this.sent[0].stamp < recent) this.sent.shift();
    const exact = this.sent.findIndex(
      (item) => item.kind === kind && Math.abs(item.stamp - stamp) < 1,
    );
    const index = exact >= 0 ? exact : this.sent.findIndex((item) => item.kind === kind);
    if (index < 0) return false;
    this.sent.splice(index, 1);
    return true;
  }

  async watch(
    page: Page,
    cdp: CDPSession,
    human: HumanControl,
    signal: AbortSignal,
    options: {
      assertWritable?: () => void;
      acceptsInput?: () => boolean;
      onInterrupt?: () => void;
      /** Changes from one agent action to the next, so held input outliving its action is dropped. */
      action?: () => unknown;
      /** When, in epoch milliseconds, the running agent action gives up. */
      deadline?: () => number | undefined;
      /** Whether an agent action that can change the page runs now. */
      acts?: () => boolean;
    } = {},
  ) {
    signal.throwIfAborted();
    this.human = human;
    if (options.assertWritable) this.assertWritable = options.assertWritable;
    if (options.acceptsInput) this.acceptsInput = options.acceptsInput;
    if (options.action) this.action = options.action;
    if (options.deadline) this.deadline = options.deadline;
    if (options.acts) this.acts = options.acts;
    const received = ({ name, payload }: { name: string; payload: string }) => {
      if (name !== BINDING || signal.aborted) return;
      let detail: unknown;
      try {
        detail = JSON.parse(payload);
      } catch {
        return;
      }
      if (!Array.isArray(detail) || detail.length !== 4) return;
      const [kind, stamp, editable, composing]: unknown[] = detail;
      if (
        typeof kind !== "string" ||
        typeof stamp !== "number" ||
        typeof editable !== "boolean" ||
        typeof composing !== "boolean"
      )
        return;
      if (kind === "leave") this.leave();
      else if (kind === "pagehide") human.documentChanging();
      else if (kind === "restored") human.documentChanged({ editable, composing });
      else if (kind === "frameGone")
        human.focus({ editable: false, composing: false, pressed: false });
      else if (kind === "typing") {
        // insertText is also used by automation. Only extend an existing
        // gesture here, including repeated mobile edits without key presses.
        human.typing({ editable, composing });
      } else if (kind === "focus") human.focus({ editable, composing });
      else if (kind === "released") human.focus({ editable, composing, pressed: false });
      else if (
        ["keydown", "pointerdown", "edit", "paste", "cut", "drop"].includes(kind) &&
        !this.echoed(kind, stamp)
      ) {
        if (!this.acceptsInput()) {
          // A streamed gesture already reserved the tab. Its target may have
          // had focus before the person touched it.
          human.focus({ editable, composing });
          return;
        }
        const began = human.input({
          editable,
          composing,
          ...(kind === "pointerdown" ? { pressed: true } : {}),
        });
        if (began) options.onInterrupt?.();
      }
    };
    const sessions = new Map<CDPSession, () => void>();
    const install = async (session: CDPSession) => {
      if (signal.aborted) return;
      const events = session.on("Runtime.bindingCalled", received);
      let identifier: string | undefined;
      const remove = () => {
        events.off("Runtime.bindingCalled", received);
        if (identifier)
          void session
            .send("Page.removeScriptToEvaluateOnNewDocument", { identifier })
            .catch(() => {});
        void session.send("Runtime.removeBinding", { name: BINDING }).catch(() => {});
      };
      sessions.set(session, remove);
      await session.send("Page.enable");
      await session.send("Runtime.enable");
      signal.throwIfAborted();
      await session.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD });
      const script = await session.send("Page.addScriptToEvaluateOnNewDocument", {
        source: PRELOAD,
        worldName: WORLD,
        runImmediately: true,
      });
      identifier = script?.identifier;
      if (signal.aborted) remove();
      signal.throwIfAborted();
    };
    const children = new Map<Frame, CDPSession>();
    // Renderer swaps can drop pagehide. Restart the quiet period on every top-level
    // commit and let the destination's focus events hold it through further editing.
    const navigated = ({ frame }: { frame: { parentId?: string } }) => {
      if (!frame.parentId) human.documentChanged();
    };
    const child = async (frame: Frame) => {
      if (frame === page.mainFrame() || children.has(frame) || signal.aborted) return;
      // In-process frames already inherit the script from the parent CDP session.
      try {
        const session = await page.context().newCDPSession(frame);
        if (signal.aborted || frame.isDetached() || children.has(frame))
          return void session.detach().catch(() => {});
        children.set(frame, session);
        session.once("close", () => {
          if (children.get(frame) === session) children.delete(frame);
          sessions.delete(session);
        });
        await install(session);
      } catch {
        // Only out-of-process children have an independent session.
      }
    };
    const navigation = cdp.on("Page.frameNavigated", navigated);
    signal.addEventListener(
      "abort",
      () => {
        page.off("framenavigated", child);
        navigation.off("Page.frameNavigated", navigated);
        for (const remove of sessions.values()) remove();
        for (const session of children.values()) void session.detach().catch(() => {});
        sessions.clear();
        children.clear();
        this.sent.length = 0;
      },
      { once: true },
    );
    page.on("framenavigated", child);
    await install(cdp);
    await Promise.all(page.frames().map(child));
  }
}
