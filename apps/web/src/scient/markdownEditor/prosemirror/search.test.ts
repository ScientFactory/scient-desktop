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
  // The matches listed are always a new search's, also while the next one starts inside one.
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
    ["aaaaa\n", "aa", "a", ["aaaa", "aaa", "aa", "a"]],
    ["aaabaab\n", "aa", "a", ["aabaab", "aabab", "abab"]],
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
        const { matches, target } = scientMarkdownSearchState(state);
        const replaced = all ? matches : [target!];
        state = state.apply(replaceScientMarkdownSearchMatches(state.tr, replaced, replacement));
        const next = scientMarkdownSearchState(state);
        expect(next.matches).toEqual(scientMarkdownSearchState(find()).matches);
        // The bar's position is at what the next replace takes.
        const active = next.matches[next.activeIndex];
        if (active) expect(active.to).toBeGreaterThan(next.target!.from);
        return state.doc.textBetween(0, state.doc.content.size, "|");
      };

      expect(steps.map(replaceNext)).toEqual(steps);
    },
  );
});
