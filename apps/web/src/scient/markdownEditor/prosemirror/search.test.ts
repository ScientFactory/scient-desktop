import { describe, expect, it } from "vite-plus/test";
import { history, undo } from "prosemirror-history";
import { EditorState } from "prosemirror-state";
import { scientMarkdownParser } from "./schema";
import {
  configureScientMarkdownSearch,
  navigateScientMarkdownSearch,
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

  it("rescans only the edited block and follows the active match when its index changes", () => {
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
      expect(result.target).toEqual(result.matches[index]);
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
    // Deleting the suffix brings back a match before the selected "Target".
    // Keep that same occurrence selected, now at index 1, even after a block split.
    state = state.apply(state.tr.delete(original[0]!.to, original[0]!.to + 1));
    check(1);
    expect(scientMarkdownSearchState(state).target).toEqual(original[1]);
    state = state.apply(state.tr.split(scientMarkdownSearchState(state).matches[2]!.from + 2));
    check(1);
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

  // regression: a change elsewhere moved the next match back into the text just put in, away
  // from the selection showing it.
  it("replaces the match it shows after a change elsewhere, or one that changes nothing", () => {
    let state = EditorState.create({
      doc: scientMarkdownParser.parse("aaaa\n\ntail\n"),
      plugins: [scientMarkdownSearchPlugin()],
    });
    const find = { query: "aa", caseSensitive: false, wholeWord: false };
    state = state.apply(configureScientMarkdownSearch(state.tr, find));
    const replace = (replacement: string) => {
      const { target } = scientMarkdownSearchState(state);
      state = state.apply(replaceScientMarkdownSearchMatches(state.tr, [target!], replacement));
    };
    replace("aaba");
    const shown = scientMarkdownSearchState(state).target;
    expect(shown).toEqual({ from: 5, to: 7 });
    state = state.apply(state.tr.insertText("aa", state.doc.content.size - 1));
    state = state.apply(state.tr.setNodeMarkup(0, undefined, state.doc.child(0).attrs));
    expect(scientMarkdownSearchState(state).target).toEqual(shown);
    // Text put right before the shown match moves it.
    state = state.apply(state.tr.insertText("aa", 5));
    expect(scientMarkdownSearchState(state).target).toEqual({ from: 7, to: 9 });
    replace("X");
    expect(state.doc.child(0).textContent).toBe("aabaaaX");
  });

  it("goes back to a match its undo brings back", () => {
    let state = EditorState.create({
      doc: scientMarkdownParser.parse("cat, cat\n"),
      plugins: [scientMarkdownSearchPlugin(), history()],
    });
    const find = { query: "cat", caseSensitive: false, wholeWord: false };
    state = state.apply(configureScientMarkdownSearch(state.tr, find));
    const first = scientMarkdownSearchState(state).target!;
    state = state.apply(replaceScientMarkdownSearchMatches(state.tr, [first], "dog"));
    undo(state, (transaction) => (state = state.apply(transaction)));
    expect(scientMarkdownSearchState(state).target).toEqual(first);
  });
});
