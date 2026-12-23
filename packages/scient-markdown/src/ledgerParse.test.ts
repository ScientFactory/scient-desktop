import { describe, expect, it } from "vite-plus/test";
import type { Nodes } from "mdast";

import { parseMarkdownRoot, rawBlocksFromRoot } from "./ledgerParse.ts";

type Shape = ReadonlyArray<string | Shape>;

function shape(node: Nodes): Shape {
  if (
    node.type === "inlineMath" ||
    node.type === "inlineCode" ||
    node.type === "html" ||
    node.type === "text"
  ) {
    return [node.type, node.value];
  }
  const children = "children" in node ? node.children.map((child) => shape(child)) : [];
  return node.type === "link" ? ["link", node.url, ...children] : [node.type, ...children];
}

const shapes = (text: string) => parseMarkdownRoot(text, true).children.map((node) => shape(node));

/**
 * Elements native splices shift and findLast visits while parsing: deterministic parser work.
 * Linear parsing doubles it when the input doubles; a pass per construct quadruples it.
 */
function parserWork(text: string) {
  const { splice, findLast } = Array.prototype;
  let work = 0;
  Array.prototype.splice = function (this: unknown[], ...args: [number, number, ...unknown[]]) {
    const start = args[0] < 0 ? this.length + args[0] : args[0];
    work += Math.max(0, this.length - start);
    return splice.apply(this, args);
  };
  Array.prototype.findLast = function (
    this: unknown[],
    predicate: (value: unknown, index: number, array: unknown[]) => unknown,
  ) {
    return findLast.call(this, (value: unknown, index: number, array: unknown[]) => {
      work++;
      return predicate(value, index, array);
    });
  };
  try {
    parseMarkdownRoot(text, true);
  } finally {
    Object.assign(Array.prototype, { splice, findLast });
  }
  return work;
}

describe("inline math in table rows", () => {
  it("leaves dollars in link destinations, code, autolinks and tags literal", () => {
    expect(shapes("| [l]($x$) | $y$ |\n|-|-|")).toEqual([
      [
        "table",
        [
          "tableRow",
          ["tableCell", ["link", "$x$", ["text", "l"]]],
          ["tableCell", ["inlineMath", "y"]],
        ],
      ],
    ]);
    expect(shapes("| `$a$` $b$ | <http://h/$c$> $d$ |\n|-|-|")).toEqual([
      [
        "table",
        [
          "tableRow",
          ["tableCell", ["inlineCode", "$a$"], ["text", " "], ["inlineMath", "b"]],
          [
            "tableCell",
            ["link", "http://h/$c$", ["text", "http://h/$c$"]],
            ["text", " "],
            ["inlineMath", "d"],
          ],
        ],
      ],
    ]);
    expect(shapes('| <b title="$t$"> $u$ | [a](<u$1$>) $2$ [b](v "$3$") $4$ |\n|-|-|')).toEqual([
      [
        "table",
        [
          "tableRow",
          ["tableCell", ["html", '<b title="$t$">'], ["text", " "], ["inlineMath", "u"]],
          [
            "tableCell",
            ["link", "u$1$", ["text", "a"]],
            ["text", " "],
            ["inlineMath", "2"],
            ["text", " "],
            ["link", "v", ["text", "b"]],
            ["text", " "],
            ["inlineMath", "4"],
          ],
        ],
      ],
    ]);
  });

  it("keeps a pipe inside math in its cell, in head rows without leading pipes too", () => {
    expect(shapes("| $a|b$ | c |\n|-|-|")).toEqual([
      ["table", ["tableRow", ["tableCell", ["inlineMath", "a|b"]], ["tableCell", ["text", "c"]]]],
    ]);
    expect(shapes("$x$ [l]($y$) | $z$\n-|-")).toEqual([
      [
        "table",
        [
          "tableRow",
          ["tableCell", ["inlineMath", "x"], ["text", " "], ["link", "$y$", ["text", "l"]]],
          ["tableCell", ["inlineMath", "z"]],
        ],
      ],
    ]);
  });
});

// Needs the micromark and gfm-table patches' linear passes (row token, range search, one
// compacting merge of text data).
describe("giant paragraphs", () => {
  const repeat = (count: number, part: (index: number) => string) =>
    Array.from({ length: count }, (_, index) => part(index)).join("");
  const paragraphs: ReadonlyArray<readonly [string, (count: number) => string]> = [
    ["inline math", (count) => repeat(count, () => " $x$ w")],
    ["links", (count) => repeat(count, (index) => ` [l ${index}](u${index}) w`)],
    // Five constructs a part, so half the parts still hold more of them than the others.
    [
      "math beside literal dollars",
      (count) => repeat(count / 2, (index) => ` [a](u$${index}$) $y$ \`$z$\` <http://h/$v$>`),
    ],
  ];

  it.each(paragraphs)("parses %s with work linear in its length", (_name, paragraph) => {
    const single = parserWork(paragraph(1000));
    const double = parserWork(paragraph(2000));
    expect(double).toBeLessThan(single * 2.5);
  });
});

type Edit = [number, number, unknown[]];
interface EditMapLike {
  map: Edit[];
  add(index: number, remove: number, add: unknown[]): void;
  consume(events: unknown[]): void;
}
type EditMapClass = new () => EditMapLike;

/** The patched GFM table edit map, development and production builds, beside GFM's install. */
async function editMaps(): Promise<ReadonlyArray<EditMapClass>> {
  const gfm = (import.meta as unknown as { resolve(specifier: string): string }).resolve(
    "micromark-extension-gfm",
  );
  return Promise.all(
    ["dev/lib/edit-map.js", "lib/edit-map.js"].map(async (path) => {
      const url = new URL(`../micromark-extension-gfm-table/${path}`, gfm).href;
      const module = (await import(/* @vite-ignore */ url)) as { EditMap: EditMapClass };
      return module.EditMap;
    }),
  );
}

/** Entries of `map` an edit map reads while it runs `use`: deterministic edit map work. */
function editMapWork(EditMap: EditMapClass, use: () => void): number {
  const { add } = EditMap.prototype;
  const counted = new WeakSet<object>();
  let work = 0;
  EditMap.prototype.add = function (this: EditMapLike, ...args: [number, number, unknown[]]) {
    if (!counted.has(this.map)) {
      this.map = new Proxy(this.map, {
        get(target, key, receiver) {
          if (typeof key === "string" && /^\d+$/u.test(key)) work++;
          return Reflect.get(target, key, receiver);
        },
      });
      counted.add(this.map);
    }
    return add.apply(this, args);
  };
  try {
    use();
  } finally {
    EditMap.prototype.add = add;
  }
  return work;
}

// Every table cell adds edits; a scan of the earlier edits per edit made tables quadratic.
describe("long tables", () => {
  const table = (rows: number) =>
    `| A | B | C |\n|---|:-:|--:|\n${"| plain | [l](u) $a|b$ | `c\\|d` בוקר $x$ |\n".repeat(rows)}`;

  it("keeps every row and mixed cell", () => {
    const [shape] = shapes(table(300));
    expect(shape?.[0]).toBe("table");
    expect(shape?.length).toBe(302);
    expect(shape?.[301]).toEqual([
      "tableRow",
      ["tableCell", ["text", "plain"]],
      ["tableCell", ["link", "u", ["text", "l"]], ["text", " "], ["inlineMath", "a|b"]],
      ["tableCell", ["inlineCode", "c|d"], ["text", " בוקר "], ["inlineMath", "x"]],
    ]);
  });

  it("parses with edit map work linear in its rows", async () => {
    const [development] = await editMaps();
    const work = (rows: number) =>
      editMapWork(development!, () => parseMarkdownRoot(table(rows), true));
    const single = work(300);
    expect(single).toBeGreaterThan(0);
    expect(work(600)).toBeLessThan(single * 2.5);
  });

  it("merges edits at one index in order and starts empty after each use, in both builds", async () => {
    for (const EditMap of await editMaps()) {
      const map = new EditMap();
      for (let round = 0; round < 2; round++) {
        const events = ["a", "b", "c", "d"];
        map.add(3, 0, ["x"]);
        map.add(1, 1, ["y"]);
        map.add(3, 1, ["z"]);
        map.add(0, 0, []);
        map.consume(events);
        expect(events).toEqual(["a", "y", "c", "x", "z"]);
      }
      const many = (count: number) =>
        editMapWork(EditMap, () => {
          const fresh = new EditMap();
          for (let index = 0; index < count; index++) fresh.add(index, 0, [index]);
          fresh.consume(Array.from({ length: count }, (_, index) => index));
        });
      expect(many(4000)).toBeLessThan(many(2000) * 2.5);
    }
  });
});

describe("setext headings under link definitions", () => {
  function spans(nodes: ReadonlyArray<Nodes>): unknown[] {
    return nodes.map((node) => [
      node.type,
      node.position?.start.offset,
      node.position?.end.offset,
      ...("children" in node && node.type !== "heading" && node.type !== "paragraph"
        ? [spans(node.children)]
        : []),
    ]);
  }

  it("starts the heading on the line after the definitions", () => {
    expect(spans(parseMarkdownRoot("[a]:k\nt\n-", true).children)).toEqual([
      ["definition", 0, 5],
      ["heading", 6, 9],
    ]);
    expect(
      spans(parseMarkdownRoot("[a]: https://a.org\n[b]:k\n  Set\n===\n", true).children),
    ).toEqual([
      ["definition", 0, 18],
      ["definition", 19, 24],
      ["heading", 27, 34],
    ]);
    expect(spans(parseMarkdownRoot("[a]:k\n\tt\n-", true).children)).toEqual([
      ["definition", 0, 5],
      ["heading", 7, 10],
    ]);
  });

  it("starts it there inside quotes and list items too", () => {
    expect(
      spans(parseMarkdownRoot("> [a]:k\n> t\n> ===\n\n- [b]:k\n  u\n  -\n", true).children),
    ).toEqual([
      [
        "blockquote",
        0,
        17,
        [
          ["definition", 2, 7],
          ["heading", 10, 17],
        ],
      ],
      [
        "list",
        19,
        34,
        [
          [
            "listItem",
            19,
            34,
            [
              ["definition", 21, 26],
              ["heading", 29, 34],
            ],
          ],
        ],
      ],
    ]);
  });

  it("leaves a lazy line and a heading without definitions as they were", () => {
    expect(spans(parseMarkdownRoot("> [a]:k\nt\n===", true).children)).toEqual([
      [
        "blockquote",
        0,
        13,
        [
          ["definition", 2, 7],
          ["paragraph", 8, 13],
        ],
      ],
    ]);
    expect(spans(parseMarkdownRoot("t\n-\n\n[a]:k\n", true).children)).toEqual([
      ["heading", 0, 3],
      ["definition", 5, 10],
    ]);
  });

  it("still refuses top-level blocks that overlap", () => {
    const root = parseMarkdownRoot("[a]:k\nt\n-", true);
    const heading = root.children[1]!;
    heading.position!.start = { ...root.children[0]!.position!.start };
    expect(() => rawBlocksFromRoot(root, "[a]:k\nt\n-", 0, 0, 9, (index) => String(index))).toThrow(
      "Invalid Markdown source range for top-level definition block.",
    );
  });
});
