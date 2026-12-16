import { expect, it } from "vite-plus/test";
import { fieldNavigation } from "./latexFieldNavigation";

// The browser discovers its cases from the live bindings. A missing binding
// would silently drop its own browser test, so pin the keyboard contract here.
it("resolves the navigation keys each kind of field owns", () => {
  const actions = (key: string, shiftKey = false) =>
    (["inline", "description", "title"] as const).map((field) =>
      fieldNavigation(field, { key, shiftKey }),
    );

  expect(actions("Tab")).toEqual(["next", undefined, "next"]);
  expect(actions("Tab", true)).toEqual(["previous", undefined, "previous"]);
  expect(actions("Enter")).toEqual(["next", "split", "exit"]);
  expect(actions("ArrowLeft")).toEqual(["start", undefined, undefined]);
  expect(actions("ArrowRight")).toEqual(["end", undefined, undefined]);
  expect(actions("q")).toEqual([undefined, undefined, undefined]);
});
