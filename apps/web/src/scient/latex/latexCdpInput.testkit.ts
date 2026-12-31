import { cdp } from "vitest/browser";

/** One event as the browser receives it from the keyboard or mouse, not from script. */
export type CdpInput =
  | {
      readonly method: "Input.dispatchKeyEvent";
      readonly event: {
        readonly type: "keyDown" | "keyUp";
        readonly key: string;
        readonly code: string;
        readonly windowsVirtualKeyCode: number;
        readonly modifiers?: number;
        readonly text?: string;
        readonly commands?: string[];
      };
    }
  | {
      readonly method: "Input.imeSetComposition";
      readonly event: {
        readonly text: string;
        readonly selectionStart: number;
        readonly selectionEnd: number;
      };
    }
  | { readonly method: "Input.insertText"; readonly event: { readonly text: string } }
  | {
      readonly method: "Input.dispatchMouseEvent";
      readonly event: {
        readonly type: "mousePressed" | "mouseMoved" | "mouseReleased";
        readonly x: number;
        readonly y: number;
        readonly button: "left";
        readonly buttons: number;
        readonly clickCount: number;
      };
    };

const MAC = navigator.platform.startsWith("Mac");
const META = 4;
const CONTROL = 2;

export const press = (
  key: string,
  code: string,
  keyCode: number,
  options: { text?: string; modifiers?: number; commands?: string[] } = {},
): CdpInput[] => [
  {
    method: "Input.dispatchKeyEvent",
    event: { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, ...options },
  },
  {
    method: "Input.dispatchKeyEvent",
    event: {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      ...(options.modifiers ? { modifiers: options.modifiers } : {}),
    },
  },
];

/** Each character as a key; one outside the letters arrives as text, as an input method sends it. */
export const typing = (text: string): CdpInput[] =>
  [...text].flatMap((character) => {
    if (character === " ") return press(" ", "Space", 32, { text: " " });
    if (/^[a-z]$/iu.test(character)) {
      const upper = character.toUpperCase();
      return press(character, `Key${upper}`, upper.charCodeAt(0), { text: character });
    }
    return press(character, "", 0, { text: character });
  });

/** `text` composed by an input method: a composition, then its commit, with no key events. */
export const composing = (text: string): CdpInput[] => [
  {
    method: "Input.imeSetComposition",
    event: { text, selectionStart: text.length, selectionEnd: text.length },
  },
  { method: "Input.insertText", event: { text } },
];

export const ENTER = press("Enter", "Enter", 13, { text: "\r" });
export const TAB = press("Tab", "Tab", 9);
export const SHIFT_TAB = press("Tab", "Tab", 9, { modifiers: 8 });
export const ESCAPE = press("Escape", "Escape", 27);
export const ARROW_LEFT = press("ArrowLeft", "ArrowLeft", 37);
// Chrome on macOS runs editing shortcuts in the browser process; a dispatched key names its command.
export const UNDO = press("z", "KeyZ", 90, {
  modifiers: MAC ? META : CONTROL,
  ...(MAC ? { commands: ["undo"] } : {}),
});

/** A left click at a point of this test's frame. */
export const click = (x: number, y: number, clickCount = 1): CdpInput[] =>
  drag([[x, y]], clickCount);

/** A press at the first point, moves through the others with the button down, then its release. */
export const drag = (
  points: readonly (readonly [x: number, y: number])[],
  clickCount = 1,
): CdpInput[] => {
  const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const mouse = (
    type: "mousePressed" | "mouseMoved" | "mouseReleased",
    [x, y]: readonly [number, number],
  ): CdpInput => ({
    method: "Input.dispatchMouseEvent",
    event: {
      type,
      x: frame.left + x,
      y: frame.top + y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount,
    },
  });
  return [
    mouse("mousePressed", points[0]!),
    ...points.slice(1).map((point) => mouse("mouseMoved", point)),
    mouse("mouseReleased", points.at(-1)!),
  ];
};

/** Sends every event at once, as a fast typist's keys reach the page before any frame. */
export const batch = (inputs: readonly CdpInput[]) =>
  Promise.all(
    inputs.map((input) => {
      switch (input.method) {
        case "Input.dispatchKeyEvent":
          return cdp().send(input.method, input.event);
        case "Input.dispatchMouseEvent":
          return cdp().send(input.method, input.event);
        case "Input.imeSetComposition":
          return cdp().send(input.method, input.event);
        case "Input.insertText":
          return cdp().send(input.method, input.event);
      }
    }),
  );
