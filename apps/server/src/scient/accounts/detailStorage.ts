// oxlint-disable-next-line effecttsgo/node-builtin-import -- Immutable value names for copy-on-write.
import * as NodeCrypto from "node:crypto";
import { AccountsError, DetailSummary, privateDetail } from "@t3tools/contracts/scient/accounts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
  type AccountPersistence,
  decodePrivateJson,
  encodePrivateJson,
} from "./AccountPersistence.ts";

// Keep the original entry point. An older reader rejects format 2 instead of
// creating a parallel writable copy with stale grants.
const key = "personal-details-v1";
const mirror = "personal-details-v2-index";
const pending = "personal-details-v2-pending";
const Preferences = Schema.Array(Schema.Struct({ key: Schema.String, id: Schema.String }));
const Legacy = Schema.Struct({
  format: Schema.Literal(1),
  revision: Schema.String,
  preferences: Schema.optional(Preferences),
  items: Schema.Array(Schema.Struct({ ...DetailSummary.fields, value: Schema.String })),
});
const Ref = Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/u));
const Index = Schema.Struct({
  format: Schema.Literal(2),
  revision: Schema.String,
  preferences: Preferences,
  items: Schema.Array(Schema.Struct({ ...DetailSummary.fields, ref: Ref })),
});
const Stored = Schema.Union([Legacy, Index]);
export type DetailIndex = typeof Index.Type;
export type StoredDetail = DetailIndex["items"][number];
export const invalidDetail = () =>
  new AccountsError({
    reason: "invalid-input",
    message: "Check the detail and its size. Private details cannot be shared with agents.",
  });
const unavailable = () =>
  new AccountsError({
    reason: "unavailable",
    message: "This saved detail is unavailable. Check the local vault.",
  });
export function validDetail(item: DetailSummary, value: string) {
  if (privateDetail(item.kind) && item.projects.length) return false;
  if (item.kind === "signature")
    return (
      value.length <= 360000 &&
      /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value)
    );
  if (["email", "name", "phone"].includes(item.kind) && /[\r\n]/.test(value)) return false;
  return !!value.trim() && value.length <= 8000;
}
const names = (ref: string) =>
  ["personal-details-v2-a-" + ref, "personal-details-v2-b-" + ref] as const;
const empty: DetailIndex = { format: 2, revision: "empty", preferences: [], items: [] };

// Called under the details writer lock. Only the index commits a new set of
// permissions. Invalidate its old mirror before publication so a failed read
// can never restore an earlier sharing decision.
export function detailStorage(store: AccountPersistence["Service"]) {
  const readJson = Effect.fn("DetailStorage.readJson")(function* <A, E>(
    name: string,
    schema: Schema.Codec<A, E>,
  ) {
    const result = yield* store.read(name);
    if (Option.isNone(result)) return yield* unavailable();
    return yield* decodePrivateJson(schema, result.value);
  });
  const loadValue = Effect.fn("DetailStorage.loadValue")(function* (item: StoredDetail) {
    const [a, b] = names(item.ref);
    const load = Effect.fn("DetailStorage.load")(function* (name: string) {
      const value = yield* readJson(name, Schema.String);
      if (!validDetail(item, value)) return yield* unavailable();
      return value;
    });
    return yield* load(a).pipe(
      Effect.catch(() =>
        Effect.gen(function* () {
          const value = yield* load(b);
          yield* store.write(a, yield* encodePrivateJson(Schema.String, value)).pipe(Effect.ignore);
          return value;
        }),
      ),
    );
  });
  const clean = Effect.fn("DetailStorage.clean")(function* (
    book: DetailIndex,
    refs: readonly string[],
  ) {
    const keep = new Set(book.items.map((item) => item.ref));
    for (const ref of refs)
      if (!keep.has(ref)) for (const name of names(ref)) yield* store.remove(name);
    yield* store.remove(pending);
  });
  const write = (before: DetailIndex, book: DetailIndex, values: ReadonlyMap<string, string>) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const bytes = yield* encodePrivateJson(Index, book);
        if (Redacted.value(bytes).length > 4000000 || book.items.length > 1000)
          return yield* invalidDetail();
        const live = new Set(book.items.map((row) => row.ref));
        const refs = [
          ...values.keys(),
          ...before.items.filter((row) => !live.has(row.ref)).map((row) => row.ref),
        ];
        if (refs.length)
          yield* store.write(pending, yield* encodePrivateJson(Schema.Array(Ref), refs));
        for (const [ref, value] of values) {
          const payload = yield* encodePrivateJson(Schema.String, value);
          for (const name of names(ref)) yield* store.write(name, payload);
        }
        yield* store.remove(mirror);
        yield* store.write(key, bytes);
        // A post-commit failure must not invite a duplicate save. Repair on read.
        yield* store.write(mirror, bytes).pipe(Effect.ignore);
        if (refs.length) yield* clean(book, refs).pipe(Effect.ignore);
      }),
    );
  const read = Effect.gen(function* () {
    const hasMirror = yield* store.exists(mirror);
    const stored =
      !(yield* store.exists(key)) && !hasMirror
        ? empty
        : yield* readJson(key, Stored).pipe(
            Effect.catch((error) =>
              Effect.gen(function* () {
                if (!hasMirror) return yield* error;
                const recovered = yield* readJson(mirror, Index);
                yield* store.write(key, yield* encodePrivateJson(Index, recovered));
                return recovered;
              }),
            ),
          );
    const current = stored.format === 2 ? stored : empty;
    // A damaged cleanup list concerns abandoned files only. Never block unrelated reads or
    // substitute an older index while reclaiming them.
    yield* Effect.gen(function* () {
      if (yield* store.exists(pending))
        yield* clean(current, yield* readJson(pending, Schema.Array(Ref)));
    }).pipe(Effect.ignore);
    if (stored.format === 2) {
      if (!hasMirror && stored.revision !== "empty")
        yield* store.write(mirror, yield* encodePrivateJson(Index, stored)).pipe(Effect.ignore);
      return stored;
    }
    const values = new Map<string, string>();
    const items: StoredDetail[] = [];
    for (const { value, ...item } of stored.items) {
      if (!validDetail(item, value)) return yield* invalidDetail();
      const ref = NodeCrypto.randomUUID();
      values.set(ref, value);
      items.push({ ...item, ref });
    }
    const migrated: DetailIndex = {
      format: 2,
      revision: stored.revision,
      items,
      preferences: stored.preferences ?? [],
    };
    yield* write(empty, migrated, values);
    return migrated;
  });
  return { read, write, loadValue };
}
