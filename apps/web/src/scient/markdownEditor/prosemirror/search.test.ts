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
  // "aa" → "aaba" matched from its own last letter, skipping the rest of the text.
  // A match that the text around a replacement now makes was not listed.
  it.each([
    [
      "cat dog cat\n\nlast cat\n",
      "cat",
      "cats",
      [
        "cats dog cat|last cat",
        "cats dog cats|last cat",
        "cats dog cats|last cats",
        "catss dog cats|last cats",
      ],
    ],
    ["aaaa\n", "aa", "aaba", ["aabaaa", "aabaaaba"]],
    ["aabb cab\n", "ab", "", ["ab cab", "ab c", " c"]],
    ["aaa cat aaa\n", "aa", "a", ["aa cat aa", "a cat a"], "all"],
  ])(
    "replaces each match in %j once before returning",
    (source, query, replacement, steps, all?: string) => {
      let state = EditorState.create({
        doc: scientMarkdownParser.parse(source),
        plugins: [scientMarkdownSearchPlugin()],
      });
      const find = () =>
        state.apply(
          configureScientMarkdownSearch(state.tr, {
            query,
            caseSensitive: false,
            wholeWord: false,
          }),
        );
      state = find();
      const replaceNext = () => {
        const { matches, activeIndex } = scientMarkdownSearchState(state);
        const replaced = all ? matches : matches.slice(activeIndex, activeIndex + 1);
        state = state.apply(replaceScientMarkdownSearchMatches(state.tr, replaced, replacement));
        expect(scientMarkdownSearchState(state).matches).toHaveLength(
          scientMarkdownSearchState(find()).matches.length,
        );
        return state.doc.textBetween(0, state.doc.content.size, "|");
      };

      expect(steps.map(replaceNext)).toEqual(steps);
    },
  );
});
