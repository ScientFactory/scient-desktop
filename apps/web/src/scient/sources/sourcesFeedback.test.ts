import { describe, expect, it } from "vite-plus/test";
import {
  sourcesResultReducer,
  type SourcesResultAction,
  type SourcesResultState,
} from "./sourcesFeedback";

const reduce = (state: SourcesResultState, ...actions: ReadonlyArray<SourcesResultAction>) =>
  actions.reduce(sourcesResultReducer, state);

const start: SourcesResultState = { context: "project-a", newest: null, shown: null };

const done = (summary: string) => ({ tone: "success" as const, summary });

describe("the result slot", () => {
  it("drops the result and every start on a change of project", () => {
    const shown = reduce(
      start,
      { type: "begin", context: "project-a", operationId: "first" },
      { type: "settle", operationId: "first", content: done("Added 1 source") },
      { type: "begin", context: "project-a", operationId: "running" },
    );
    const moved = sourcesResultReducer(shown, { type: "contextChanged", context: "project-b" });
    expect(moved.shown).toBeNull();
    const late = sourcesResultReducer(moved, {
      type: "settle",
      operationId: "running",
      content: done("6 references imported"),
    });
    expect(late.shown).toBeNull();
  });
});
