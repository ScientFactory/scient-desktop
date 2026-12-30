import type { FormulaUses } from "./formulas.ts";
import { type CellBox, cellName } from "./refs.ts";

export interface FormulaNode {
  readonly sheet: number;
  /** The cells the formula fills: one, or all of an array formula's. */
  readonly box: CellBox;
  readonly uses: FormulaUses;
}

export interface SheetBox {
  readonly sheet: number;
  readonly box: CellBox;
}

/** Formulas that use the same cells. */
interface Use {
  readonly box: CellBox;
  readonly nodes: FormulaNode[];
}

const blockRows = 64;
const mostBlocks = 16;
const mostColumns = 64;

export function nodeKey({ sheet, box }: SheetBox): string {
  return `${sheet}!${cellName({ row: box.top, col: box.left })}`;
}

/** Finds the formulas whose result can follow from a change to some cells, through any number of other formulas. */
export class Dependents {
  private readonly uses = new Map<string, Use>();
  /** Each use by sheet, column and rows, so that finding what uses a cell looks at a few of them. */
  private readonly near = new Map<string, Use[]>();
  private readonly tall = new Map<string, Use[]>();
  private readonly wide = new Map<number, Use[]>();
  private readonly unknown: FormulaNode[] = [];

  constructor(nodes: Iterable<FormulaNode>, sheetNames: readonly string[]) {
    const sheets = new Map(sheetNames.map((name, index) => [name.toLowerCase(), index]));
    for (const node of nodes) {
      if (node.uses.unknown) this.unknown.push(node);
      for (const { sheet: name, last, box } of node.uses.cells) {
        const from = name === undefined ? node.sheet : sheets.get(name.toLowerCase());
        const to = last === undefined ? from : sheets.get(last.toLowerCase());
        if (from === undefined || to === undefined) continue;
        for (let sheet = Math.min(from, to); sheet <= Math.max(from, to); sheet++)
          this.add(sheet, box, node);
      }
    }
  }

  /** `known` leaves out the formulas that use cells their text does not name. */
  reached(
    starts: readonly SheetBox[],
    but: (node: FormulaNode) => boolean,
    known = false,
  ): Set<FormulaNode> {
    const found = new Set<FormulaNode>();
    const queue = [...starts];
    const done = new Set<Use>();
    const take = (node: FormulaNode) => {
      if (found.has(node) || but(node)) return;
      found.add(node);
      queue.push(node);
    };
    if (starts.length > 0 && !known) this.unknown.forEach(take);
    for (let next = queue.pop(); next; next = queue.pop()) {
      const { box } = next;
      for (const use of this.around(next)) {
        const meets =
          use.box.top <= box.bottom &&
          use.box.bottom >= box.top &&
          use.box.left <= box.right &&
          use.box.right >= box.left;
        if (!meets || done.has(use)) continue;
        done.add(use);
        use.nodes.forEach(take);
      }
    }
    return found;
  }

  private add(sheet: number, box: CellBox, node: FormulaNode): void {
    const key = `${sheet} ${box.top} ${box.left} ${box.bottom} ${box.right}`;
    const known = this.uses.get(key);
    if (known) {
      known.nodes.push(node);
      return;
    }
    const use = { box, nodes: [node] };
    this.uses.set(key, use);
    if (box.right - box.left >= mostColumns) {
      push(this.wide, sheet, use);
      return;
    }
    const [first, last] = [Math.floor(box.top / blockRows), Math.floor(box.bottom / blockRows)];
    for (let col = box.left; col <= box.right; col++)
      if (last - first >= mostBlocks) push(this.tall, `${sheet} ${col}`, use);
      else
        for (let block = first; block <= last; block++)
          push(this.near, `${sheet} ${col} ${block}`, use);
  }

  private *around({ sheet, box }: SheetBox): Generator<Use> {
    yield* this.wide.get(sheet) ?? [];
    const cells = (box.right - box.left + 1) * (box.bottom - box.top + 1);
    if (cells > 1_000_000) {
      for (const [key, uses] of [...this.near, ...this.tall])
        if (key.startsWith(`${sheet} `)) yield* uses;
      return;
    }
    for (let col = box.left; col <= box.right; col++) {
      yield* this.tall.get(`${sheet} ${col}`) ?? [];
      const last = Math.floor(box.bottom / blockRows);
      for (let block = Math.floor(box.top / blockRows); block <= last; block++)
        yield* this.near.get(`${sheet} ${col} ${block}`) ?? [];
    }
  }
}

function push<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}
