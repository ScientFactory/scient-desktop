/**
 * Chooses which parts of a page's accessibility tree an agent reads when it can't have them all:
 * what is in use or on screen, then what follows; for a query, the matching records. Whole records
 * keep a row's text beside its buttons.
 */

import type { PreviewAutomationSnapshot } from "@t3tools/contracts/previewAutomation";
import { graphemePrefix } from "@t3tools/shared/graphemes";

/** The bytes a snapshot's reply may take, and its page text at the least: McpHttpServer's limits. */
const REPLY_BYTES = 20_000;
const REPLY_TEXT_CHARS = 2_000;
const REPLY_NAME_CHARS = 2_048;
/** How much of a cut tree what is off screen may fill; what is on screen may take all the room. */
const OFF_SCREEN_BYTES = 10_000;
const FOCUSED_TREE_BUDGET = 5_000;
const FOCUSED_TEXT_BUDGET = 2_000;
const MAX_TABLE_ROWS = 18;
/** The most of a tree a reply takes. */
const REPLY_TREE_CHARS = 20_000;
/** What a reply says of the text and logs it left out, which its own limit doesn't count. */
const OMITTED_FIELDS_BYTES = 300;
/** The most lines a group may have to come with a match inside it. */
const MAX_GROUP_LINES = 8;
const MAX_WHOLE_LINE_CHARS = 800;
const EXCERPT_CHARS = 560;
/** The least of a field's value shown when there is no room for more. */
const MIN_FIELD_CHARS = 80;
/** How far off screen a box may be while its text, running past it, still shows. */
const OVERFLOW_PX = 100;

const RECORD = /^(?:row|article|listitem)$/;
const TABLE = /^(?:table|grid|treegrid)$/;
const SITE_CHROME = /^(?:complementary|navigation|banner|contentinfo)$/;
const DIALOG = /^(?:dialog|alertdialog)$/;
const CONTROL =
  /^(?:button|link|textbox|combobox|listbox|checkbox|radio|switch|slider|spinbutton|searchbox|menuitem|menuitemcheckbox|menuitemradio|treeitem|tab)$/;
/** What a snapshot adds to a line, which is not the page's own text. */
const GENERATED = /\[(?:ref=[\w-]+|box=-?\d+,-?\d+,\d+,\d+)\]/g;

/** A tree line's role, name and state, with its ref: what an agent needs to use it. */
const BEFORE_VALUE = /^\s*- '?\w+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*(?:'?: )?/;

/** The size of something in a reply's JSON. A line's quotes stand for its escaped line break. */
export const replyBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Cuts a text as McpHttpServer does, to the byte. */
const cutText = (text: string, most: number) =>
  text.length <= most ? text : `${graphemePrefix(text, most)}…`;

/** A page's address or title as a reply shows it. */
export const replyName = (name: string) => cutText(name, REPLY_NAME_CHARS);

/**
 * The room a reply has for a page's tree: beside its other fields as the reply shows them, with
 * their logs emptied and the text it always keeps, and beside `otherBytes`.
 */
export const treeBudget = (
  page: Pick<PreviewAutomationSnapshot, "url" | "title" | "visibleText"> & {
    readonly [field: string]: unknown;
  },
  otherBytes = 0,
) => {
  const fields = replyBytes({
    ...page,
    url: replyName(page.url),
    title: replyName(page.title),
    visibleText: cutText(page.visibleText, REPLY_TEXT_CHARS),
    accessibilityTree: "",
    consoleEntries: [],
    networkEntries: [],
    actionTimeline: [],
  });
  // The empty tree's quotes are the tree's own.
  return REPLY_BYTES - otherBytes - (fields - replyBytes(""));
};

/**
 * Whether a reply has so little room, beside a very long title and address, that McpHttpServer
 * gives up more of the page's text before it cuts the tree's start.
 */
export const isCramped = (tree: string, budget: number) =>
  replyBytes(cutText(tree, REPLY_TEXT_CHARS)) > budget;

/** The lines McpHttpServer would show of a tree, halving it until it fits. */
const plainCut = (tree: string, budget: number) => {
  let chars = Math.min(tree.length, REPLY_TREE_CHARS);
  while (chars > 0 && replyBytes(cutText(tree, chars)) > budget) {
    const half = Math.floor(chars / 2);
    chars = chars > REPLY_TEXT_CHARS ? Math.max(REPLY_TEXT_CHARS, half) : half;
  }
  return cutText(tree, chars).split("\n");
};

/** Cuts a line's value to `size` characters around a match. All that comes before it is kept. */
const cutValue = (line: string, match: Match, size: number) => {
  const head = BEFORE_VALUE.exec(line)?.[0] ?? line.slice(0, 80);
  const most = Math.max(size, match.length + 40);
  const before = Math.min(160, Math.floor((most - match.length) / 2));
  const start = Math.max(head.length, Math.min(match.at - before, line.length - most));
  const value = line.slice(start, start + most).toWellFormed();
  return `${head}${start > head.length ? "…" : ""}${value}${start + most < line.length ? "…" : ""}`;
};

/** Where a query is in a line, `at` -1 if it isn't. */
interface Match {
  readonly at: number;
  readonly length: number;
}
const NO_MATCH: Match = { at: -1, length: 0 };

/** Finds a query in a line's own text. */
const findIn = (line: string, needle: string): Match => {
  const at = line
    // Blanked rather than removed, so the match keeps its place in the line.
    .replace(GENERATED, (value) => " ".repeat(value.length))
    .toLowerCase()
    .indexOf(needle);
  return at < 0 ? NO_MATCH : { at, length: needle.length };
};

const excerpt = (line: string, match: Match) =>
  line.length <= MAX_WHOLE_LINE_CHARS ? line : cutValue(line, match, EXCERPT_CHARS);

interface Node {
  readonly index: number;
  /** The node's subtree is every line from `index` up to this one. */
  end: number;
  readonly parent: Node | undefined;
  readonly role: string;
  line: string;
  readonly match: Match;
  /** The record holding the node: its nearest row, list item or article, or else a card. */
  record: Node | undefined;
}

/** A node's line, a long value cut to `bytes` or as near as leaves some of it to read. */
const shorten = ({ line, role, match }: Node, bytes: number) => {
  const least = CONTROL.test(role) ? MIN_FIELD_CHARS : EXCERPT_CHARS;
  if (line.length <= (least === EXCERPT_CHARS ? MAX_WHOLE_LINE_CHARS : least)) return line;
  if (line.length <= bytes && replyBytes(line) <= bytes) return line;
  let size = Math.max(least, Math.floor(bytes));
  let short = cutValue(line, match, size);
  while (size > least && replyBytes(short) > bytes) {
    size = Math.max(least, Math.floor(size * 0.8));
    short = cutValue(line, match, size);
  }
  // The mark of a cut can take more than was cut.
  return replyBytes(short) < replyBytes(line) ? short : line;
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
    const shown = needle === undefined ? line : excerpt(line, findIn(line, needle));
    const node: Node = {
      index,
      end: lines.length,
      parent,
      role,
      line: shown,
      match: needle === undefined ? NO_MATCH : findIn(shown, needle),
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
  /** Left for what comes with the lines. Only held ones may use it. */
  private readonly spare: number;
  /** The size of every line before each one, so a subtree's size is a subtraction. */
  private readonly sizeBefore = [0];
  left: number;
  /** Lines still to come, with the bytes kept for each. */
  private readonly held = new Map<Node, number>();
  private heldBytes = 0;
  private hasRecord = false;

  constructor(nodes: ReadonlyArray<Node>, budget: number, spare = 0) {
    this.nodes = nodes;
    this.budget = budget;
    this.spare = spare;
    this.left = budget;
    for (const { line } of nodes) this.sizeBefore.push(this.sizeBefore.at(-1)! + replyBytes(line));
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

  /**
   * Keeps room for `nodes`, up to a `share` of all, whatever is added before them. Whether there
   * was room for every one.
   */
  hold(nodes: ReadonlyArray<Node>, share: number) {
    let all = true;
    for (const node of nodes) {
      const costs = this.missing(node)
        .filter((line) => !this.held.has(line))
        .map((line) => [line, replyBytes(shorten(line, 0))] as const);
      const bytes = costs.reduce((sum, [, cost]) => sum + cost, this.heldBytes);
      if (bytes > this.budget * share) {
        all = false;
        continue;
      }
      for (const [line, cost] of costs) this.held.set(line, cost);
      this.heldBytes = bytes;
    }
    return all;
  }

  addHeld() {
    for (const node of this.held.keys()) this.add(node);
  }

  /**
   * Adds the lines from `node` up to `end` if they all fit and leave `reserve`. A long value, such
   * as a text field's, is shortened to half the room so the field and what is around it still show.
   */
  add(node: Node, { end = node.index + 1, reserve = 0 } = {}) {
    const lines = this.missing(node, end);
    const held = lines.reduce((sum, line) => sum + (this.held.get(line) ?? 0), 0);
    const spare = lines.every((line) => this.held.has(line)) ? 0 : this.spare;
    const room = this.left - Math.max(reserve, spare) - (this.heldBytes - held);
    for (const most of [Math.max(room / 2, MAX_WHOLE_LINE_CHARS), 0]) {
      const shown = lines.map((line) => [line, shorten(line, most)] as const);
      const cost = shown.reduce((sum, [, line]) => sum + replyBytes(line), 0);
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

const isMatch = (node: Node) => node.match.at >= 0;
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
    const at = line.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    const short = excerpt(line, { at, length: needle.length });
    left -= replyBytes(short);
    if (left < 0) return [...kept, "... more matching text omitted ..."].join("\n");
    kept.push(short);
  }
  return kept.join("\n");
};

/**
 * The parts of a page about `query`, wherever they are on it: matching records whole, a matching
 * heading's section, and a matching table's rows.
 */
export const focusSnapshot = (tree: string, text: string, query: string, room = Infinity) => {
  const needle = query.replace(/\s+/g, " ").toLowerCase();
  const nodes = parse(tree, needle);
  const found = nodes.filter(isMatch);
  const budget = Math.min(FOCUSED_TREE_BUDGET, room);
  const selection = new Selection(nodes, budget);
  selection.addCurrent(budget / 2);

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
  if (replyBytes(tree) <= budget) return tree;
  const nodes = parse(tree);
  const notice = (count: number) =>
    `... ${count} tree lines omitted; preview_snapshot with query finds rows, links or text anywhere on the page ...`;
  const selection = new Selection(
    nodes,
    budget,
    replyBytes(notice(nodes.length)) + OMITTED_FIELDS_BYTES,
  );

  const onScreen = new Map<Node, boolean>();
  /** Lines whose box doesn't say whether they show. */
  const unplaced = new Set<Node>();
  const content = new Set<Node>();
  const navigation = new Set<Node>();
  let below = 0;
  let aboveSeen = true;
  /** What a line is shown with: its record, or its link's text and address. */
  const unitOf = (node: Node) => node.record ?? closest(node, /^link$/) ?? node;
  /** Whether an option is in a closed list, which shows only the selected one. */
  const isHidden = (option: Node) => {
    const list = closest(option, /^combobox$/);
    return list && !list.line.includes(" [expanded]") && !option.line.includes(" [selected]");
  };
  // A wrapper comes with its children. A line without a box may still say something useful.
  const isWrapper = (node: Node) => node.end > node.index + 1 && !isUseful(node) && !node.record;
  for (const node of nodes) {
    const box = /\[box=(-?\d+),(-?\d+),(\d+),(\d+)\]/.exec(node.line)?.slice(1).map(Number);
    // A line without a place of its own shows where what holds it does, or what is above it.
    let seen: boolean = node.parent ? onScreen.get(node.parent)! : aboveSeen;
    const [x, y, w, h] = (box ?? [0, 0, 0, 0]) as [number, number, number, number];
    if (w > 0 && h > 0) {
      // A frame's boxes are measured inside it, so what it holds shows if the frame does.
      const frame = closest(node.parent, /^iframe$/);
      // Boxes are in whole pixels, so one on the edge may show in part.
      const within = (px: number) =>
        x <= screen.width + px && y <= screen.height + px && x + w >= -px && y + h >= -px;
      seen = frame ? onScreen.get(frame)! : within(0);
      if (!frame && !seen && within(OVERFLOW_PX)) unplaced.add(node);
    } else if (box && node.role === "option" && isHidden(node)) {
      seen = false;
    } else if (box || (node.parent && unplaced.has(node.parent))) {
      // An empty box, such as a `display: contents` link's, doesn't say where its content is.
      unplaced.add(node);
    }
    if (!node.parent) aboveSeen = seen;
    onScreen.set(node, seen);
    if (!seen || isWrapper(node)) continue;
    const unit = unitOf(node);
    const isContent = !closest(unit, SITE_CHROME);
    (isContent ? content : navigation).add(unit);
    if (isContent) below = node.index + 1;
  }
  // Whatever of the screen a plain cut would show is shown, so choosing lines only adds to it.
  // Then controls on screen, with what is selected: a dialog's, the page's and its menus'.
  const controls = nodes.filter(
    (node) => onScreen.get(node) && (CONTROL.test(node.role) || node.line.includes(" [selected]")),
  );
  const lines = plainCut(tree, budget);
  const cut = nodes.slice(0, lines.length);
  if (
    !selection.hold(
      cut.filter((node) => onScreen.get(node) || unplaced.has(node)),
      1,
    )
  ) {
    // The cut ends within a line, which has no room but for what the cut shows of it.
    const last = cut.at(-1)!;
    last.line = lines.at(-1)!;
    selection.hold([last], 1);
  }
  selection.hold(
    controls.filter((node) => closest(node, DIALOG)),
    3 / 4,
  );
  selection.hold(
    controls.filter((node) => !closest(node, SITE_CHROME)),
    1 / 2,
  );
  selection.hold(controls, 1 / 2);
  selection.addCurrent();

  const seenFirst = usefulFirst((node) => onScreen.get(node)!);
  for (const unit of [...content, ...navigation]) {
    if (unit.record) selection.addRecord(unit, seenFirst);
    else selection.add(unit, unit.role === "link" ? { end: unit.end } : {});
  }
  selection.addHeld();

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
  const shown = selection.render();
  const first = notice(selection.omitted);
  // With no room for any line, the notice still says there is more to read.
  const fits = shown.length === 0 || replyBytes(first) <= selection.left;
  return (fits ? [first, ...shown] : shown).join("\n");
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
