import {
  createMarkdownSourceLedger,
  type MarkdownSourceBlock,
} from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { describe, expect, it } from "vite-plus/test";

import { scientMarkdownEnvironmentId, scientMarkdownParseContext } from "./parseContext";
import { parseScientMarkdownBlock, type MarkdownParseEnvironment } from "./projection";
import { scientMarkdownParser } from "./schema";

type Definitions = NonNullable<MarkdownParseEnvironment["references"]>;

function environmentOf(definitions: Definitions): MarkdownParseEnvironment {
  return { references: definitions };
}

function hrefsOf(node: ProseMirrorNode): string[] {
  const hrefs: string[] = [];
  node.descendants((child) => {
    for (const mark of child.marks) {
      if (mark.type.name === "link") hrefs.push(String(mark.attrs.href));
    }
  });
  return hrefs;
}

function onlyBlock(source: string): MarkdownSourceBlock {
  const blocks = createMarkdownSourceLedger(source).blocks;
  expect(blocks).toHaveLength(1);
  return blocks[0]!;
}

function inlineHrefs(source: string, environment: MarkdownParseEnvironment): string[] {
  const context = scientMarkdownParseContext(environment);
  return scientMarkdownParser
    .parse(source, context)
    .content.content.flatMap((block) => hrefsOf(block));
}

describe("Scient Markdown parse context", () => {
  it("resolves the document's definitions without copying or changing them", () => {
    const definitions: Definitions = { A: { href: "/a", title: "" } };
    const environment = environmentOf(definitions);
    const frozen = JSON.stringify(definitions);

    expect(inlineHrefs("[x][a] and [b]\n\n[b]: /b\n[a]: /other\n", environment)).toEqual([
      "/a",
      "/b",
    ]);
    // A definition met while parsing lands on the context, never on the shared environment.
    expect(JSON.stringify(definitions)).toBe(frozen);
    expect(Object.keys(definitions)).toEqual(["A"]);
  });

  it("reads like the copy it replaces, a literal __proto__ label and inherited keys included", () => {
    const definitions = JSON.parse(
      '{"__proto__": {"href": "/proto", "title": ""}, "B": {"href": "/b", "title": "t"}}',
    ) as Definitions;
    expect(Object.hasOwn(definitions, "__proto__")).toBe(true);
    const copy: Record<string, unknown> = { ...definitions };
    const shared = scientMarkdownParseContext(environmentOf(definitions)).references;

    for (const label of ["__proto__", "B", "C", "constructor", "toString"]) {
      expect(shared[label]).toBe(copy[label]);
      expect(label in shared).toBe(label in copy);
    }
    const labels: string[] = [];
    for (const label in shared) labels.push(label);
    expect(labels.toSorted()).toEqual(Object.keys(copy).toSorted());
  });

  it("gives a document without definitions an empty context", () => {
    expect(scientMarkdownParseContext({}).references).toEqual({});
    expect(inlineHrefs("[a]\n", {})).toEqual([]);
  });
});

describe("Scient Markdown environment ids", () => {
  it("shares an id only between environments that resolve every label alike", () => {
    const definitions = () => ({ A: { href: "/a", title: "t" } });
    const id = scientMarkdownEnvironmentId(environmentOf(definitions()));
    const environment = environmentOf(definitions());

    expect(scientMarkdownEnvironmentId(environment)).toBe(id);
    expect(scientMarkdownEnvironmentId(environment)).toBe(id);
    for (const other of [
      { A: { href: "/b", title: "t" } },
      { A: { href: "/a", title: "u" } },
      { A: { href: "/a", title: "t" }, B: { href: "/a", title: "t" } },
      { B: { href: "/a", title: "t" } },
      Object.assign(Object.create(null) as Definitions, definitions()),
      // markdown-it reads a definition whether or not it is enumerable.
      Object.defineProperty(definitions(), "B", { value: { href: "/b", title: "" } }),
      Object.create(definitions()) as Definitions,
    ]) {
      // Compared right after an equal environment, so a match would reuse its id.
      expect(scientMarkdownEnvironmentId(environmentOf(definitions()))).toBe(id);
      expect(scientMarkdownEnvironmentId(environmentOf(other))).not.toBe(id);
    }
  });

  it("compares inherited definitions by the object they inherit from", () => {
    const inherited: Definitions = { A: { href: "/a", title: "" } };
    const first = scientMarkdownEnvironmentId(environmentOf(Object.create(inherited)));
    const plain = scientMarkdownEnvironmentId(environmentOf({}));
    const other = scientMarkdownEnvironmentId(
      environmentOf(Object.create({ A: { href: "/a", title: "" } })),
    );

    expect(new Set([first, plain, other]).size).toBe(3);
    expect(scientMarkdownEnvironmentId(environmentOf(Object.create(inherited)))).toBe(first);
    expect(scientMarkdownEnvironmentId({})).toBe(plain);

    // Same prototype, same number of own labels, and A resolves alike, but B does not.
    const shared: Definitions = { A: { href: "/a", title: "" }, B: { href: "/b", title: "" } };
    const ownA = Object.assign(Object.create(shared) as Definitions, { A: shared.A });
    const ownB = Object.assign(Object.create(shared) as Definitions, {
      B: { href: "/c", title: "" },
    });
    expect(scientMarkdownEnvironmentId(environmentOf(ownB))).not.toBe(
      scientMarkdownEnvironmentId(environmentOf(ownA)),
    );
  });
});

describe("Scient Markdown block cache", () => {
  it("never reuses a parsed block under other definitions", () => {
    const block = onlyBlock("See [r] and [s][].\n");
    const first = environmentOf({ R: { href: "/one", title: "" } });
    const second = environmentOf({ R: { href: "/two", title: "" } });
    const firstAgain = environmentOf({ R: { href: "/one", title: "" } });

    const parsed = parseScientMarkdownBlock(block, first);
    expect(hrefsOf(parsed)).toEqual(["/one"]);
    expect(hrefsOf(parseScientMarkdownBlock(block, second))).toEqual(["/two"]);
    expect(hrefsOf(parseScientMarkdownBlock(block, {}))).toEqual([]);
    expect(
      hrefsOf(parseScientMarkdownBlock(block, environmentOf({ S: { href: "/s", title: "" } }))),
    ).toEqual(["/s"]);
    // An equal environment reads the same node back.
    expect(parseScientMarkdownBlock(block, firstAgain)).toBe(parsed);
    for (let index = 0; index < 6; index += 1) {
      const environment = environmentOf({ R: { href: `/later-${index}`, title: "" } });
      expect(hrefsOf(parseScientMarkdownBlock(block, environment))).toEqual([`/later-${index}`]);
    }
    expect(hrefsOf(parseScientMarkdownBlock(block, first))).toEqual(["/one"]);
  });

  it("shares blocks without brackets across environments", () => {
    const block = onlyBlock("Plain *text* only.\n");
    const parsed = parseScientMarkdownBlock(block, environmentOf({ R: { href: "/r", title: "" } }));
    expect(parseScientMarkdownBlock(block, {})).toBe(parsed);
  });

  it("counts link titles supplied by definitions outside a cached block", () => {
    const environment = environmentOf(
      Object.fromEntries(
        Array.from({ length: 66 }, (_, i) => [
          `R${i}`,
          { href: `/ref/${i}`, title: `Reference ${i} ${"t".repeat(64 * 1024)}` },
        ]),
      ),
    );
    const first = onlyBlock("[r0]\n");
    const parsed = parseScientMarkdownBlock(first, environment);
    expect(hrefsOf(parsed)).toEqual(["/ref/0"]);
    expect(parseScientMarkdownBlock(first, environment)).toBe(parsed);
    for (let i = 1; i <= 65; i += 1) parseScientMarkdownBlock(onlyBlock(`[r${i}]\n`), environment);
    expect(parseScientMarkdownBlock(first, environment)).not.toBe(parsed);
  });

  it("bounds what it keeps by the nodes it holds, not only by source length", () => {
    // About 8,000 characters but some 3,000 nodes and marks per block: a few dozen blocks
    // outweigh the cache while staying far below its entry and character limits.
    const block = (index: number) => onlyBlock(`${index} ${"*a* `b` ".repeat(1000)}\n`);
    const first = block(0);
    const parsed = parseScientMarkdownBlock(first, {});
    expect(parseScientMarkdownBlock(first, {})).toBe(parsed);
    for (let index = 1; index <= 40; index += 1) parseScientMarkdownBlock(block(index), {});
    expect(parseScientMarkdownBlock(first, {})).not.toBe(parsed);
  });
});
