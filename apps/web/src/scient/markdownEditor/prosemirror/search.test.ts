import { describe, expect, it } from "vite-plus/test";
import { EditorState } from "prosemirror-state";
import { scientMarkdownParser } from "./schema";
import {
  configureScientMarkdownSearch,
  navigateScientMarkdownSearch,
  scientMarkdownSearchPlugin,
  scientMarkdownSearchState,
} from "./search";

describe("Markdown search work", () => {
  it("does not count hidden nested-code matches as rich-document matches", () => {
    const doc = scientMarkdownParser.parse("```ts\nconst target = true;\n```\n\nVisible target.\n");
    let state = EditorState.create({ doc, plugins: [scientMarkdownSearchPlugin()] });
    state = state.apply(
      configureScientMarkdownSearch(state.tr, {
        query: "target",
        caseSensitive: false,
        wholeWord: true,
      }),
    );

    expect(scientMarkdownSearchState(state).matches).toHaveLength(1);
    const [match] = scientMarkdownSearchState(state).matches;
    expect(match && state.doc.textBetween(match.from, match.to)).toBe("target");
    expect(match?.from).toBeGreaterThan(state.doc.firstChild?.nodeSize ?? 0);
  });

  it("rescans only the edited block and keeps the same visible active match as a fresh search", () => {
    const doc = scientMarkdownParser.parse(Array(300).fill("- target and Target").join("\n"));
    let visits = 0;
    const plugin = scientMarkdownSearchPlugin(
      () => {
        visits++;
        return true;
      },
      { blockLocal: true },
    );
    let state = EditorState.create({ doc, plugins: [plugin] });
    const options = { query: "target", caseSensitive: false, wholeWord: true };
    state = state.apply(configureScientMarkdownSearch(state.tr, options));
    expect(visits).toBe(600);
    visits = 0;
    const check = (index: number) => {
      const result = scientMarkdownSearchState(state);
      const fresh = scientMarkdownSearchState(
        state.apply(configureScientMarkdownSearch(state.tr, options)),
      );
      expect(result.matches).toEqual(fresh.matches);
      expect(result.activeIndex).toBe(index);
      const ink = result.decorations.find().map((deco) => {
        const { attrs } = (deco as unknown as { type: { attrs: Record<string, string> } }).type;
        return [deco.from, deco.to, attrs["data-scient-markdown-search-match"]];
      });
      expect(ink).toEqual(
        result.matches.map(({ from, to }, i) => [from, to, i === index ? "active" : "match"]),
      );
      visits = 0;
    };
    const original = scientMarkdownSearchState(state).matches;
    state = state.apply(navigateScientMarkdownSearch(state.tr, -1));
    expect(scientMarkdownSearchState(state).matches).toBe(original);
    expect(visits).toBe(0);
    check(599);
    state = state.apply(state.tr.insertText("prefix ", original[100]!.from));
    expect(visits).toBe(2);
    check(599);
    state = state.apply(state.tr.insertText("s", original[0]!.to));
    expect(visits).toBe(1);
    check(598);
    state = state.apply(navigateScientMarkdownSearch(state.tr, 1));
    check(0);
    state = state.apply(state.tr.delete(original[0]!.to, original[0]!.to + 1));
    check(0);
    state = state.apply(state.tr.split(scientMarkdownSearchState(state).matches[2]!.from + 2));
    check(0);
  });

  it("keeps global filtering for nonlocal match predicates", () => {
    const doc = scientMarkdownParser.parse("allow\n\ntarget");
    const plugin = scientMarkdownSearchPlugin((current) => current.textContent.startsWith("allow"));
    let state = EditorState.create({ doc, plugins: [plugin] });
    state = state.apply(
      configureScientMarkdownSearch(state.tr, {
        query: "target",
        wholeWord: false,
        caseSensitive: true,
      }),
    );
    expect(scientMarkdownSearchState(state).matches).toHaveLength(1);
    state = state.apply(state.tr.insertText("x", 1));
    expect(scientMarkdownSearchState(state).matches).toHaveLength(0);
  });
});
