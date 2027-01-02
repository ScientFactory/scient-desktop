// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Playwright calls run outside the Effect runtime.
import * as Schema from "effect/Schema";
import type { ElementHandle, Frame, JSHandle, Locator, Page } from "playwright-core";

/**
 * Keeps an action on the item its agent chose: Playwright re-finds an element, not its meaning.
 * Only what the page exposes counts. An item known to its script alone, or marked by style alone,
 * goes unseen, and so does a change made before a CSS or text target is first looked up.
 */

/** What a control stands for, as far as the page shows it. */
export interface TargetIdentity {
  readonly label: string;
  /** Where a link leads, which says what it is whatever its label counts or reports. */
  readonly link: string;
  /** Attributes that name an item, of the control and of what holds it. */
  readonly item: Readonly<Record<string, string>>;
  /** What names the row, card or dialog holding the control. */
  readonly within: string;
  /** All that row shows, up to a limit. */
  readonly row: string;
  /** The rows and choices selected where the control is, with their place among the others. */
  readonly selected: ReadonlyArray<{
    readonly name: string;
    readonly text: string;
    readonly at: string;
  }>;
  readonly path: string;
  readonly heading: string;
}

const TargetChange = Schema.Struct({
  what: Schema.Literals(["label", "item", "within", "selected", "heading", "history"]),
  // Not what it was: a value the page hid then may no longer be known as hidden.
  now: Schema.String,
});
type TargetChange = typeof TargetChange.Type;

/** The target stands for something else than it did when it was chosen. */
export class TargetChanged extends Schema.TaggedError<TargetChanged>()("TargetChanged", {
  change: TargetChange,
  /** What input the page may have seen: none, some that was stopped, or part of the action. */
  input: Schema.Literals(["none", "stopped", "part"]),
}) {}

interface Guard {
  readonly identity: TargetIdentity;
  /** How the target differs from what was chosen, now or when input reached it. */
  readonly changed: () => TargetChange | null;
  /**
   * Ends the guard. `sent` once input reached the target, `stopped` when it was kept from it, and
   * `part` when the target changed after its first press or key.
   */
  readonly stop: () => {
    readonly state: "waiting" | "sent" | "stopped" | "part";
    readonly change: TargetChange | null;
  };
}

// The server compiles without DOM types; these name the parts the page function reads.
interface PageNode {
  readonly nodeType: number;
  readonly nodeValue: string | null;
  readonly childNodes: ArrayLike<PageNode>;
}
interface PageElement extends PageNode {
  readonly tagName: string;
  readonly isConnected: boolean;
  readonly type?: string;
  readonly isContentEditable?: boolean;
  readonly control?: PageElement | null;
  readonly labels?: ArrayLike<PageElement> | null;
  readonly attributes: ArrayLike<{ readonly name: string; readonly value: string }>;
  readonly parentElement: PageElement | null;
  readonly assignedSlot: PageElement | null;
  readonly shadowRoot: PageRoot | null;
  readonly ownerDocument: PageRoot & { readonly defaultView: EventTarget | null };
  getAttribute(name: string): string | null;
  matches(selector: string): boolean;
  contains(other: unknown): boolean;
  getRootNode(): PageRoot & { readonly host?: PageElement };
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
}
interface PageRoot {
  elementsFromPoint(x: number, y: number): ReadonlyArray<PageElement>;
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
}
type Ticking = "label" | "within" | "selected";
interface Recorded {
  /** What the last snapshot's controls stood for. */
  readonly controls: WeakMap<object, TargetIdentity>;
  /** What an action was refused for when only its numbers had changed, kept between snapshots. */
  readonly ticking: WeakMap<object, Set<Ticking>>;
}
interface PageTask {
  readonly recorded?: Recorded | undefined;
  /** The target was named by its ref, so it stands for what the snapshot showed. */
  readonly byRef?: boolean | undefined;
  readonly expected?: TargetIdentity | undefined;
  /** The agent acted since the snapshot, so what is selected may be its own doing. */
  readonly acted?: boolean | undefined;
  /** Which input the guard compares the target at: a press or key, a hover, or a drop. */
  readonly at?: "press" | "hover" | "drop" | undefined;
  /** Ends a guard whose action never did, so it can't keep a later press from the page. */
  readonly forMs?: number | undefined;
}

/**
 * Given an element, guards it; otherwise reads every control into a map, after an earlier one.
 * Serialized into the page's main world, so it must not reference module scope.
 */
const pageTargets = (
  target: { readonly previous?: Recorded | undefined } | PageElement,
  task: PageTask = {},
): Recorded | TargetIdentity | Guard => {
  const CONTROL =
    "a,button,input,select,textarea,summary,[onclick],[contenteditable],[role=button],[role=link]," +
    "[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=tab]," +
    "[role=switch],[role=checkbox],[role=radio],[role=treeitem],[role=textbox],[role=combobox]";
  const ROW =
    "tr,li,article,dialog,[role=row],[role=listitem],[role=article],[role=dialog]," +
    "[role=alertdialog],[role=treeitem],[role=option]";
  const HEADING = "th,[role=rowheader],h1,h2,h3,h4,h5,h6,[role=heading]";
  const ITEM_WORDS =
    /^(?:ids?|key|uid|uuid|guid|item|row|record|entity|user|account|member|customer|contact|order|product|sku|slug|file|path|name|email|url|href)$/;
  const STATE_WORDS = /^(?:state|status|count|index|open|active|selected|focus|hover|loading)$/;
  // Ids that frameworks number afresh each time they draw an element.
  const GENERATED_ID = /[:«»]|^_r|^(?:radix|headlessui|react|mui|ember|ext|yui|gwt)[-_\d]/i;
  /** A label that says only that the page is busy names nothing to compare with. */
  const BUSY =
    /^(?:(?:please wait|loading|saving|searching|checking|processing)\s*(?:…|\.{3})?|\p{L}+ing\s*(?:…|\.{3})|…|\.{3})?$/iu;
  const MAX = 200;
  /** A number with its unit of time, and any word or sign that makes it name an item. */
  const NUMBER =
    /((?:#|\b(?:ids?|no|nr|number|item|order|ticket|invoice|case|issue|record|row|user|account|customer|product|sku|page|room|seat|step|version|part|chapter)\b)[\s.:#]*)?\d[\d.,:]*\s*(?:(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\b)?/gi;

  const clean = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/g, " ").trim().slice(0, MAX);
  /** The text a node shows, up to a limit, without what its fields hold or `skip`. */
  const textOf = (root: PageNode, skip?: PageNode, first = false) => {
    let text = "";
    const visit = (node: PageNode) => {
      if (text.length > MAX || node === skip || (first && text.trim() !== "")) return;
      if (node.nodeType === 3) text += node.nodeValue ?? "";
      if (node.nodeType !== 1) return;
      const { tagName } = node as PageElement;
      if (
        node !== root &&
        ["SELECT", "TEXTAREA", "SCRIPT", "STYLE", "TEMPLATE"].includes(tagName.toUpperCase())
      )
        return;
      for (const child of Array.from(node.childNodes)) visit(child);
    };
    visit(root);
    return clean(text);
  };
  const up = (element: PageElement) =>
    element.assignedSlot ?? element.parentElement ?? element.getRootNode().host ?? null;
  const nearest = (from: PageElement | null, selector: string) => {
    let at = from;
    while (at && !at.matches(selector)) at = up(at);
    return at;
  };
  const named = (element: PageElement) => {
    const root = element.getRootNode();
    const ids = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
    const by = ids.map((id) => {
      const label = root.querySelector(`[id=${JSON.stringify(id)}]`);
      return label ? textOf(label) : "";
    });
    return clean(by.join(" ")) || clean(element.getAttribute("aria-label"));
  };
  const labelOf = (element: PageElement) => {
    const name = named(element);
    if (name) return name;
    const tag = element.tagName.toUpperCase();
    if (tag === "INPUT" && ["button", "submit", "reset"].includes(element.type ?? ""))
      return clean(element.getAttribute("value"));
    // A field's own text is its value, which changes as it is filled in.
    if (["INPUT", "SELECT", "TEXTAREA"].includes(tag) || element.isContentEditable)
      return (
        clean(
          Array.from(element.labels ?? [])
            .map((label) => textOf(label))
            .join(" "),
        ) || clean(element.getAttribute("placeholder") ?? element.getAttribute("title"))
      );
    const text = textOf(element);
    // A plain area isn't named by all it holds.
    if (text) return element.matches(CONTROL) || text.length <= 80 ? text : "";
    return clean(
      element.querySelector("img[alt]")?.getAttribute("alt") ?? element.getAttribute("title"),
    );
  };
  const itemOf = (element: PageElement, prefix: string) => {
    const tag = element.tagName.toUpperCase();
    const input = tag === "INPUT" && ["radio", "checkbox"].includes(element.type ?? "");
    const item: Record<string, string> = {};
    for (const { name, value } of Array.from(element.attributes)) {
      const words = name.startsWith("data-") ? name.slice(5).split("-") : [];
      const names =
        (words.some((word) => ITEM_WORDS.test(word)) &&
          !words.some((word) => STATE_WORDS.test(word))) ||
        (name === "id" && !GENERATED_ID.test(value)) ||
        (name === "value" && (tag === "BUTTON" || input)) ||
        (name === "name" && ["INPUT", "SELECT", "TEXTAREA"].includes(tag)) ||
        (name === "href" && tag === "A") ||
        name === "formaction" ||
        name === "onclick";
      if (names && value.length <= 2_000) item[prefix + name] = value;
    }
    return item;
  };
  /** What names a row, card or dialog: its label, its heading, a link or the first text in it. */
  const rowName = (row: PageElement, control?: PageElement) => {
    const name = named(row);
    if (name) return name;
    const heading = row.querySelector(HEADING) ?? row.querySelector("a[href]");
    return (heading && textOf(heading, control)) || textOf(row, control, true);
  };
  const rowItem = (row: PageElement, control: PageElement) => {
    const link = row.querySelector("a[href]");
    const href = link === control ? null : link?.getAttribute("href");
    return { ...itemOf(row, "row "), ...(href ? { "row link": href } : {}) };
  };

  type Selection = ReturnType<typeof selectionIn>;
  const page = (document: PageRoot) => {
    const heading = document.querySelector("h1,[role=heading][aria-level='1']");
    return {
      path: (globalThis as unknown as { location: { pathname: string } }).location.pathname,
      heading: heading ? textOf(heading) : "",
    };
  };
  const ROWS = "tr,li,[role=row],[role=option],[role=gridcell],[role=treeitem],[role=listitem]";
  const LIST =
    "table,ul,ol,[role=grid],[role=treegrid],[role=table],[role=listbox],[role=tree],[role=list]";
  const SELECTABLE = `:is(${ROWS}):is([aria-selected],[aria-current])`;
  const DIALOG = "dialog,[role=dialog],[role=alertdialog]";
  /** Every selectable row, and all that holds one. */
  const selectionIn = (document: PageRoot) => {
    const rows = Array.from(document.querySelectorAll(SELECTABLE));
    const holders = new Set<PageElement>();
    for (const row of rows)
      for (let at = up(row); at && !holders.has(at); at = up(at)) holders.add(at);
    const marked = rows
      .filter((row) => row.matches("[aria-selected=true],[aria-current]:not([aria-current=false])"))
      .slice(0, 50);
    // Among every row of its list, as some lists mark only the selected one, and which such list.
    const placeOf = (row: PageElement) => {
      const list = nearest(up(row), LIST) ?? up(row);
      if (!list) return "";
      const lists = Array.from(document.querySelectorAll(LIST)).filter(
        (each) =>
          each.tagName === list.tagName && each.getAttribute("role") === list.getAttribute("role"),
      );
      return `${lists.indexOf(list)}:${Array.from(list.querySelectorAll(ROWS)).indexOf(row)}`;
    };
    const chosen = marked.map((row) => ({
      row,
      at: placeOf(row),
      name: rowName(row),
      text: textOf(row),
    }));
    const radios = Array.from(document.querySelectorAll("input[type=radio]:checked"));
    return { holders, chosen, radios };
  };
  /** What is selected in the list nearest the control, and in its own form. */
  const selectedFor = (control: PageElement, { holders, chosen, radios }: Selection) => {
    // A control in a row acts on that row, compared as what holds it, and choosing a row acts on
    // none.
    if (control.matches(ROWS) || nearest(control, SELECTABLE) || control.type === "radio")
      return [];
    let list = up(control);
    while (list && !holders.has(list)) list = list.matches(DIALOG) ? null : up(list);
    const form = nearest(control, `form,fieldset,${DIALOG}`);
    return [
      ...chosen
        .filter(({ row }) => list?.contains(row))
        .map(({ name, text, at }) => ({ name, text, at })),
      ...radios
        .filter((radio) => form?.contains(radio))
        .map((radio) => ({ name: labelOf(radio), text: "", at: "" })),
    ];
  };
  /** The control an element belongs to: the button around its icon, the field of its label. */
  const controlOf = (element: PageElement) => {
    const label = element.tagName.toUpperCase() === "LABEL" ? element : null;
    return label?.control ?? nearest(element, CONTROL) ?? element;
  };
  const identify = (
    control: PageElement,
    { path, heading }: ReturnType<typeof page>,
    selected: TargetIdentity["selected"],
  ): TargetIdentity => {
    const row = nearest(up(control), ROW);
    const href = control.tagName.toUpperCase() === "A" ? control.getAttribute("href") : null;
    return {
      // A plain area dropped on isn't named by the cards in it, which the drag itself moves.
      label: task?.at === "drop" && !control.matches(CONTROL) ? named(control) : labelOf(control),
      link: href && !/^\s*(?:#|javascript:)/i.test(href) ? href : "",
      item: { ...(row ? rowItem(row, control) : {}), ...itemOf(control, "") },
      within: row ? rowName(row, control) : "",
      row: row ? textOf(row) : "",
      selected,
      path,
      heading,
    };
  };

  const itemDiffers = (before: TargetIdentity, item: TargetIdentity["item"]) => {
    for (const [name, value] of Object.entries(before.item)) {
      const next = item[name];
      if (next !== undefined && next !== value)
        return { what: "item", now: `${name}=${next}` } as const;
    }
    return null;
  };
  const known = (a: string, b: string) => !BUSY.test(a) && !BUSY.test(b) && a !== b;
  const namesOf = (rows: TargetIdentity["selected"]) => rows.map(({ name }) => name).join(", ");
  const namedBy = (of: TargetIdentity, what: Ticking) =>
    what === "selected" ? namesOf(of.selected) : of[what];
  const counted = (a: string, b: string) => {
    const words = (text: string) =>
      text.replace(NUMBER, (all: string, names?: string) => (names ? all : "0"));
    return words(a) === words(b);
  };
  /** Whether only its numbers differ, as in a countdown, a clock or a count. */
  const TICKED: Record<Ticking, (before: TargetIdentity, now: TargetIdentity) => boolean> = {
    label: (before, now) => counted(before.label, now.label),
    // A row named by a number alone is told apart by the rest of it.
    within: (before, now) => counted(before.within, now.within) && counted(before.row, now.row),
    selected: ({ selected: before }, { selected: now }) =>
      counted(namesOf(before), namesOf(now)) &&
      before.length === now.length &&
      before.every(
        ({ at, text }, index) => at === now[index]!.at && counted(text, now[index]!.text),
      ),
  };
  const selectionDiffers = (
    before: TargetIdentity["selected"],
    now: TargetIdentity["selected"],
  ): TargetChange | null => {
    if (known(namesOf(before), namesOf(now))) return { what: "selected", now: namesOf(now) };
    // Rows can begin alike. A row's text may tick, but another row is in another place.
    const moved = now.find(
      ({ at, text }, index) =>
        before[index] !== undefined && at !== before[index].at && text !== before[index].text,
    );
    return moved ? { what: "selected", now: moved.text } : null;
  };
  const differs = (
    before: TargetIdentity,
    now: TargetIdentity,
    ticking?: ReadonlySet<Ticking>,
  ): TargetChange | null => {
    const ticks = (what: Ticking) => ticking?.has(what) === true && TICKED[what](before, now);
    const item = itemDiffers(before, now.item);
    if (item) return item;
    // A link that still leads there is the same link, whatever its label counts.
    if (before.link && before.link === now.link) return null;
    for (const what of ["label", "within"] as const)
      if (known(before[what], now[what]) && !ticks(what)) return { what, now: now[what] };
    const selected = ticks("selected") ? null : selectionDiffers(before.selected, now.selected);
    if (selected) return selected;
    // An address alone also changes when a draft is saved, and a heading when it is edited.
    return before.path !== now.path && known(before.heading, now.heading)
      ? { what: "heading", now: now.heading }
      : null;
  };

  if (!("tagName" in target)) {
    const controls: Recorded["controls"] = new WeakMap();
    const { document } = globalThis as unknown as { document: PageRoot };
    const about = page(document);
    const selection = selectionIn(document);
    const visit = (root: PageRoot) => {
      for (const element of Array.from(root.querySelectorAll("*"))) {
        if (element.shadowRoot) visit(element.shadowRoot);
        if (element.matches(CONTROL))
          controls.set(element, identify(element, about, selectedFor(element, selection)));
      }
    };
    visit(document);
    return { controls, ticking: target.previous?.ticking ?? new WeakMap() };
  }

  const element = target;
  const control = controlOf(element);
  const document = element.ownerDocument;
  const read = (of = control) =>
    identify(of, page(document), selectedFor(of, selectionIn(document)));
  const now = read();
  const recorded = task.byRef ? task.recorded?.controls.get(control) : undefined;
  // Agents choose a row, then act on it, so after one of their actions what is selected counts
  // from when this action began.
  const identity =
    task.expected ??
    (recorded && task.acted
      ? { ...recorded, selected: now.selected, path: now.path, heading: now.heading }
      : (recorded ?? now));
  // An initial read needs no listeners and no second trip to the page to remove them.
  if (task.forMs === undefined) return identity;
  const events = new AbortController();
  const signal = AbortSignal.any([events.signal, AbortSignal.timeout(task.forMs)]);
  let state: ReturnType<Guard["stop"]>["state"] = "waiting";
  let change: TargetChange | null = null;
  /** Only input that reaches this control: a person may be using the rest of the page. */
  const reaches = (event: Event) => {
    const path = event.composedPath() as unknown as ReadonlyArray<PageElement>;
    return (
      path.includes(element) ||
      path.some((each) => each.tagName?.toUpperCase() === "LABEL" && each.control === element) ||
      // Typing in part of an editor is sent to the whole editor.
      (element.isContentEditable === true && path[0]?.contains(element) === true)
    );
  };
  // Playwright may still wait for an overlay after the last host-side check.
  // A history entry can switch the record behind the very same control.
  let moved = false;
  if (task.byRef) {
    const view = document.defaultView as (EventTarget & { navigation?: EventTarget }) | null;
    view?.navigation?.addEventListener(
      "currententrychange",
      () => {
        moved = true;
      },
      { signal },
    );
  }
  const changed = (of = control): TargetChange | null =>
    moved
      ? { what: "history", now: "" }
      : differs(identity, read(of), task.recorded?.ticking.get(control));
  /** One refusal shows the agent that a number changes by itself: another would never end. */
  const refuse = () => {
    const now = read();
    const ticking = task.recorded?.ticking.get(control) ?? new Set<Ticking>();
    for (const what of ["label", "within", "selected"] as const)
      if (namedBy(identity, what) !== namedBy(now, what) && TICKED[what](identity, now))
        ticking.add(what);
    task.recorded?.ticking.set(control, ticking);
  };
  /** What the page drew in place of a drop target since the drag began, known by its id. */
  const redrawn = (event: Event) => {
    const id = element.getAttribute("id");
    if (task.at !== "drop" || element.isConnected || !id) return undefined;
    const path = event.composedPath() as unknown as ReadonlyArray<PageElement>;
    const drawn = path.find((each) => each.nodeType === 1 && each.getAttribute("id") === id);
    return drawn && controlOf(drawn);
  };
  const itemText = (of: PageElement) => JSON.stringify(itemOf(of, ""));
  /** What a press picks up: what can be dragged, or else the item or row its handle is in. */
  const pickedUp = (pressed: PageElement) => {
    const draggable = nearest(pressed, "[draggable=true]");
    if (draggable) return [draggable];
    let item: PageElement | null = pressed;
    while (item && itemText(item) === "{}") item = up(item);
    return [pressed, item, nearest(pressed, ROW)].filter((each) => each !== null);
  };
  let dragged: ReadonlyArray<PageElement> = [];
  /**
   * What a drop lands on when the page has moved its target from under the pointer: the lane or
   * row in its place. None when something drawn above only covers the target, or when a list made
   * room for what is dragged, which then lies there itself.
   */
  const displaced = (event: Event) => {
    if (task.at !== "drop" || !["pointerup", "mouseup", "drop"].includes(event.type))
      return undefined;
    const path = (event.composedPath() as unknown as ReadonlyArray<PageElement>).filter(
      (each) => each.nodeType === 1,
    );
    const id = element.getAttribute("id");
    const own = Object.entries(id ? { id } : itemOf(element, ""))
      .map(([name, value]) => `[${name}=${JSON.stringify(value)}]`)
      .join("");
    const drawn = () =>
      Array.from(new Set(path.map((each) => each.getRootNode())), (root) =>
        root.querySelector(own),
      ).find((each) => each !== null);
    const home = element.isConnected ? element : own ? drawn() : undefined;
    const { clientX, clientY } = event as unknown as { clientX: number; clientY: number };
    if (!home || home.getRootNode().elementsFromPoint(clientX, clientY).includes(home))
      return undefined;
    // It may be drawn afresh there.
    const items = new Set(dragged.map(itemText));
    items.delete("{}");
    if (path.some((each) => dragged.includes(each) || items.has(itemText(each)))) return undefined;
    let shared: PageElement | null = home;
    let depth = 0;
    for (; shared && !path.includes(shared); shared = up(shared)) depth += 1;
    if (!shared) return undefined;
    // The element like it nearest its depth, as one lane may wrap its list and another not.
    const at = path.indexOf(shared);
    const off = (each: PageElement) => Math.abs(at - path.indexOf(each) - depth);
    return path
      .slice(0, at)
      .filter((each) => each.tagName === home.tagName)
      .toSorted((a, b) => off(a) - off(b))[0];
  };
  const check = (event: Event) => {
    if (!event.isTrusted) return;
    const instead = redrawn(event) ?? displaced(event);
    if (!instead && !reaches(event)) return;
    if (state === "waiting") {
      change = changed(instead);
      if (change) refuse();
      // What is dropped was already picked up.
      const kept = task.at === "drop" ? "part" : "stopped";
      state = change ? kept : "sent";
      // What an action does to its own control, such as a toggle, is not a change under it.
      if (state === "sent") task.recorded?.controls.delete(control);
    } else if (
      state === "sent" &&
      ["pointerdown", "keydown", "beforeinput", "drop"].includes(event.type)
    ) {
      // The first press or key may rename the control or what holds it, as a dialog titled by the
      // name typed in it, but the next is still for the same item.
      const of = instead ?? control;
      const row = nearest(up(of), ROW);
      change = itemDiffers(identity, {
        ...(row ? rowItem(row, of) : {}),
        ...itemOf(of, ""),
      });
      if (change) state = "part";
    }
    if (state === "sent") return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const inputs = {
    press:
      "pointerdown mousedown pointerup mouseup click dblclick auxclick contextmenu keydown keypress keyup beforeinput",
    hover: "pointerover pointerenter mouseover mouseenter pointermove mousemove",
    drop: "pointerup mouseup dragover drop",
  }[task.at ?? "press"];
  for (const type of inputs.split(" "))
    document.defaultView?.addEventListener(type, check, { capture: true, signal });
  document.defaultView?.addEventListener(
    "pointerdown",
    (event) => {
      dragged = pickedUp(event.composedPath()[0] as unknown as PageElement);
    },
    { capture: true, signal },
  );
  return {
    identity,
    changed: () => {
      if (state !== "waiting") return change;
      const now = changed();
      if (now) refuse();
      return now;
    },
    stop: () => {
      const result = { state, change: state === "waiting" ? changed() : change };
      events.abort();
      return result;
    },
  };
};

// How long the page may take over a check that only improves on what an action would do anyway.
const ANSWER_MS = 1_000;
const answered = async <A>(work: Promise<A>, limitMs = ANSWER_MS): Promise<A | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), limitMs);
  });
  return Promise.race([work.catch(() => undefined), late]).finally(() => clearTimeout(timer));
};
const dispose = (handle: JSHandle | null | undefined) => void handle?.dispose().catch(() => {});

/** Only time spent waiting for identity checks counts, never the normal wait for a button. */
export class CheckTime {
  private left = ANSWER_MS;
  private countedUntil = 0;

  async take<A>(work: Promise<A>): Promise<A | undefined> {
    if (this.left <= 0) {
      void work.catch(() => {});
      return undefined;
    }
    // Leave time to hear from a late guard, in particular whether it stopped the input.
    const limit = Math.min(this.left, Math.max(50, this.left / 2));
    const started = performance.now();
    try {
      return await answered(work, limit);
    } finally {
      // A drag reads both ends in parallel. Charge that wait once. A stalled event loop can
      // also delay the timer itself, which should not use up the next check's allowance.
      const finished = performance.now();
      this.left -= Math.min(limit, finished - Math.max(started, this.countedUntil));
      this.countedUntil = finished;
    }
  }
}

interface PageRecords {
  readonly frames: Map<Frame, JSHandle<Recorded>>;
  acted: boolean;
}
const records = new WeakMap<Page, PageRecords>();

/**
 * Reads what the page's controls stand for, just before the snapshot that shows them. Returns the
 * frames that did not answer.
 */
export const recordTargets = async (page: Page): Promise<ReadonlyArray<Frame>> => {
  const taken: PageRecords = { frames: new Map(), acted: false };
  const last = records.get(page)?.frames;
  records.set(page, taken);
  const frames = page.frames();
  await Promise.all(
    frames.map((frame) =>
      answered(
        (async () => {
          const previous = last?.get(frame);
          const read = (after: object) =>
            frame.evaluateHandle(pageTargets as (after: object) => Recorded, after);
          // One from before the page navigated can't be passed to it.
          const handle = await (previous ? read({ previous }).catch(() => read({})) : read({}));
          // A later snapshot reads the page again.
          if (records.get(page) === taken) taken.frames.set(frame, handle);
          else dispose(handle);
        })(),
      ),
    ),
  );
  for (const handle of last?.values() ?? []) dispose(handle);
  return frames.filter((frame) => !taken.frames.has(frame));
};

/** An agent's own action may select another row or open another record. */
export const noteAction = (page: Page) => {
  const taken = records.get(page);
  if (taken) taken.acted = true;
};

const changedAt = ({ state, change }: ReturnType<Guard["stop"]>) =>
  change && state !== "sent"
    ? new TargetChanged({ change, input: state === "waiting" ? "none" : state })
    : undefined;

/** One element's guard, for as long as an action works on it. */
export class TargetGuard {
  private readonly placed: Promise<JSHandle<Guard>>;
  private readonly time: CheckTime;
  /** One placed only after a check gave up on it still says at the end what it stopped. */
  constructor(placed: Promise<JSHandle<Guard>>, time: CheckTime) {
    this.placed = placed;
    this.time = time;
  }
  private ask<A>(question: (guard: Guard) => A) {
    return this.time.take(this.placed.then((handle) => handle.evaluate(question)));
  }
  /** Throws if the target now stands for something else. */
  readonly check = async () => {
    const change = await this.ask((guard) => guard.changed());
    if (change) throw new TargetChanged({ change, input: "none" });
  };
  readonly identity = () => this.ask((guard) => guard.identity);
  async [Symbol.asyncDispose]() {
    await this.stop();
  }
  /** Ends the guard. Throws if it kept the action's input from the target. */
  readonly end = async () => {
    const end = await this.stop();
    if (end && end.state !== "waiting") {
      const changed = changedAt(end);
      if (changed) throw changed;
    }
  };
  private stopped: Promise<ReturnType<Guard["stop"]> | undefined> | undefined;
  readonly stop = () =>
    (this.stopped ??= this.ask((guard) => guard.stop()).finally(
      () => void this.placed.then(dispose, () => {}),
    ));
}

/** Playwright found the element gone, and its call log says whether it had started on the input. */
const GONE = /Element is not attached to the DOM/;
const STARTED = /\bperforming [\w ]+ action\b/;

/** The target of one action, with what it stood for when the action began. */
export class HeldTarget {
  private readonly locator: Locator;
  private readonly byRef: boolean;
  private readonly records: PageRecords | undefined;
  private expected: TargetIdentity | undefined;
  private readonly at: PageTask["at"];
  private readonly time: CheckTime;
  /** The page showed no such element when it was first looked up. */
  missing = false;
  private constructor(
    locator: Locator,
    at: PageTask["at"],
    byRef: boolean,
    known: PageRecords | undefined,
    expected: TargetIdentity | undefined,
    time: CheckTime,
  ) {
    this.locator = locator;
    this.at = at;
    this.byRef = byRef;
    this.records = known;
    this.expected = expected;
    this.time = time;
  }

  /**
   * Reads what `locator` stands for now, without waiting for it: a target the page has yet to
   * show is read once it does. `byRef` reads what its snapshot showed instead.
   */
  static async hold(
    page: Page,
    locator: Locator,
    byRef: boolean,
    at: PageTask["at"] = "press",
    time = new CheckTime(),
  ) {
    const known = records.get(page);
    let missing = false;
    const expected = await time.take(
      (async () => {
        const elements = await locator.elementHandles();
        missing = elements.length === 0;
        const [element] = elements;
        try {
          if (!element || elements.length !== 1) return undefined;
          const frame = known ? await element.ownerFrame() : null;
          const recorded = frame ? known?.frames.get(frame) : undefined;
          return await element.evaluate(
            pageTargets as (element: unknown, task: unknown) => TargetIdentity,
            { recorded, byRef, acted: known?.acted, at },
          );
        } finally {
          for (const each of elements) dispose(each);
        }
      })(),
    );
    const held = new HeldTarget(locator, at, byRef, known, expected, time);
    held.missing = missing;
    return held;
  }

  private static async guardOn(
    element: ElementHandle,
    task: Omit<PageTask, "recorded"> & { recorded?: JSHandle<Recorded> | undefined },
  ) {
    return (await element.evaluateHandle(
      pageTargets as (element: unknown, task: unknown) => Guard,
      task,
    )) as JSHandle<Guard>;
  }

  /** Guards `element`, which this target resolved to. Throws if it already stands for another. */
  async guard(element: ElementHandle, timeoutMs: number) {
    const frame = this.records ? await this.time.take(element.ownerFrame()) : undefined;
    const placed = HeldTarget.guardOn(element, {
      expected: this.expected,
      recorded: frame ? this.records?.frames.get(frame) : undefined,
      byRef: this.byRef,
      acted: this.records?.acted,
      at: this.at,
      forMs: Math.ceil(timeoutMs),
    });
    const guard = new TargetGuard(placed, this.time);
    this.expected ??= await guard.identity();
    try {
      await guard.check();
    } catch (cause) {
      await guard.stop();
      throw cause;
    }
    return guard;
  }

  /** Guards the one element the page shows for this target now, if it does. */
  async guardNow(timeoutMs: number) {
    const elements = (await this.time.take((async () => this.locator.elementHandles())())) ?? [];
    try {
      return elements.length === 1 ? await this.guard(elements[0]!, timeoutMs) : undefined;
    } finally {
      for (const each of elements) dispose(each);
    }
  }

  /**
   * Runs `send` on the element the target resolves to. An element the page replaces is looked up
   * again only while no input was sent, and only if the new one stands for the same.
   */
  async act<A>(
    remaining: () => number,
    send: (element: ElementHandle, guard: TargetGuard) => Promise<A>,
  ): Promise<A> {
    const deadline = Date.now() + remaining();
    for (;;) {
      const element = await this.locator.elementHandle({ timeout: remaining() });
      if (!element) throw new Error("Element is not attached to the DOM");
      try {
        const guard = await this.guard(element, remaining());
        let result: A;
        try {
          result = await send(element, guard);
        } catch (cause) {
          const end = await guard.stop();
          const changed = end && changedAt(end);
          if (changed) throw changed;
          const message = cause instanceof Error ? cause.message : "";
          if (!GONE.test(message) || Date.now() >= deadline) throw cause;
          // Playwright keeps a press from what replaced its target, and the guard saw none on it.
          if (STARTED.test(message) && end?.state !== "waiting")
            throw new Error(
              "The page replaced the target as the input was sent. Check the outcome before retrying.",
              { cause },
            );
          continue;
        }
        await guard.end();
        return result;
      } finally {
        dispose(element);
      }
    }
  }
}
