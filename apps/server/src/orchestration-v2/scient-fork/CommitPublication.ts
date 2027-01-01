import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

export class CommitPublicationTransactionError extends Schema.TaggedError<CommitPublicationTransactionError>()(
  "CommitPublicationTransactionError",
  { message: Schema.String },
) {}
export const isCommitPublicationTransactionError = Schema.is(CommitPublicationTransactionError);

export type CommitAndPublish = <A, E, R>(
  transaction: Effect.Effect<A, E, R>,
  publish: (committed: A) => Effect.Effect<void>,
) => Effect.Effect<A, E | SqlError.SqlError | CommitPublicationTransactionError, R>;

/** T3 orders commits and publication. A nested transaction would publish a savepoint. */
export const requireOwnTransaction = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
    return yield* new CommitPublicationTransactionError({
      message: "EventSink publishing writes must own their SQL transaction.",
    });
  }
});
