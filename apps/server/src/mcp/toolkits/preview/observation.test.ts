import { expect, it } from "@effect/vitest";
import type {
  PreviewAutomationSnapshotInput,
  PreviewAutomationSnapshotMetadata,
} from "@t3tools/contracts/previewAutomation";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { observeAfterAction } from "./observation.ts";

/** Longer than a reply shows, which would take the page past the reply's limit. */
const address = `https://example.test/${"a".repeat(3_000)}`;

/** Answers reads with `texts` in turn, the last one again and again. */
const pageShowing = (...texts: ReadonlyArray<string>) => {
  const queries: Array<string | undefined> = [];
  const read = ({ query }: PreviewAutomationSnapshotInput) =>
    Effect.sync(() => {
      const visibleText = texts[Math.min(queries.length, texts.length - 1)]!;
      queries.push(query);
      return {
        url: address,
        title: "Trips",
        loading: false,
        visibleText,
        accessibilityTree: `- text: ${visibleText}`,
      } as PreviewAutomationSnapshotMetadata;
    });
  return { read, queries };
};

const observe = (page: ReturnType<typeof pageShowing>, target: string) =>
  Effect.gen(function* () {
    const reading = yield* Effect.forkChild(
      observeAfterAction(page.read, { observe: target, budgetMs: 10_000 }),
    );
    yield* TestClock.adjust("10 seconds");
    return yield* Fiber.join(reading);
  });

it.effect("reads the query once the page finished what the action started", () =>
  Effect.gen(function* () {
    const page = pageShowing("Searching…", "Searching…", "3 trips");
    expect(yield* observe(page, "trips")).toEqual({
      observation: {
        url: `${address.slice(0, 2_048)}…`,
        title: "Trips",
        accessibilityTree: "- text: 3 trips",
      },
    });
    expect(page.queries).toEqual([undefined, undefined, undefined, "trips"]);
  }),
);

it.effect("says when the page it read was still working", () =>
  Effect.gen(function* () {
    expect(yield* observe(pageShowing("Saving..."), "page")).toMatchObject({
      observation: { accessibilityTree: "- text: Saving..." },
      observationWarning: expect.stringContaining("still working"),
    });
  }),
);
