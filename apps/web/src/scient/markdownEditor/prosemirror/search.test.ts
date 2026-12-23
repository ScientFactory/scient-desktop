import { describe, expect, it } from "vite-plus/test";
import { EditorState } from "prosemirror-state";
import { scientMarkdownParser } from "./schema";
import {
  configureScientMarkdownSearch,
  replaceScientMarkdownSearchMatches,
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

  // regression: "cat" → "cats" matched its own result, giving "catss dog cat".
  it("replaces each match once before returning to replaced text", () => {
    let state = EditorState.create({
      doc: scientMarkdownParser.parse("cat dog cat\n\nlast cat\n"),
      plugins: [scientMarkdownSearchPlugin()],
    });
    state = state.apply(
      configureScientMarkdownSearch(state.tr, {
        query: "cat",
        caseSensitive: false,
        wholeWord: false,
      }),
    );
    const replaceNext = () => {
      const search = scientMarkdownSearchState(state);
      const active = search.matches.slice(search.activeIndex, search.activeIndex + 1);
      state = state.apply(replaceScientMarkdownSearchMatches(state.tr, active, "cats"));
      return state.doc.textBetween(0, state.doc.content.size, "|");
    };

    expect([replaceNext(), replaceNext(), replaceNext(), replaceNext()]).toEqual([
      "cats dog cat|last cat",
      "cats dog cats|last cat",
      "cats dog cats|last cats",
      "catss dog cats|last cats",
    ]);
  });
});
