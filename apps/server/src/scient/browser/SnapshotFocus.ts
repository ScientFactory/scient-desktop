/**
 * Chooses which parts of a page's accessibility tree an agent reads: on a large page, what is on
 * screen or in use; for a query, the matching records. Whole records keep their refs usable.
 */

/** Encoded bytes a tree may take. */
const TREE_BUDGET = 7_000;
const FOCUSED_TREE_BUDGET = 5_000;
const FOCUSED_TEXT_BUDGET = 2_000;
const MAX_TABLE_ROWS = 18;
/** The most lines a group may have to come with a match inside it. */
const MAX_GROUP_LINES = 8;

const RECORD = /^(?:row|article|listitem)$/;
const TABLE = /^(?:table|grid|treegrid)$/;
const SITE_CHROME = /^(?:complementary|navigation|banner|contentinfo)$/;
const DIALOG = /^(?:dialog|alertdialog)$/;
const CONTROL =
  /^(?:button|link|textbox|combobox|listbox|checkbox|radio|switch|slider|spinbutton|searchbox|menuitem|tab)$/;
const REF = /\[ref=(?:f\d+)?e\d+\]/g;
/** What Playwright adds to a line, which is not the page's own text. */
const GENERATED = /\[(?:ref=(?:f\d+)?e\d+|box=-?\d+,-?\d+,\d+,\d+)\]/g;

/** A line's size in the reply's JSON. Publishing a ref adds the snapshot's name to it. */
const lineBytes = (line: string) =>
  Buffer.byteLength(JSON.stringify(line)) + 24 * (line.match(REF)?.length ?? 0);

/** Shortens a long line around a match, keeping the role at its start and the ref at its end. */
const excerpt = (line: string, match: number) => {
  if (line.length <= 800) return line;
  const start = Math.max(80, Math.min(match - 160, line.length - 680));
  const cut = start > 80 ? "…" : "";
  return `${line.slice(0, 80)}${cut}${line.slice(start, start + 560)}…${line.slice(-120)}`;
};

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
  private readonly picked = new Set<Node>();
  private readonly nodes: ReadonlyArray<Node>;
  private readonly budget: number;
  private left: number;
  private hasRecord = false;

  constructor(nodes: ReadonlyArray<Node>, budget: number) {
    this.nodes = nodes;
    this.budget = budget;
    this.left = budget;
  }

  has(node: Node) {
    return this.picked.has(node);
  }

  get omitted() {
    return this.nodes.length - this.picked.size;
  }

  /** Adds the lines from `node` up to `end` if they all fit and leave `reserve`. */
  add(node: Node, { end = node.index + 1, reserve = 0 } = {}) {
    const lines = this.nodes.slice(node.index, end).filter((line) => !this.picked.has(line));
    for (let at = node.parent; at && !this.picked.has(at); at = at.parent) lines.push(at);
    const cost = lines.reduce((sum, { line }) => sum + lineBytes(line), 0);
    if (cost > this.left - reserve) return false;
    for (const line of lines) this.picked.add(line);
    this.left -= cost;
    return true;
  }

  /**
   * Adds a whole record, or skips it. The first, or one no budget could hold, such as an article
   * holding the page, is added in part: the lines each of `parts` picks, in turn.
   */
  addRecord(record: Node, parts: ReadonlyArray<(node: Node) => boolean>, reserve = 0) {
    const whole = this.add(record, { end: record.end, reserve });
    const first = !this.hasRecord;
    this.hasRecord = true;
    if (whole) return true;
    const inside = this.nodes.slice(record.index, record.end);
    if (!first && inside.reduce((sum, { line }) => sum + lineBytes(line), 0) <= this.budget)
      return false;
    for (const part of parts)
      for (const node of inside) if (part(node)) this.add(node, { reserve });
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
    for (const node of active) {
      if (!CONTROL.test(node.role)) continue;
      for (const option of this.nodes.slice(node.index, node.end)) this.add(option, { reserve });
    }
    for (const node of this.nodes) if (closest(node, DIALOG)) this.add(node, { reserve });
    const forStatus = Math.max(reserve, this.left - 900);
    for (const node of this.nodes)
      if (closest(node, /^(?:status|alert)$/)) this.add(node, { reserve: forStatus });
  }

  render() {
    return this.nodes.filter((node) => this.picked.has(node)).map((node) => node.line);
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

  let complete = true;
  // A long article can hold every match; it is worth adding once.
  const added = new Set<Node>();
  for (const node of found) {
    const table = TABLE.test(node.role)
      ? node
      : closest(node, /^columnheader$/) && closest(node, TABLE);
    const heading = closest(node, /^heading$/);
    if (selection.has(node) && !heading) continue;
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

/** A large page's tree cut to what is on screen or in use, in whole records. */
export const selectSnapshotTree = (tree: string, width: number, height: number) => {
  const size = tree.split("\n").reduce((sum, line) => sum + lineBytes(line), 0);
  if (size <= TREE_BUDGET) return tree;
  const nodes = parse(tree);
  const notice = (count: number) =>
    `... ${count} tree lines omitted; preview_snapshot with query finds rows, links or text anywhere on the page ...`;
  const selection = new Selection(nodes, TREE_BUDGET - lineBytes(notice(nodes.length)));
  selection.addCurrent();

  const onScreen = new Map<Node, boolean>();
  const content = new Set<Node>();
  const navigation = new Set<Node>();
  for (const node of nodes) {
    const box = /\[box=(-?\d+),(-?\d+),(\d+),(\d+)\]/.exec(node.line)?.slice(1).map(Number);
    let seen = node.parent && onScreen.get(node.parent);
    // A box inside a frame is measured from the frame, whose own box says whether it shows.
    if (box && !closest(node.parent, /^iframe$/)) {
      const [x, y, w, h] = box as [number, number, number, number];
      seen = w > 0 && h > 0 && x < width && y < height && x + w > 0 && y + h > 0;
    }
    if (seen !== undefined) onScreen.set(node, seen);
    // A wrapper comes with its children. A line without a box may still say something useful.
    if (seen === false || (seen === undefined && node.end > node.index + 1)) continue;
    const unit = node.record ?? closest(node, /^link$/) ?? node;
    (closest(unit, SITE_CHROME) ? navigation : content).add(unit);
  }
  const seenFirst = usefulFirst((node) => onScreen.get(node) === true);
  const publish = (unit: Node, reserve = 0) =>
    unit.record
      ? selection.addRecord(unit, seenFirst, reserve)
      : selection.add(unit, { reserve, ...(unit.role === "link" ? { end: unit.end } : {}) });
  // Content first, holding back enough to keep some navigation reachable.
  const reserve = navigation.size > 0 ? 500 : 0;
  const deferred = [...content].filter((unit) => !publish(unit, reserve));
  for (const unit of navigation) publish(unit);
  for (const unit of deferred) publish(unit);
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
