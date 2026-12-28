import {
  PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotInput,
  type PreviewAutomationSnapshotMetadata,
} from "@t3tools/contracts/previewAutomation";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { WORKING_TEXT } from "../../../preview/ServerBrowserPage.ts";
import { replyName } from "../../../scient/browser/SnapshotFocus.ts";

/** How long a page may take to finish what an action started before it is read as it is. */
const SETTLE_MS = 1_200;
const SETTLE_POLL_MS = 100;
/** Kept for the final read, so a page that never settles is still read. */
const READ_MARGIN_MS = 1_000;

/** The page an action left, read in the same call. */
export const ObservationFields = {
  observation: Schema.optional(
    Schema.Struct({
      url: PreviewAutomationSnapshot.fields.url,
      title: PreviewAutomationSnapshot.fields.title,
      accessibilityTree: PreviewAutomationSnapshot.fields.accessibilityTree,
    }),
  ),
  observationWarning: Schema.optional(Schema.String),
};

export const monotonicMillis = Clock.clockWith((clock) =>
  Effect.map(clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n)),
);

const UNREAD =
  "The input was sent, but the page could not be read. Take a preview_snapshot before acting again.";

/**
 * Reads the page once an action's own work settles. The input was already sent, so a failed read
 * is a warning beside the action's result, never a failure an agent would retry.
 */
export const observeAfterAction = Effect.fn("PreviewToolkit.observeAfterAction")(
  function* <E, R>(
    read: (
      input: PreviewAutomationSnapshotInput,
      timeoutMs: number,
    ) => Effect.Effect<PreviewAutomationSnapshotMetadata, E, R>,
    { observe, budgetMs }: { readonly observe: string; readonly budgetMs: number },
  ) {
    const startedAt = yield* monotonicMillis;
    const elapsed = Effect.map(monotonicMillis, (now) => now - startedAt);
    const readNow = (query?: string) =>
      Effect.flatMap(elapsed, (spent) =>
        read({ pixelsRequired: false, query }, Math.max(1, budgetMs - spent)),
      );
    const settleBy = Math.min(SETTLE_MS, budgetMs - READ_MARGIN_MS);
    // A query's matches can hide "Loading…" elsewhere, so the whole page says when it settled.
    let page = yield* readNow();
    const working = () => page.loading || WORKING_TEXT.test(page.visibleText);
    while (working() && (yield* elapsed) < settleBy) {
      yield* Effect.sleep(SETTLE_POLL_MS);
      page = yield* readNow();
    }
    const settled = !working();
    if (observe !== "page") page = yield* readNow(observe);
    const { url, title, accessibilityTree } = page;
    return {
      observation: { url: replyName(url), title: replyName(title), accessibilityTree },
      ...(settled ? {} : { observationWarning: "The page was still working when it was read." }),
    };
  },
  (reading, _read, { budgetMs }) =>
    reading.pipe(
      Effect.timeout(budgetMs),
      Effect.orElseSucceed(() => ({ observationWarning: UNREAD })),
    ),
);
