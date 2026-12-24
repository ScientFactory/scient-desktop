/**
 * Chooses which parts of a page's accessibility tree an agent reads when it can't have them all:
 * what is in use or on screen, then what follows; for a query, the matching records. Whole records
 * keep a row's text beside its buttons.
 */

/** The bytes a snapshot's reply may take, and its page text at the least: McpHttpServer's limits. */
const REPLY_BYTES = 20_000;
const REPLY_TEXT_CHARS = 2_000;
const REPLY_NAME_CHARS = 2_048;
/** The longest address a reply's icon holds. */
const REPLY_ICON_CHARS = 4_096;
/** Kept for what a reply adds to the page itself: its tab, picture size and emptied logs. */
const REPLY_FIELDS_BYTES = 600;
/** How much of a cut tree what is off screen may fill; what is on screen may take all the room. */
const OFF_SCREEN_BYTES = 10_000;
const FOCUSED_TREE_BUDGET = 5_000;
const FOCUSED_TEXT_BUDGET = 2_000;
const MAX_TABLE_ROWS = 18;
/** The most lines a group may have to come with a match inside it. */
const MAX_GROUP_LINES = 8;
const MAX_WHOLE_LINE_CHARS = 800;
const EXCERPT_CHARS = 560;
/** The least of a field's value shown when there is no room for more. */
const MIN_FIELD_CHARS = 80;

const RECORD = /^(?:row|article|listitem)$/;
const TABLE = /^(?:table|grid|treegrid)$/;
const SITE_CHROME = /^(?:complementary|navigation|banner|contentinfo)$/;
const DIALOG = /^(?:dialog|alertdialog)$/;
const CONTROL =
  /^(?:button|link|textbox|combobox|listbox|checkbox|radio|switch|slider|spinbutton|searchbox|menuitem|tab)$/;
/** What a snapshot adds to a line, which is not the page's own text. */
const GENERATED = /\[(?:ref=[\w-]+|box=-?\d+,-?\d+,\d+,\d+)\]/g;

/** A tree line's role, name and state, with its ref: what an agent needs to use it. */
const BEFORE_VALUE = /^\s*- '?\w+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*(?:'?: )?/;

/** A line's size in the reply's JSON, where its quotes stand for the escaped line break. */
const lineBytes = (line: string) => Buffer.byteLength(JSON.stringify(line));

/** A page's address or title, no longer than a reply shows it. */
export const replyName = (name: string) => name.slice(0, REPLY_NAME_CHARS).toWellFormed();

/** What a snapshot's reply has room for beside the page's address and the text it always keeps. */
export const treeBudget = (page: {
  readonly url: string;
  readonly title: string;
  readonly visibleText: string;
}) =>
  REPLY_BYTES -
  REPLY_FIELDS_BYTES -
  lineBytes(page.url.slice(0, REPLY_ICON_CHARS)) -
  lineBytes(replyName(page.url)) -
  lineBytes(replyName(page.title)) -
  lineBytes(page.visibleText.slice(0, REPLY_TEXT_CHARS));

/** Cuts a line's value to `size` characters around a match. All that comes before it is kept. */
const cutValue = (line: string, match: number, size: number) => {
  const head = BEFORE_VALUE.exec(line)?.[0] ?? line.slice(0, 80);
  const start = Math.max(head.length, Math.min(match - 160, line.length - size));
  const value = line.slice(start, start + size).toWellFormed();
  return `${head}${start > head.length ? "…" : ""}${value}${start + size < line.length ? "…" : ""}`;
};

const excerpt = (line: string, match: number) =>
  line.length <= MAX_WHOLE_LINE_CHARS ? line : cutValue(line, match, EXCERPT_CHARS);

interface Node {
  readonly index: number;
  /** The node's subtree is every line from `index` up to this one. */
  end: number;
  readonly parent: Node | undefined;
  readonly role: string;
  readonly line: string;
  readonly matches: boolean;
  /** The record holding the node: its nearest row, list item or article, or else a card. */
  record: Node | undefined;
}

/** A node's line, a long value cut to `bytes` or as near as leaves some of it to read. */
const shorten = ({ line, role }: Node, bytes: number) => {
  const least = CONTROL.test(role) ? MIN_FIELD_CHARS : EXCERPT_CHARS;
  if (line.length <= (least === EXCERPT_CHARS ? MAX_WHOLE_LINE_CHARS : least)) return line;
  if (line.length <= bytes && lineBytes(line) <= bytes) return line;
  let size = Math.max(least, Math.floor(bytes));
  let short = cutValue(line, 0, size);
  while (size > least && lineBytes(short) > bytes) {
    size = Math.max(least, Math.floor(size * 0.8));
    short = cutValue(line, 0, size);
  }
  return short;
};

const closest = (node: Node | undefined, role: RegExp) => {
  let at = node;
  while (at && !role.test(at.role)) at = at.parent;
  return at;
};

const parse = (tree: string, needle?: string) => {
  const open: Array<{ readonly indent: number; readonly node: Node }> = [];
  const titled = new Set<Node>();
  const actionable = new Set<Node>();
  const sections = new Set<Node>();
  const lines = tree.split("\n");
  const nodes = lines.map((line, index) => {
    const indent = line.length - line.trimStart().length;
    while (open.length > 0 && open.at(-1)!.indent >= indent) open.pop()!.node.end = index;
    const parent = open.at(-1)?.node;
    // Playwright quotes a whole line whose name holds YAML syntax, such as "Step 1: Install".
    const role = /^\s*- '?(\w+)/.exec(line)?.[1] ?? "";
    // Blanked rather than removed, so the match keeps its place in the line.
    const match =
      needle === undefined
        ? -1
        : line
            .replace(GENERATED, (value) => " ".repeat(value.length))
            .toLowerCase()
            .indexOf(needle);
    const node: Node = {
      index,
      end: lines.length,
      parent,
      role,
      line: needle === undefined ? line : excerpt(line, match),
      matches: match >= 0,
      record: undefined,
    };
    open.push({ indent, node });
    // Many cards are only a generic wrapper around a title and an action.
    const wrapper = closest(parent, /^(?:generic|group)$/);
    if (wrapper) {
      if (role === "heading" || role === "img") titled.add(wrapper);
      else if (CONTROL.test(role) && role !== "link") actionable.add(wrapper);
      else if (RECORD.test(role) || TABLE.test(role) || SITE_CHROME.test(role) || role === "main")
        sections.add(wrapper);
    }
    return node;
  });
  for (const node of nodes) {
    const card = titled.has(node) && actionable.has(node) && !sections.has(node);
    const around = node.parent?.record;
    node.record = RECORD.test(node.role) || (card && !around) ? node : around;
  }
  return nodes;
};

/** Picks lines within a budget. A picked line brings its ancestors, each paid for once. */
class Selection {
  /** The picked nodes, each with its line as shown. */
  private readonly picked = new Map<Node, string>();
  private readonly nodes: ReadonlyArray<Node>;
  private readonly budget: number;
  /** The size of every line before each one, so a subtree's size is a subtraction. */
  private readonly sizeBefore = [0];
  private left: number;
  /** Lines still to come, with the bytes kept for each. */
  private readonly held = new Map<Node, number>();
  private heldBytes = 0;
  private hasRecord = false;

  constructor(nodes: ReadonlyArray<Node>, budget: number) {
    this.nodes = nodes;
    this.budget = budget;
    this.left = budget;
    for (const { line } of nodes) this.sizeBefore.push(this.sizeBefore.at(-1)! + lineBytes(line));
  }

  /** Whether a node's lines could never all be shown, such as an article holding the page. */
  oversized(node: Node) {
    return this.sizeBefore[node.end]! - this.sizeBefore[node.index]! > this.budget;
  }

  has(node: Node) {
    return this.picked.has(node);
  }

  get omitted() {
    return this.nodes.length - this.picked.size;
  }

  /** A node's line and its ancestors', without those already picked. */
  private missing(node: Node, end = node.index + 1) {
    const lines = this.nodes.slice(node.index, end).filter((line) => !this.picked.has(line));
    for (let at = node.parent; at && !this.picked.has(at); at = at.parent) lines.push(at);
    return lines;
  }

  /** Keeps up to half the budget for `nodes`, so nothing added before them can take their place. */
  hold(nodes: ReadonlyArray<Node>) {
    for (const node of nodes) {
      const costs = this.missing(node)
        .filter((line) => !this.held.has(line))
        .map((line) => [line, lineBytes(shorten(line, 0))] as const);
      const bytes = costs.reduce((sum, [, cost]) => sum + cost, this.heldBytes);
      if (bytes > this.budget / 2) continue;
      for (const [line, cost] of costs) this.held.set(line, cost);
      this.heldBytes = bytes;
    }
  }

  /**
   * Adds the lines from `node` up to `end` if they all fit and leave `reserve`. A long value, such
   * as a text field's, is shortened to half the room so the field and what is around it still show.
   */
  add(node: Node, { end = node.index + 1, reserve = 0 } = {}) {
    const lines = this.missing(node, end);
    const held = lines.reduce((sum, line) => sum + (this.held.get(line) ?? 0), 0);
    const room = this.left - reserve - (this.heldBytes - held);
    for (const most of [Math.max(room / 2, MAX_WHOLE_LINE_CHARS), 0]) {
      const shown = lines.map((line) => [line, shorten(line, most)] as const);
      const cost = shown.reduce((sum, [, line]) => sum + lineBytes(line), 0);
      if (cost > room) continue;
      for (const [line, text] of shown) {
        this.picked.set(line, text);
        this.held.delete(line);
      }
      this.heldBytes -= held;
      this.left -= cost;
      return true;
    }
    return false;
  }

  /**
   * Adds a whole record, or skips it. The first, or one no budget could hold, such as an article
   * holding the page, is added in part: the lines each of `parts` picks, in turn.
   */
  addRecord(record: Node, parts: ReadonlyArray<(node: Node) => boolean>) {
    const whole = this.add(record, { end: record.end });
    const first = !this.hasRecord;
    this.hasRecord = true;
    if (whole) return true;
    if (!first && !this.oversized(record)) return false;
    const inside = this.nodes.slice(record.index, record.end);
    for (const part of parts) for (const node of inside) if (part(node)) this.add(node);
    return this.picked.has(record);
  }

  /** What the page is asking of its user now: the focus, an open dialog, and its messages. */
  addCurrent(reserve = 0) {
    // Playwright also marks the document active, whose children are the whole page.
    const active = this.nodes.filter((node) => node.line.includes("[active]"));
    for (const node of active) this.add(node, { reserve });
    // Controls before options and prose, so neither crowds out Save or Cancel.
    for (const node of this.nodes)
      if (CONTROL.test(node.role) && closest(node, DIALOG)) this.add(node, { reserve });
    // A long list of options leaves room for the controls around it.
    const forRest = Math.max(reserve, this.left / 2);
    for (const node of active) {
      if (!CONTROL.test(node.role)) continue;
      for (const option of this.nodes.slice(node.index, node.end))
        this.add(option, { reserve: forRest });
    }
    for (const node of this.nodes) if (closest(node, DIALOG)) this.add(node, { reserve });
    const forStatus = Math.max(reserve, this.left - 900);
    for (const node of this.nodes)
      if (closest(node, /^(?:status|alert)$/)) this.add(node, { reserve: forStatus });
  }

  render() {
    return this.nodes.flatMap((node) => this.picked.get(node) ?? []);
  }
}

const isMatch = (node: Node) => node.matches;
const isUseful = (node: Node) => node.role === "heading" || CONTROL.test(node.role);
/** The lines a test picks, with the headings and controls among them first. */
const usefulFirst = (test: (node: Node) => boolean) => [
  (node: Node) => test(node) && isUseful(node),
  test,
];
const MATCH_FIRST = [...usefulFirst(isMatch), isUseful, () => true];

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly bottom: number;
}

const overlap = (a: Rect, b: Rect): Rect => ({
  x: Math.max(a.x, b.x),
  y: Math.max(a.y, b.y),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

const headingLevel = (node: Node) => Number(/\[level=(\d)\]/.exec(node.line)?.[1] ?? 6);

/** Adds what a heading introduces, up to the next heading of its level. */
const addSection = (selection: Selection, nodes: ReadonlyArray<Node>, heading: Node) => {
  for (const node of nodes.slice(heading.end, heading.parent?.end)) {
    if (node.role === "heading" && headingLevel(node) <= headingLevel(heading)) return true;
    if (!closest(node, SITE_CHROME) && !selection.add(node)) return false;
  }
  return true;
};

/** Adds a table's header rows, then the rows that match, then the first others. */
const addTable = (selection: Selection, nodes: ReadonlyArray<Node>, table: Node) => {
  const rows = nodes
    .slice(table.index, table.end)
    .filter((node) => node.role === "row" && closest(node.parent, TABLE) === table);
  const inside = (row: Node) => nodes.slice(row.index, row.end);
  const isHeader = (row: Node) => inside(row).some((node) => node.role === "columnheader");
  const headers = rows.filter(isHeader);
  const data = rows.filter((row) => !headers.includes(row));
  const found = data.filter((row) => inside(row).some(isMatch));
  const chosen = [...new Set([...found, ...data])].slice(0, MAX_TABLE_ROWS);
  selection.add(table);
  const added = [...headers, ...chosen].every((row) => selection.addRecord(row, MATCH_FIRST));
  return added && chosen.length === data.length;
};

/** Adds a match with what is beside it: a label alone says nothing without its value. */
const addMatch = (selection: Selection, nodes: ReadonlyArray<Node>, node: Node) => {
  let group = node;
  while (group.parent && group.parent.end - group.parent.index <= MAX_GROUP_LINES)
    group = group.parent;
  const next = nodes[group.end];
  const end = next?.role === "definition" ? next.end : group.end;
  // What is beside a match may be long; the match itself still shows.
  if (!selection.add(group, { end })) selection.add(node);
};

const matchingText = (text: string, needle: string) => {
  const kept: Array<string> = [];
  let left = FOCUSED_TEXT_BUDGET;
  for (const line of text.split("\n")) {
    const match = line.toLowerCase().indexOf(needle);
    if (match < 0) continue;
    const short = excerpt(line, match);
    left -= lineBytes(short);
    if (left < 0) return [...kept, "... more matching text omitted ..."].join("\n");
    kept.push(short);
  }
  return kept.join("\n");
};

/**
 * The parts of a page about `query`, wherever they are on it: matching records whole, a matching
 * heading's section, and a matching table's rows.
 */
export const focusSnapshot = (tree: string, text: string, query: string) => {
  const needle = query.replace(/\s+/g, " ").toLowerCase();
  const nodes = parse(tree, needle);
  const found = nodes.filter(isMatch);
  const selection = new Selection(nodes, FOCUSED_TREE_BUDGET);
  selection.addCurrent(FOCUSED_TREE_BUDGET / 2);

  const current = new Set(found.filter((node) => selection.has(node)));
  let complete = true;
  // A long article can hold every match; it is worth adding once.
  const added = new Set<Node>();
  for (const node of found) {
    const table = TABLE.test(node.role)
      ? node
      : closest(node, /^columnheader$/) && closest(node, TABLE);
    const heading = closest(node, /^heading$/);
    // What came with an earlier match is done; what is only in use still needs what is around it.
    if (selection.has(node) && !current.has(node) && !heading) continue;
    const whole = table || node.record;
    if (!whole) addMatch(selection, nodes, node);
    else if (!added.has(whole)) {
      added.add(whole);
      if (table) complete = addTable(selection, nodes, table) && complete;
      else selection.addRecord(whole, MATCH_FIRST);
    }
    if (heading && !closest(heading, SITE_CHROME))
      complete = addSection(selection, nodes, heading) && complete;
  }
  const shown = found.filter((node) => selection.has(node)).length;
  return {
    matches: found.length,
    accessibilityTree: [
      `... ${found.length} matching tree lines, ${shown} shown, ${selection.omitted} tree lines omitted ...`,
      ...selection.render(),
      ...(complete
        ? []
        : ["... more follows; query a phrase or row value from it, or use preview_evaluate ..."]),
    ].join("\n"),
    visibleText: matchingText(text, needle),
  };
};

/**
 * A page's tree, whole if `budget` holds it. A larger one is cut to what is in use, then what is
 * on screen, then what follows it on the page, for as long as there is room.
 */
export const selectSnapshotTree = (
  tree: string,
  screen: { readonly width: number; readonly height: number },
  budget: number,
) => {
  if (lineBytes(tree) <= budget) return tree;
  const nodes = parse(tree);
  const notice = (count: number) =>
    `... ${count} tree lines omitted; preview_snapshot with query finds rows, links or text anywhere on the page ...`;
  const selection = new Selection(nodes, budget - lineBytes(notice(nodes.length)));

  const onScreen = new Map<Node, boolean>();
  /** The part of the screen each frame shows, and where its own measure starts. */
  const frames = new Map<Node | undefined, { x: number; y: number; view: Rect }>();
  frames.set(undefined, {
    x: 0,
    y: 0,
    view: { x: 0, y: 0, right: screen.width, bottom: screen.height },
  });
  const content = new Set<Node>();
  const navigation = new Set<Node>();
  let below = 0;
  /** What a line is shown with: its record, or its link's text and address. */
  const unitOf = (node: Node) => node.record ?? closest(node, /^link$/) ?? node;
  // A wrapper comes with its children. A line without a box may still say something useful.
  const isWrapper = (node: Node) => node.end > node.index + 1 && !isUseful(node) && !node.record;
  for (const node of nodes) {
    const box = /\[box=(-?\d+),(-?\d+),(\d+),(\d+)\]/.exec(node.line)?.slice(1).map(Number);
    let seen = node.parent && onScreen.get(node.parent);
    if (box) {
      const [left, top, width, height] = box as [number, number, number, number];
      const frame = frames.get(closest(node.parent, /^iframe$/))!;
      const x = frame.x + left;
      const y = frame.y + top;
      const view = overlap({ x, y, right: x + width, bottom: y + height }, frame.view);
      seen = view.x < view.right && view.y < view.bottom;
      if (node.role === "iframe") frames.set(node, { x, y, view });
    }
    if (seen !== undefined) onScreen.set(node, seen);
    if (!seen || isWrapper(node)) continue;
    const unit = unitOf(node);
    const isContent = !closest(unit, SITE_CHROME);
    (isContent ? content : navigation).add(unit);
    if (isContent) below = node.index + 1;
  }
  // Whatever else is shown, the controls on screen are, a dialog's and the content's first.
  const controls = nodes.filter((node) => onScreen.get(node) && CONTROL.test(node.role));
  const priority = (node: Node) => (closest(node, DIALOG) ? 0 : closest(node, SITE_CHROME) ? 2 : 1);
  selection.hold(controls.toSorted((a, b) => priority(a) - priority(b)));
  selection.addCurrent();

  const seenFirst = usefulFirst((node) => onScreen.get(node) === true);
  for (const unit of [...content, ...navigation]) {
    if (unit.record) selection.addRecord(unit, seenFirst);
    else selection.add(unit, unit.role === "link" ? { end: unit.end } : {});
  }
  for (const control of controls) selection.add(control);

  // The rest of the page in reading order from the screen, its menus last.
  const kept = Math.max(0, budget - OFF_SCREEN_BYTES);
  const rest = [...nodes.slice(below), ...nodes.slice(0, below)];
  const tried = new Set<Node>();
  for (const chrome of [false, true])
    for (const node of rest) {
      if (selection.has(node) || isWrapper(node)) continue;
      if ((closest(node, SITE_CHROME) !== undefined) !== chrome) continue;
      const unit = unitOf(node);
      if (selection.oversized(unit)) selection.add(node, { reserve: kept });
      else if (!tried.has(unit)) selection.add(unit, { end: unit.end, reserve: kept });
      tried.add(unit);
    }
  return [notice(selection.omitted), ...selection.render()].join("\n");
};

/**
 * Names the collapsed sections holding text a query didn't find, which the tree leaves out.
 * Serialized into the page, so it must not reference module scope.
 */
export const collapsedSections = (query: string) => {
  interface Element {
    readonly textContent: string;
    readonly innerText: string;
    readonly parentElement: Element | null;
    getAttribute(name: string): string | null;
    checkVisibility(): boolean;
  }
  const { document } = globalThis as unknown as {
    document: {
      querySelectorAll(selector: string): Iterable<Element>;
      getElementById(id: string): Element | null;
    };
  };
  const plain = (text: string) => text.replace(/\s+/g, " ").trim();
  const needle = plain(query).toLowerCase();
  const holds = (element: Element | null) =>
    element !== null && plain(element.textContent).toLowerCase().includes(needle);
  const names: Array<string> = [];
  for (const toggle of document.querySelectorAll(
    'details:not([open]) > summary, [aria-expanded="false"][aria-controls]',
  )) {
    const id = toggle.getAttribute("aria-controls");
    const section = id ? document.getElementById(id) : toggle.parentElement;
    if (!toggle.checkVisibility() || !holds(section)) continue;
    const name = plain(toggle.innerText || (toggle.getAttribute("aria-label") ?? ""));
    if (name) names.push(name);
  }
  return names.slice(0, 3);
};
