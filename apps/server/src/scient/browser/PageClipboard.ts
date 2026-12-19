// oxlint-disable effecttsgo/global-date -- Playwright calls run outside any Effect; deadlines use wall time.
import type {
  PreviewAutomationClipboardFormats,
  PreviewAutomationCopyResult,
  PreviewAutomationPasteResult,
  PreviewAutomationPressInput,
} from "@t3tools/contracts";
import { constVoid } from "effect/Function";
import { parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";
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

/** Pasted HTML parsed on the server, so a page that refuses HTML strings can still take it. */
type PastedNode =
  | { readonly text: string }
  | {
      readonly namespace: string;
      readonly tag: string;
      readonly attributes: ReadonlyArray<readonly [string | null, string, string]>;
      readonly children: ReadonlyArray<PastedNode>;
    };

/** The DOM parts the node-by-node paste uses; the server compiles without DOM types. */
type PasteDom = {
  readonly lastChild: unknown;
  contains(node: unknown): boolean;
  append(...nodes: ReadonlyArray<unknown>): void;
  setAttributeNS(namespace: string | null, name: string, value: string): void;
};
type PasteRange = {
  readonly commonAncestorContainer: unknown;
  deleteContents(): void;
  insertNode(node: unknown): void;
  selectNodeContents(node: unknown): void;
  setStartAfter(node: unknown): void;
  collapse(toStart: boolean): void;
};
type PasteView = {
  readonly document: {
    createElementNS(namespace: string, tag: string): PasteDom;
    createTextNode(text: string): unknown;
    createDocumentFragment(): PasteDom;
    createRange(): PasteRange;
  };
  readonly InputEvent: new (
    type: string,
    init: { readonly bubbles: boolean; readonly inputType: string },
  ) => unknown;
  getComputedStyle(element: unknown): { readonly webkitUserModify?: string };
  getSelection(): {
    readonly rangeCount: number;
    getRangeAt(index: number): PasteRange;
    removeAllRanges(): void;
    addRange(range: PasteRange): void;
  } | null;
};

// A browser's own paste leaves these out, so pasted markup cannot run script.
const SCRIPT_ELEMENTS = new Set(["script", "noscript"]);
const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "xlink:href"]);

type Parse5Parent = DefaultTreeAdapterMap["parentNode"];

const childrenOf = (parent: Parse5Parent) =>
  "content" in parent && parent.nodeName === "template" ? parent.content : parent;

/** Removes what could run script, in place, as a browser's paste does. */
const sanitize = (parent: Parse5Parent) => {
  const holder = childrenOf(parent);
  holder.childNodes = holder.childNodes.filter(
    (node) => !("tagName" in node && SCRIPT_ELEMENTS.has(node.tagName)),
  );
  for (const node of holder.childNodes) {
    if (!("tagName" in node)) continue;
    node.attrs = node.attrs.filter(
      (attribute) =>
        !/^on/i.test(attribute.name) &&
        !(URL_ATTRIBUTES.has(nameOf(attribute)) && /^\s*javascript:/i.test(attribute.value)),
    );
    sanitize(node);
  }
  return parent;
};

const nameOf = (attribute: { readonly name: string; readonly prefix?: string }) =>
  attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name;

const pastedNodes = (parent: Parse5Parent): Array<PastedNode> =>
  childrenOf(parent).childNodes.flatMap((node): Array<PastedNode> => {
    if (node.nodeName === "#text" && "value" in node) return [{ text: node.value }];
    if (!("tagName" in node)) return [];
    return [
      {
        namespace: node.namespaceURI,
        tag: node.tagName,
        attributes: node.attrs.map(
          (attribute) => [attribute.namespace ?? null, nameOf(attribute), attribute.value] as const,
        ),
        children: pastedNodes(node),
      },
    ];
  });

/** Pasted HTML without script, as markup and as nodes to build where markup is refused. */
const pastedMarkup = (html: string) => {
  const fragment = sanitize(parseFragment(html));
  return { html: serialize(fragment), nodes: pastedNodes(fragment) };
};

// Serialized into the focused frame's main world, so it must not reference module scope.
// Returns how the paste was taken, as a person's paste would be.
const dispatchPaste = ({
  formats,
  markup,
}: {
  readonly formats: ReadonlyArray<readonly [string, string]>;
  readonly markup: { readonly html: string; readonly nodes: ReadonlyArray<PastedNode> } | null;
}): PreviewAutomationPasteResult => {
  const view = globalThis as unknown as ClipboardView;
  const dom = globalThis as unknown as PasteView;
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
  if (!target.dispatchEvent(event)) return { paste: "handled" };
  // A browser inserts what the page left alone: HTML only into a rich editable element, the
  // one kind that computes to read-write (plain-text ones are read-write-plaintext-only).
  if (markup !== null && dom.getComputedStyle(target).webkitUserModify === "read-write") {
    try {
      if (document.execCommand("insertHTML", false, markup.html)) {
        return { paste: "inserted", as: "html" };
      }
    } catch {
      // Trusted Types refuse an HTML string; the elements are built one by one instead.
    }
    const build = (node: PastedNode): unknown => {
      if ("text" in node) return dom.document.createTextNode(node.text);
      const element = dom.document.createElementNS(node.namespace, node.tag);
      for (const [namespace, name, value] of node.attributes) {
        element.setAttributeNS(namespace, name, value);
      }
      element.append(...node.children.map(build));
      return element;
    };
    const fragment = dom.document.createDocumentFragment();
    fragment.append(...markup.nodes.map(build));
    const last = fragment.lastChild;
    const host = target as unknown as PasteDom;
    const selection = dom.getSelection();
    let range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range || !host.contains(range.commonAncestorContainer)) {
      range = dom.document.createRange();
      range.selectNodeContents(host);
      range.collapse(false);
    }
    range.deleteContents();
    range.insertNode(fragment);
    if (last) {
      range.setStartAfter(last);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    target.dispatchEvent(
      new dom.InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }),
    );
    return { paste: "inserted", as: "nodes" };
  }
  // Plain text keeps this clear of Trusted Types.
  const text = data.getData("text/plain");
  return text !== "" && document.execCommand("insertText", false, text)
    ? { paste: "inserted", as: "text" }
    : { paste: "ignored" };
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
  const data = formats ?? clipboards.get(page) ?? {};
  const html = data["text/html"];
  return answer(
    frame.evaluate(dispatchPaste, {
      formats: Object.entries(data),
      markup: html ? pastedMarkup(html) : null,
    }),
  );
};

type ClipboardCommand = "copy" | "cut" | "paste" | "pasteText";
// "chord": a clipboard command among other keys, which only the keyboard could press in order.
type ClipboardShortcut = ClipboardCommand | "chord";

const LETTER_COMMANDS: Readonly<Record<string, ClipboardCommand>> = {
  c: "copy",
  x: "cut",
  v: "paste",
};

// Playwright holds any key named before the last; these set a modifier, as their `key` does.
const MODIFIER_KEY = /^(Alt|Control|Meta|Shift)(?:Left|Right)?$/;

/** Splits a key string as Playwright does: a "+" right after a separator is the key itself. */
const chordKeys = (keys: string) => {
  const parts: Array<string> = [];
  let part = "";
  for (const char of keys) {
    if (char === "+" && part !== "") {
      parts.push(part);
      part = "";
    } else part += char;
  }
  parts.push(part);
  return parts;
};

/** The clipboard command one keydown runs with these modifiers held, if any. */
const keydownCommand = (
  key: string,
  modifiers: ReadonlySet<string>,
  mac: boolean,
): ClipboardCommand | null => {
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
 * The clipboard command a press runs in a browser on this platform, if any, read the way
 * Playwright reads the key: side-specific modifiers, ControlOrMeta, and keys by name or code.
 * Playwright presses every key of a chord in order, each with the modifiers held before it,
 * so any of them can run a command.
 */
export const clipboardShortcut = (
  input: PreviewAutomationPressInput,
  mac: boolean,
): ClipboardShortcut | null => {
  const held = new Set<string>();
  // The command each key other than a modifier runs, in the order Playwright presses them.
  const commands = chordKeys([...(input.modifiers ?? []), input.key].join("+")).flatMap((key) => {
    const modifier =
      key === "ControlOrMeta" ? (mac ? "Meta" : "Control") : MODIFIER_KEY.exec(key)?.[1];
    if (modifier === undefined) return [keydownCommand(key, held, mac)];
    held.add(modifier);
    return [];
  });
  if (commands.every((command) => command === null)) return null;
  return commands.length === 1 ? commands[0]! : "chord";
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
    case "chord":
      // Pressed in order, the keyboard would copy or paste with the person's clipboard.
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message: `"${input.key}" presses a copy, cut or paste shortcut together with other keys, so nothing was pressed. Press the shortcut on its own, then the other keys.`,
      });
  }
};
