import { describe, expect, it } from "vite-plus/test";

import {
  buildCommandPaletteRows,
  type CommandPaletteActionItem,
  createCommandPaletteSearchState,
  reduceCommandPaletteSearchState,
  resolveBrowseEnterAction,
  resolvePastedBrowsePath,
  shouldOfferProjectPathCreation,
} from "./CommandPalette.logic";

it("indexes only scrolling rows while keeping pinned actions in keyboard order", () => {
  const action = (value: string): CommandPaletteActionItem => ({
    kind: "action",
    value,
    title: value,
    searchTerms: [],
    icon: null,
    run: async () => {},
  });
  const result = buildCommandPaletteRows([
    { value: "projects", label: "Projects", items: [action("one")] },
    { value: "actions", label: "", pinned: true, items: [action("add")] },
    { value: "other", label: "", items: [{ ...action("busy"), disabled: true }, action("two")] },
  ]);
  expect(result.itemValues).toEqual(["one", "add", "two"]);
  expect(result.rowIndexByItemIndex).toEqual([1, -1, 3]);
  expect(result.pinnedRows).toMatchObject([{ itemIndex: 1, item: { value: "add" } }]);
  expect(result.rows[3]).toMatchObject({ itemIndex: 2, item: { value: "two" } });
});

describe("resolveBrowseEnterAction", () => {
  const enter = {
    canSubmitBrowsePath: true,
    forceSubmitCurrentPath: false,
    key: "Enter",
    isComposing: false,
    isPrimaryModifierPressed: false,
    highlightedItemValue: null,
    highlightReason: null,
  } as const;

  it("submits the current folder when no browse row is currently highlighted", () => {
    expect(resolveBrowseEnterAction(enter)).toBe("submit-current-path");
  });

  it("leaves a keyboard browse-row selection to the component library", () => {
    expect(
      resolveBrowseEnterAction({
        ...enter,
        highlightedItemValue: "browse:directory:Projects",
        highlightReason: "keyboard",
      }),
    ).toBe("activate-highlighted");
  });

  it("submits the current folder when a browse row is highlighted by pointer or stale state", () => {
    expect(
      resolveBrowseEnterAction({
        ...enter,
        highlightedItemValue: "browse:up",
        highlightReason: "pointer",
      }),
    ).toBe("submit-current-path");
    expect(
      resolveBrowseEnterAction({
        ...enter,
        highlightedItemValue: "browse:directory:Projects",
        highlightReason: "pointer",
      }),
    ).toBe("submit-current-path");
    expect(
      resolveBrowseEnterAction({
        ...enter,
        highlightedItemValue: "browse:up",
        highlightReason: "none",
      }),
    ).toBe("submit-current-path");
  });

  it("lets the modifier submit the current folder instead of the highlighted row", () => {
    expect(
      resolveBrowseEnterAction({
        ...enter,
        isPrimaryModifierPressed: true,
        highlightedItemValue: "browse:up",
        highlightReason: "keyboard",
      }),
    ).toBe("submit-current-path");
  });

  it("submits a new-folder draft even when the picker retained its previous row", () => {
    expect(
      resolveBrowseEnterAction({
        ...enter,
        forceSubmitCurrentPath: true,
        highlightedItemValue: "browse:up",
        highlightReason: "keyboard",
      }),
    ).toBe("submit-current-path");
  });

  it("ignores non-submit and composing keyboard events", () => {
    expect(resolveBrowseEnterAction({ ...enter, key: "ArrowDown" })).toBe("ignore");
    expect(resolveBrowseEnterAction({ ...enter, isComposing: true })).toBe("ignore");
  });
});

describe("resolvePastedBrowsePath", () => {
  it.each([
    ["/Users/dana/thesis", "/Users/dana/thesis"],
    ["C:\\Users\\dana\\thesis", "C:\\Users\\dana\\thesis"],
    ["D:/data", "D:/data"],
    ["\\\\lab-server\\share\\thesis", "\\\\lab-server\\share\\thesis"],
    ["~/Documents/thesis", "~/Documents/thesis"],
    ["  /Users/dana/My Thesis\n", "/Users/dana/My Thesis"],
  ])("replaces the box with the full path in %j", (pasted, path) => {
    expect(resolvePastedBrowsePath(pasted)).toBe(path);
  });

  it.each(["", "thesis", "~", "/Users/dana/one\n/Users/dana/two"])(
    "pastes %j normally",
    (pasted) => {
      expect(resolvePastedBrowsePath(pasted)).toBeNull();
    },
  );
});

describe("shouldOfferProjectPathCreation", () => {
  const confirmedMissingPath = {
    canSubmitBrowsePath: true,
    isBrowsePending: false,
    hasBrowseResult: true,
    query: "~/Projects/New project",
    hasKeyboardBrowseHighlight: false,
    hasTrailingPathSeparator: false,
    exactEntryExists: false,
  } as const;

  it("offers creation only after the containing directory confirms a missing path", () => {
    expect(shouldOfferProjectPathCreation(confirmedMissingPath)).toBe(true);
    expect(
      shouldOfferProjectPathCreation({ ...confirmedMissingPath, exactEntryExists: true }),
    ).toBe(false);
  });

  it("does not label unresolved or navigated directory paths as creation", () => {
    expect(
      shouldOfferProjectPathCreation({ ...confirmedMissingPath, hasBrowseResult: false }),
    ).toBe(false);
    expect(shouldOfferProjectPathCreation({ ...confirmedMissingPath, isBrowsePending: true })).toBe(
      false,
    );
    expect(
      shouldOfferProjectPathCreation({
        ...confirmedMissingPath,
        query: "~/Projects/Existing project/",
        hasTrailingPathSeparator: true,
      }),
    ).toBe(false);
  });
});
describe("command palette search return", () => {
  it("does not let a delayed browse result replace text entered after the request", () => {
    const resolve = (current: string) => (current === "~/" ? "/synthetic/home/" : current);
    const initial = createCommandPaletteSearchState("~/");
    expect(reduceCommandPaletteSearchState(initial, { type: "query", query: resolve }).query).toBe(
      "/synthetic/home/",
    );
    const edited = reduceCommandPaletteSearchState(initial, { type: "query", query: "~/new" });
    expect(reduceCommandPaletteSearchState(edited, { type: "query", query: resolve }).query).toBe(
      "~/new",
    );
  });
});
