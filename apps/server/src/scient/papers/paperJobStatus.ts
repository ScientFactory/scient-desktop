// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeCrypto from "node:crypto";

import type { PaperItem, PaperRequest } from "@t3tools/contracts/scient/accounts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { papersForRun, type PaperRunRef } from "./paperQueue.ts";

/**
 * Where one agent run's papers stand, safe to show in any chat: counts and the kinds of thing the
 * person is asked for. No titles, DOIs, addresses, file names, sites or messages.
 */
export interface PaperJobStatus {
  /**
   * `working` while a paper is still fetched or filed; then `needs-you` while one waits on the
   * person, `issue` when one could not be reached, `saved` when all were; `unknown` for no paper.
   */
  readonly state: "unknown" | "working" | "needs-you" | "issue" | "saved";
  readonly papers: number;
  readonly saved: number;
  readonly waiting: number;
  readonly needsYou: number;
  readonly unreached: number;
  /** Saved, but not filed where it was asked to go. */
  readonly unfiled: number;
  readonly needs: ReadonlyArray<PaperRequest["kind"]>;
  /** Stable while only unfinished papers change. No paper identifiers leave the server. */
  readonly savedKey: string;
  /** Changes whenever any of the run's papers changes state: one continuation per key. */
  readonly key: string;
}

const digest = (facts: ReadonlyArray<string>) =>
  NodeCrypto.createHash("sha256").update(facts.toSorted().join("\n")).digest("hex").slice(0, 16);

const jobStatusOf = (papers: ReadonlyArray<PaperItem>): PaperJobStatus => {
  const count = (state: PaperItem["state"]) => papers.filter((item) => item.state === state).length;
  const waiting = count("waiting");
  const needsYou = count("needs-you");
  const saved = count("saved");
  const unreached = count("no-access") + count("not-found");
  const needs = [
    ...new Set(
      papers.flatMap(({ state, needed }) => (state === "needs-you" && needed ? [needed.kind] : [])),
    ),
  ].toSorted();
  const facts = papers.map(({ itemId, state, needed }) =>
    [itemId, state, needed?.kind ?? ""].join("|"),
  );
  return {
    state:
      papers.length === 0
        ? "unknown"
        : waiting > 0
          ? "working"
          : needsYou > 0
            ? "needs-you"
            : unreached > 0
              ? "issue"
              : "saved",
    papers: papers.length,
    saved,
    waiting,
    needsYou,
    unreached,
    unfiled: papers.filter((item) => item.state === "saved" && item.message !== undefined).length,
    needs,
    key: digest(facts),
    savedKey: digest(papers.flatMap(({ itemId, state }) => (state === "saved" ? [itemId] : []))),
  };
};

/** The papers this exact thread and run asked for, across projects and restarts. Read only. */
export const paperJobStatus = (run: PaperRunRef) => papersForRun(run).pipe(Effect.map(jobStatusOf));

/** The run's status once nothing is `working`, or as it stands when patience runs out. */
export const waitForPaperJob = Effect.fn("Papers.waitForJob")(function* (
  run: PaperRunRef,
  patience: Duration.Input,
) {
  const settled = Effect.gen(function* () {
    while (true) {
      const status = yield* paperJobStatus(run);
      if (status.state !== "working") return status;
      yield* Effect.sleep("1 second");
    }
  });
  const done = yield* settled.pipe(Effect.timeoutOption(patience));
  return Option.isSome(done) ? done.value : yield* paperJobStatus(run);
});
