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
  readonly selected: string;
  readonly path: string;
  readonly heading: string;
}

const TargetChange = Schema.Struct({
  what: Schema.Literals(["label", "item", "within", "selected", "heading"]),
  before: Schema.String,
  now: Schema.String,
});
type TargetChange = typeof TargetChange.Type;

/** The target stands for something else than it did when it was chosen. No input reached it. */
export class TargetChanged extends Schema.TaggedError<TargetChanged>()("TargetChanged", {
  change: TargetChange,
}) {}

interface Guard {
  readonly identity: TargetIdentity;
  /** How the target differs from what was chosen, now or when input reached it. */
  readonly changed: () => TargetChange | null;
  /** Ends the guard. `sent` once input reached the target, `blocked` when it was kept from it. */
  readonly stop: () => {
    readonly state: "waiting" | "sent" | "blocked";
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
}
interface PageRoot {
  querySelector(selector: string): PageElement | null;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
}
type Recorded = WeakMap<object, TargetIdentity>;
interface PageTask {
  /** What the last snapshot's controls stood for. */
  readonly recorded?: Recorded | undefined;
  readonly expected?: TargetIdentity | undefined;
  /** Ends a guard whose action never did, so it can't keep a later press from the page. */
  readonly forMs?: number | undefined;
}

/**
 * Without a target, reads every control into a map; with one, guards it. Serialized into the
 * page's main world, so it must not reference module scope.
 */
const pageTargets = (target: unknown, task: PageTask = {}): Recorded | Guard => {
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
  /** What names a row, card or dialog: its label, its heading or the first text in it. */
  const rowName = (row: PageElement, control?: PageElement) => {
    const name = named(row);
    if (name) return name;
    const heading = row.querySelector(HEADING);
    return (heading && textOf(heading, control)) || textOf(row, control, true);
  };

  const page = (document: PageRoot) => {
    const heading = document.querySelector("h1,[role=heading][aria-level='1']");
    return {
      path: (globalThis as unknown as { location: { pathname: string } }).location.pathname,
      heading: heading ? textOf(heading) : "",
    };
  };
  const selectedIn = (document: PageRoot, control: PageElement) => {
    const rows = "tr,li,[role=row],[role=option],[role=gridcell],[role=treeitem],[role=listitem]";
    const chosen = Array.from(
      document.querySelectorAll(
        `:is(${rows}):is([aria-selected=true],[aria-current]:not([aria-current=false])),input[type=radio]:checked`,
      ),
    );
    // A control in a row acts on that row, compared as what holds it, and choosing a row acts on
    // none.
    const own = `:is(${rows}):is([aria-selected],[aria-current])`;
    if (control.matches(rows) || nearest(control, own) || control.type === "radio") return "";
    return clean(
      chosen
        .slice(0, 20)
        .map((row) => (row.tagName.toUpperCase() === "INPUT" ? labelOf(row) : rowName(row)))
        .join(", "),
    );
  };
  /** The control an element belongs to: the button around its icon, the field of its label. */
  const controlOf = (element: PageElement) => {
    const label = element.tagName.toUpperCase() === "LABEL" ? element : null;
    return label?.control ?? nearest(element, CONTROL) ?? element;
  };
  const identify = (
    control: PageElement,
    { path, heading }: ReturnType<typeof page>,
    selected: string,
  ): TargetIdentity => {
    const row = nearest(up(control), ROW);
    const href = control.tagName.toUpperCase() === "A" ? control.getAttribute("href") : null;
    return {
      label: labelOf(control),
      link: href && !/^\s*(?:#|javascript:)/i.test(href) ? href : "",
      item: { ...(row ? itemOf(row, "row ") : {}), ...itemOf(control, "") },
      within: row ? rowName(row, control) : "",
      selected,
      path,
      heading,
    };
  };

  const differs = (before: TargetIdentity, now: TargetIdentity): TargetChange | null => {
    for (const [name, value] of Object.entries(before.item)) {
      const next = now.item[name];
      if (next !== undefined && next !== value)
        return { what: "item", before: `${name}=${value}`, now: `${name}=${next}` };
    }
    // A link that still leads there is the same link, whatever its label counts.
    if (before.link && before.link === now.link) return null;
    const known = (a: string, b: string) => !BUSY.test(a) && !BUSY.test(b) && a !== b;
    for (const what of ["label", "within", "selected"] as const)
      if (known(before[what], now[what])) return { what, before: before[what], now: now[what] };
    // An address alone also changes when a draft is saved, and a heading when it is edited.
    return before.path !== now.path && known(before.heading, now.heading)
      ? { what: "heading", before: before.heading, now: now.heading }
      : null;
  };

  if (target === null) {
    const recorded: Recorded = new WeakMap();
    const { document } = globalThis as unknown as { document: PageRoot };
    const about = page(document);
    const visit = (root: PageRoot) => {
      for (const element of Array.from(root.querySelectorAll("*"))) {
        if (element.shadowRoot) visit(element.shadowRoot);
        if (element.matches(CONTROL)) recorded.set(element, identify(element, about, ""));
      }
    };
    visit(document);
    return recorded;
  }

  const element = target as PageElement;
  const control = controlOf(element);
  const document = element.ownerDocument;
  const read = () => identify(control, page(document), selectedIn(document, control));
  const now = read();
  const recorded = task.recorded?.get(control);
  // Agents choose a row, then act on it, so what is selected counts from when the action began.
  const identity =
    task.expected ??
    (recorded
      ? { ...recorded, selected: now.selected, path: now.path, heading: now.heading }
      : now);
  const events = new AbortController();
  const signal = AbortSignal.any([events.signal, AbortSignal.timeout(task.forMs ?? 1_000)]);
  let state: "waiting" | "sent" | "blocked" = "waiting";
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
  const check = (event: Event) => {
    if (!event.isTrusted || state === "sent" || !reaches(event)) return;
    if (state === "waiting") {
      change = differs(identity, read());
      state = change ? "blocked" : "sent";
      // What an action does to its own control, such as a toggle, is not a change under it.
      if (state === "sent") task.recorded?.delete(control);
    }
    if (state !== "blocked") return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const inputs =
    "pointerdown mousedown pointerup mouseup click dblclick auxclick contextmenu keydown keypress keyup beforeinput";
  for (const type of inputs.split(" "))
    document.defaultView?.addEventListener(type, check, { capture: true, signal });
  const changed = () => (state === "waiting" ? differs(identity, read()) : change);
  return {
    identity,
    changed,
    stop: () => {
      const result = { state, change: changed() };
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

type FrameRecords = Map<Frame, JSHandle<Recorded>>;
const records = new WeakMap<Page, FrameRecords>();

/** Reads what the page's controls stand for, just before the snapshot that shows them. */
export const recordTargets = async (page: Page) => {
  const frames: FrameRecords = new Map();
  for (const handle of records.get(page)?.values() ?? []) dispose(handle);
  records.set(page, frames);
  await Promise.all(
    page.frames().map((frame) =>
      answered(
        (async () => {
          const handle = (await frame.evaluateHandle(pageTargets, null)) as JSHandle;
          // A later snapshot reads the page again.
          if (records.get(page) === frames) frames.set(frame, handle as JSHandle<Recorded>);
          else dispose(handle);
        })(),
      ),
    ),
  );
};

/** One element's guard, for as long as an action works on it. */
export class TargetGuard {
  private readonly handle: JSHandle<Guard>;
  constructor(handle: JSHandle<Guard>) {
    this.handle = handle;
  }
  /** Throws if the target now stands for something else. */
  readonly check = async () => {
    const change = await answered(this.handle.evaluate((guard) => guard.changed()));
    if (change) throw new TargetChanged({ change });
  };
  readonly identity = () => answered(this.handle.evaluate((guard) => guard.identity));
  async [Symbol.asyncDispose]() {
    await this.stop();
  }
  /** Ends the guard. Throws if it kept the action's input from the target. */
  readonly end = async () => {
    const end = await this.stop();
    if (end?.state === "blocked") throw new TargetChanged({ change: end.change! });
  };
  private stopped: Promise<ReturnType<Guard["stop"]> | undefined> | undefined;
  readonly stop = () =>
    (this.stopped ??= answered(this.handle.evaluate((guard) => guard.stop())).finally(() =>
      dispose(this.handle),
    ));
}

/** Playwright found the element gone, and its call log says whether it had started on the input. */
const GONE = /Element is not attached to the DOM/;
const STARTED = /\bperforming [\w ]+ action\b/;

/** The target of one action, with what it stood for when the action began. */
export class HeldTarget {
  private readonly locator: Locator;
  /** The snapshot's records, for a target named by its ref. */
  private readonly records: FrameRecords | undefined;
  private expected: TargetIdentity | undefined;
  private constructor(
    locator: Locator,
    known: FrameRecords | undefined,
    expected: TargetIdentity | undefined,
  ) {
    this.locator = locator;
    this.records = known;
    this.expected = expected;
  }

  /**
   * Reads what `locator` stands for now, without waiting for it: a target the page has yet to
   * show is read once it does. `fromSnapshot` reads what its snapshot showed instead.
   */
  static async hold(page: Page, locator: Locator, fromSnapshot: boolean) {
    const known = fromSnapshot ? records.get(page) : undefined;
    const expected = await answered(
      (async () => {
        const elements = await locator.elementHandles();
        const [element] = elements;
        try {
          if (!element || elements.length !== 1) return undefined;
          const frame = known ? await element.ownerFrame() : null;
          const recorded = frame ? known?.get(frame) : undefined;
          const guard = await HeldTarget.guardOn(element, { recorded });
          const identity = await guard.identity();
          await guard.stop();
          return identity;
        } finally {
          for (const each of elements) dispose(each);
        }
      })(),
    );
    return new HeldTarget(locator, known, expected);
  }

  private static async guardOn(
    element: ElementHandle,
    task: Omit<PageTask, "recorded"> & { recorded?: JSHandle<Recorded> | undefined },
  ) {
    return new TargetGuard(
      (await element.evaluateHandle(
        pageTargets as (element: unknown, task: unknown) => Guard,
        task,
      )) as JSHandle<Guard>,
    );
  }

  /** Guards `element`, which this target resolved to. Throws if it already stands for another. */
  async guard(element: ElementHandle, timeoutMs: number) {
    const frame = this.records ? await answered(element.ownerFrame()) : undefined;
    const guard = await answered(
      HeldTarget.guardOn(element, {
        expected: this.expected,
        recorded: frame ? this.records?.get(frame) : undefined,
        forMs: Math.ceil(timeoutMs),
      }),
      timeoutMs,
    );
    if (!guard) return undefined;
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
    const elements = (await answered((async () => this.locator.elementHandles())())) ?? [];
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
    send: (element: ElementHandle, guard: TargetGuard | undefined) => Promise<A>,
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
          const end = await guard?.stop();
          if (end?.change && end.state !== "sent") throw new TargetChanged({ change: end.change });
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
        await guard?.end();
        return result;
      } finally {
        dispose(element);
      }
    }
  }
}
