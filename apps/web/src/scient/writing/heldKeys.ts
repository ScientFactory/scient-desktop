/**
 * Keys typed between a command and its field taking focus would replace the
 * object the editor selected. A hold types them where focus lands; Backspace
 * takes back a held character, and other keys are dropped.
 */

const LONGEST_HOLD_MS = 1000;

interface Hold {
  readonly arm: () => void;
  readonly forField: (accept: (element: Element) => boolean, fallback: Fallback) => void;
  readonly giveUp: () => void;
  /** Ends the hold: into the focused element if it takes them, else to the fallback. */
  readonly settle: () => void;
}

type Fallback = (text: string) => void;

let holdDuringCommand: Hold | null = null;

const editable = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement &&
  (element.isContentEditable ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && /^(?:text|search|url|email|)$/u.test(element.type)));

const typeInto = (element: HTMLElement, text: string) => {
  if (text && element.ownerDocument.activeElement === element)
    element.ownerDocument.execCommand("insertText", false, text);
};

function startHold(doc: Document): Hold {
  const win = doc.defaultView ?? window;
  let text = "";
  let armed = false;
  let ended = false;
  let accept: (element: Element) => boolean = editable;
  let fallback: Fallback = (held) => {
    if (editable(doc.activeElement)) typeInto(doc.activeElement, held);
  };
  const end = () => {
    ended = true;
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("focusin", onFocus, true);
    win.removeEventListener("pointerdown", giveUp, true);
    win.clearTimeout(timer);
  };
  const deliver = (element: HTMLElement) => {
    end();
    // The field finishes placing its caret in the same task as the focus.
    queueMicrotask(() => {
      if (doc.activeElement === element) typeInto(element, text);
      else if (text) fallback(text);
    });
  };
  function giveUp() {
    if (ended) return;
    end();
    if (text) fallback(text);
  }
  function onKey(event: KeyboardEvent) {
    if (event.isComposing) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // AltGr reports Control with Alt; Command and plain Control are shortcuts.
    const shortcut = event.metaKey || (event.ctrlKey && !event.altKey);
    if (event.key.length === 1 && !shortcut) text += event.key;
    else if (event.key === "Backspace") text = text.slice(0, -1);
  }
  function onFocus(event: FocusEvent) {
    if (armed && event.target instanceof HTMLElement && accept(event.target)) deliver(event.target);
  }
  win.addEventListener("keydown", onKey, true);
  win.addEventListener("focusin", onFocus, true);
  win.addEventListener("pointerdown", giveUp, true);
  const timer = win.setTimeout(giveUp, LONGEST_HOLD_MS);
  return {
    arm: () => {
      if (ended || armed) return;
      armed = true;
      const active = doc.activeElement;
      if (active instanceof HTMLElement && accept(active)) deliver(active);
    },
    forField: (nextAccept, nextFallback) => {
      accept = nextAccept;
      fallback = nextFallback;
    },
    giveUp,
    settle: () => {
      if (ended) return;
      const active = doc.activeElement;
      if (active instanceof HTMLElement && accept(active)) deliver(active);
      else giveUp();
    },
  };
}

/**
 * Holds keys from a menu choice until its command has placed focus. Call
 * `run` with the command once the menu has closed.
 */
export function holdKeysForCommand(doc: Document = document) {
  const hold = startHold(doc);
  return {
    run: (command: () => void) => {
      holdDuringCommand = hold;
      try {
        command();
      } finally {
        holdDuringCommand = null;
        hold.arm();
      }
    },
  };
}

function holdFor(accept: (element: Element) => boolean, fallback: Fallback, doc: Document) {
  const hold = holdDuringCommand ?? startHold(doc);
  hold.forField(accept, fallback);
  if (hold !== holdDuringCommand) hold.arm();
  return hold;
}

/**
 * For a command that opens a field inside what it inserted: keys wait until
 * focus enters an element `accept` takes, and go to `fallback` if it never
 * does. Adopts the hold of the menu running the command. Returns `giveUp`.
 */
export function holdKeysForField(
  accept: (element: Element) => boolean,
  fallback: Fallback,
  doc: Document = document,
): () => void {
  return holdFor(accept, fallback, doc).giveUp;
}

/** Focuses `find()`'s field on the next frame; keys typed before then go into it. */
export function focusNextFrame(find: () => HTMLElement | null | undefined, options?: FocusOptions) {
  let field: HTMLElement | null = null;
  const hold = holdFor(
    (element) => element === field,
    () => {},
    document,
  );
  requestAnimationFrame(() => {
    field = find() ?? null;
    field?.focus(options);
    // A field that already had focus gets no focus event: settle here.
    hold.settle();
  });
}
