import { WordPoint } from "@t3tools/contracts/scientOffice";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { OfficeStore, type WordContextScope } from "../../../scient/office/OfficeStore.ts";

export const WordContextResult = Schema.Struct({
  documents: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      version: Schema.String,
      saved: Schema.Boolean,
      saveProblem: Schema.optionalKey(Schema.String),
      editors: Schema.Array(
        Schema.Struct({
          visible: Schema.Boolean,
          waitingDrafts: Schema.Int,
          pending: Schema.Boolean,
          selectionStale: Schema.optionalKey(Schema.Boolean),
          selection: Schema.optionalKey(
            Schema.Struct({
              from: WordPoint,
              to: WordPoint,
              text: Schema.String,
              handle: Schema.optionalKey(Schema.String),
            }),
          ),
        }),
      ),
    }),
  ),
});

export const wordContext = Effect.fn("ScientOfficeToolkit.context")(function* (
  scope: WordContextScope,
  path?: string,
) {
  const store = yield* OfficeStore;
  const open = yield* store.context(scope, path);
  return {
    documents: open.map(({ path, version, status, editors }) => ({
      path,
      version,
      saved: status.saved,
      ...(status.saveProblem === undefined ? {} : { saveProblem: status.saveProblem }),
      editors,
    })),
  };
});
