// oxlint-disable effecttsgo/global-date -- Playwright calls run outside any Effect; deadlines use wall time.
import type {
  PreviewAutomationClipboardFormats,
  PreviewAutomationCopyResult,
  PreviewAutomationPasteResult,
  PreviewAutomationPressInput,
} from "@t3tools/contracts";
import { constVoid } from "effect/Function";
import type { Page } from "playwright-core";

import * as ServerBrowserPage from "../../preview/ServerBrowserPage.ts";
import { focusedFrame } from "./PageFocus.ts";

/**
 * Each tab has its own clipboard: copy and paste run as clipboard events in the page and never
 * read or write the person's system clipboard. Pages that take script-made clipboard events,
 * as Google Docs and Sheets do, behave as they would for a person's copy and paste.
 */
const clipboards = new WeakMap<Page, PreviewAutomationClipboardFormats>();

const DEFAULT_TIMEOUT_MS = 15_000;
// Clipboard data reaches the agent's context; the tab's clipboard keeps whatever is left out.
const MAX_RETURNED_CHARS = 200_000;

type ClipboardTarget = {
  readonly tagName: string;
  readonly type?: string;
  readonly value?: string;
  readonly selectionStart?: number | null;
  readonly selectionEnd?: number | null;
  readonly shadowRoot?: { readonly activeElement: ClipboardTarget | null } | null;
  dispatchEvent(event: unknown): boolean;
};

type ClipboardData = {
  readonly types: ReadonlyArray<string>;
  setData(type: string, value: string): void;
  getData(type: string): string;
};

/** The parts of a window the in-page clipboard code uses; the server compiles without DOM types. */
type ClipboardView = {
  readonly document: {
    readonly activeElement: ClipboardTarget | null;
    readonly body: ClipboardTarget | null;
    readonly documentElement: ClipboardTarget;
    execCommand(command: string, showUi?: boolean, value?: string): boolean;
    createElement(tag: "div"): { append(node: unknown): void; readonly innerHTML: string };
  };
  readonly DataTransfer: new () => ClipboardData;
  readonly ClipboardEvent: new (
    type: string,
    init: {
      readonly clipboardData: ClipboardData;
      readonly bubbles: boolean;
      readonly cancelable: boolean;
      readonly composed: boolean;
    },
  ) => unknown;
  getSelection(): {
    readonly rangeCount: number;
    toString(): string;
    getRangeAt(index: number): { cloneContents(): unknown };
  } | null;
};

// Serialized into the focused frame's main world, so it must not reference module scope.
// Returns how the paste was taken, as a person's paste would be.
const dispatchPaste = (formats: ReadonlyArray<readonly [string, string]>) => {
  const view = globalThis as unknown as ClipboardView;
  const { document } = view;
  let target = document.activeElement;
  while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement;
  target ??= document.body ?? document.documentElement;
  const data = new view.DataTransfer();
  for (const [type, value] of formats) data.setData(type, value);
  const event = new view.ClipboardEvent("paste", {
    clipboardData: data,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  if (!target.dispatchEvent(event)) return "handled" as const;
  // A browser inserts what the page left alone; plain text keeps this clear of Trusted Types.
  const text = data.getData("text/plain");
  return text !== "" && document.execCommand("insertText", false, text)
    ? ("inserted" as const)
    : ("ignored" as const);
};

// Serialized like dispatchPaste. Returns every format the page put on the clipboard, or, when
// the page leaves the event alone, the selection as a browser copies it.
const dispatchCopy = (kind: "copy" | "cut"): Array<readonly [string, string]> => {
  const view = globalThis as unknown as ClipboardView;
  const { document } = view;
  let target = document.activeElement;
  while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement;
  target ??= document.body ?? document.documentElement;
  const data = new view.DataTransfer();
  const event = new view.ClipboardEvent(kind, {
    clipboardData: data,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  if (!target.dispatchEvent(event)) {
    return data.types.filter((type) => type !== "Files").map((type) => [type, data.getData(type)]);
  }
  const field =
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
    typeof target.selectionStart === "number"
      ? target
      : null;
  // Browsers never copy from a password field.
  if (field?.type === "password") return [];
  let text = "";
  let html = "";
  if (field) {
    text = (field.value ?? "").slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
  } else {
    const selection = view.getSelection();
    if (selection && selection.rangeCount > 0) {
      text = selection.toString();
      const holder = document.createElement("div");
      for (let index = 0; index < selection.rangeCount; index++) {
        holder.append(selection.getRangeAt(index).cloneContents());
      }
      html = holder.innerHTML;
    }
  }
  if (text === "") return [];
  // Removes the selection only where it can be edited, as a browser's cut does.
  if (kind === "cut") document.execCommand("delete");
  return html === ""
    ? [["text/plain", text]]
    : [
        ["text/plain", text],
        ["text/html", html],
      ];
};

const deadlineAnswers = (timeoutMs: number | undefined) => {
  const deadline = Date.now() + (timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return <A>(answer: Promise<A>) =>
    ServerBrowserPage.pageAnswer(answer, Math.max(1, deadline - Date.now()));
};

/** Plain text and HTML first, then the page's own formats, while they fit the reply. */
const returned = (
  entries: ReadonlyArray<readonly [string, string]>,
): PreviewAutomationCopyResult => {
  const rank = (type: string) => (type === "text/plain" ? 0 : type === "text/html" ? 1 : 2);
  const formats: Record<string, string> = {};
  const omitted: Record<string, number> = {};
  let room = MAX_RETURNED_CHARS;
  for (const [type, value] of entries.toSorted(([a], [b]) => rank(a) - rank(b))) {
    if (value.length <= room) {
      formats[type] = value;
      room -= value.length;
    } else omitted[type] = value.length;
  }
  return Object.keys(omitted).length === 0 ? { formats } : { formats, omitted };
};

/**
 * Sends a copy or cut event to the element holding the page's focus, inside frames too, and
 * keeps what the page put on the clipboard as the tab's clipboard.
 */
export const copy = async (
  page: Page,
  kind: "copy" | "cut",
  timeoutMs?: number,
  assertCurrent: () => void = constVoid,
): Promise<PreviewAutomationCopyResult> => {
  const answer = deadlineAnswers(timeoutMs);
  const frame = await focusedFrame(page, answer);
  assertCurrent();
  const entries = await answer(frame.evaluate(dispatchCopy, kind));
  // An empty copy leaves the clipboard as it was, as in a browser.
  if (entries.length > 0) clipboards.set(page, Object.fromEntries(entries));
  return returned(entries);
};

/**
 * Sends a paste event carrying `formats`, or the tab's clipboard, to the element holding the
 * page's focus, inside frames too.
 */
export const paste = async (
  page: Page,
  formats: PreviewAutomationClipboardFormats | undefined,
  timeoutMs?: number,
  assertCurrent: () => void = constVoid,
): Promise<PreviewAutomationPasteResult> => {
  const answer = deadlineAnswers(timeoutMs);
  const frame = await focusedFrame(page, answer);
  assertCurrent();
  const data = Object.entries(formats ?? clipboards.get(page) ?? {});
  return { paste: await answer(frame.evaluate(dispatchPaste, data)) };
};

type ClipboardShortcut = "copy" | "cut" | "paste" | "pasteText";

const LETTER_COMMANDS: Readonly<Record<string, ClipboardShortcut>> = {
  c: "copy",
  x: "cut",
  v: "paste",
};

// Playwright holds any key named before the last; these set a modifier, as their `key` does.
const MODIFIER_KEY = /^(Alt|Control|Meta|Shift)(?:Left|Right)?$/;

/**
 * The clipboard command a press runs in a browser on this platform, if any, read the way
 * Playwright reads the key: side-specific modifiers, ControlOrMeta, and keys by name or code.
 */
export const clipboardShortcut = (
  input: PreviewAutomationPressInput,
  mac: boolean,
): ClipboardShortcut | null => {
  // The key can carry its own modifiers, as Playwright accepts "Meta+v".
  const tokens = [...(input.modifiers ?? []), ...input.key.split("+")];
  const key = tokens.pop() ?? "";
  // A held key that is not a modifier leaves the last key's modifiers as they are.
  const modifiers = new Set(
    tokens.flatMap((token) => {
      if (token === "ControlOrMeta") return [mac ? "Meta" : "Control"];
      const modifier = MODIFIER_KEY.exec(token)?.[1];
      return modifier === undefined ? [] : [modifier];
    }),
  );
  const only = (...names: ReadonlyArray<string>) =>
    modifiers.size === names.length && names.every((name) => modifiers.has(name));
  const letter = /^(?:Key([CVX])|([cvxCVX]))$/.exec(key)?.slice(1).join("").toLowerCase();
  const command = mac ? "Meta" : "Control";
  if (letter) {
    if (only(command)) return LETTER_COMMANDS[letter] ?? null;
    return letter === "v" && only(command, "Shift") ? "pasteText" : null;
  }
  if (mac) return null;
  // Without Shift, the keypad's 0 is Insert; with it, Playwright sends a 0.
  if (key === "Insert" || (key === "Numpad0" && !modifiers.has("Shift"))) {
    return only("Shift") ? "paste" : only("Control") ? "copy" : null;
  }
  return key === "Delete" && only("Shift") ? "cut" : null;
};

/**
 * Presses a key; copy, cut and paste shortcuts use the tab's clipboard, never the person's.
 * `browserPlatform` is the browser's machine, never what the page reports: every browser the
 * server drives runs on its machine (desktop and Chrome relays connect over loopback).
 */
export const press = async (
  page: Page,
  input: PreviewAutomationPressInput,
  browserPlatform: NodeJS.Platform,
  timeoutMs?: number,
  assertCurrent: () => void = constVoid,
): Promise<PreviewAutomationCopyResult | PreviewAutomationPasteResult | undefined> => {
  const deadline = Date.now() + (timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  const shortcut = clipboardShortcut(input, browserPlatform === "darwin");
  switch (shortcut) {
    case null:
      await ServerBrowserPage.press(page, input);
      return undefined;
    case "copy":
    case "cut":
      return copy(page, shortcut, remaining(), assertCurrent);
    case "paste":
      return paste(page, undefined, remaining(), assertCurrent);
    case "pasteText": {
      const text = clipboards.get(page)?.["text/plain"];
      return paste(
        page,
        text === undefined ? {} : { "text/plain": text },
        remaining(),
        assertCurrent,
      );
    }
  }
};
