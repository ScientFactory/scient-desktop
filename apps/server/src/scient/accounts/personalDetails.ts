// oxlint-disable-next-line effecttsgo/node-builtin-import -- Server-generated opaque record revisions.
import * as NodeCrypto from "node:crypto";
import {
  AccountsError,
  DetailSummary,
  privateDetail,
  type DetailPlace,
  type PersonalDetailsInput,
  type PersonalDetailsResult,
} from "@t3tools/contracts/scient/accounts";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  type AccountPersistence,
  decodePrivateJson,
  encodePrivateJson,
} from "./AccountPersistence.ts";

import { normalize } from "@t3tools/shared/scientDetailField";
import {
  rankDetails,
  type DetailContext,
  type FieldHint,
} from "@t3tools/shared/scientDetailSuggestions";
function placeKey({ origin, profileId, label, kind }: DetailPlace) {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([origin, profileId, kind, label.trim().toLowerCase()]))
    .digest("hex");
}
const key = "personal-details-v1";
const Book = Schema.Struct({
  format: Schema.Literal(1),
  preferences: Schema.optional(
    Schema.Array(Schema.Struct({ key: Schema.String, id: Schema.String })),
  ),
  revision: Schema.String,
  items: Schema.Array(Schema.Struct({ ...DetailSummary.fields, value: Schema.String })),
});
type Book = typeof Book.Type;
const invalid = () =>
  new AccountsError({
    reason: "invalid-input",
    message: "Check the detail and its size. Private details cannot be shared with agents.",
  });
const conflict = () =>
  new AccountsError({
    reason: "conflict",
    message: "Personal details changed. Reload before making another change.",
  });
function summary({ value: _, ...fields }: Book["items"][number]) {
  return fields;
}
function valid(item: Book["items"][number]) {
  if (privateDetail(item.kind) && item.projects.length) return false;
  if (item.kind === "signature")
    return (
      item.value.length <= 360000 &&
      /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(item.value)
    );
  if (["email", "name", "phone"].includes(item.kind) && /[\r\n]/.test(item.value)) return false;
  return !!item.value.trim() && item.value.length <= 8000;
}
const words = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

export function makePersonalDetails(store: AccountPersistence["Service"]) {
  // Share the same serialized read/modify/write across sockets and agent lookups.
  const lock = Semaphore.makeUnsafe(1);
  const read = Effect.gen(function* () {
    const sealed = yield* store.read(key);
    if (Option.isNone(sealed)) return { format: 1, revision: "empty", items: [] } satisfies Book;
    const book = yield* decodePrivateJson(Book, sealed.value);
    if (!book.items.every(valid)) return yield* invalid();
    return book;
  });
  // Never cache values. An edit invalidates this cheap negative filter under the writer lock.
  let customLabels: Set<string> | undefined;
  const run = (input: PersonalDetailsInput): Effect.Effect<PersonalDetailsResult, AccountsError> =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (input.action === "release") return { revision: "released", items: [] };
        if (
          input.action === "suggest" &&
          input.place.kind === "text" &&
          customLabels &&
          !customLabels.has(normalize(input.place.label))
        )
          return { revision: "no-match", items: [] };
        const book: Book = yield* read;
        customLabels ??= new Set(
          book.items.filter((item) => item.kind === "text").map((item) => normalize(item.label)),
        );
        const preferences = book.preferences ?? [];
        if (input.action === "suggest") {
          const preferred = preferences.find((row) => row.key === placeKey(input.place))?.id;
          return {
            revision: book.revision,
            items: book.items
              .filter(
                (item) =>
                  item.kind === input.place.kind &&
                  (item.kind !== "text" || normalize(item.label) === normalize(input.place.label)),
              )
              .map(summary),
            ...(preferred ? { preferred } : {}),
          };
        }
        if (input.action === "list")
          return { revision: book.revision, items: book.items.map(summary) };

        const prior = book.items.find((row) => row.id === input.id);
        if (
          book.revision !== input.revision &&
          !(input.action === "save" && prior && prior.version === input.version)
        )
          return yield* conflict();
        if (input.id !== undefined && !prior) return yield* conflict();
        if (
          (input.action === "show" || input.action === "insert") &&
          prior &&
          (input.action === "show" || prior.kind !== "private")
        )
          return {
            revision: book.revision,
            items: book.items.map(summary),
            value: Redacted.make(prior.value),
          };
        const items = [...book.items];
        let kept =
          input.action === "remove"
            ? preferences.filter((row) => row.id !== input.id)
            : preferences;
        if (
          input.action === "remember" &&
          prior &&
          prior.kind === input.place.kind &&
          !privateDetail(prior.kind)
        ) {
          const fingerprint = placeKey(input.place);
          kept = [
            { id: prior.id, key: fingerprint },
            ...preferences.filter((row) => row.key !== fingerprint),
          ].slice(0, 256);
        } else if (input.action === "save") {
          // Never reclassify an existing private value through metadata edits.
          const value = input.value ? Redacted.value(input.value) : prior?.value;
          const row = {
            ...input.fields,
            version: NodeCrypto.randomUUID(),
            id: prior?.id ?? NodeCrypto.randomUUID(),
            value: ["email", "name", "phone"].includes(input.fields.kind)
              ? (value?.trim() ?? "")
              : (value ?? ""),
          };
          if ((prior && prior.kind !== row.kind) || !valid(row)) return yield* invalid();
          if (prior) items[items.indexOf(prior)] = row;
          else items.push(row);
        } else if (input.action === "remove" && prior) items.splice(items.indexOf(prior), 1);
        else return yield* invalid();
        const next: Book = {
          format: 1,
          preferences: kept,
          revision: NodeCrypto.randomUUID(),
          items,
        };
        const bytes = yield* encodePrivateJson(Book, next);
        if (Redacted.value(bytes).length > 4000000 || items.length > 1000) return yield* invalid();
        customLabels = undefined;
        yield* Effect.uninterruptible(store.write(key, bytes));
        return { revision: next.revision, items: items.map(summary) };
      }),
    );
  // Only deliberately shared text can cross the agent boundary. No linked account or profile data.
  const find = (
    projectId: ProjectId,
    query: string,
    options: {
      id?: string | undefined;
      suggestion?:
        | { hint: FieldHint; context: DetailContext; place?: DetailPlace | undefined }
        | undefined;
      offset?: number | undefined;
      accountId?: string | undefined;
      profileId?: string | undefined;
    } = {},
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const terms = new Set(words(query).filter((term) => !["my", "for", "the"].includes(term)));
        const offset = options.offset ?? 0;
        const book: Book = yield* read;
        // A missing qualifier must not silently fall back to a different role.
        let best = book.items.filter((row) => {
          if (privateDetail(row.kind) || !row.projects.includes(projectId)) return false;
          if (options.id && row.id !== options.id) return false;
          if (options.accountId && !row.accounts.some((id) => id === options.accountId))
            return false;
          if (options.profileId && !row.profiles.some((id) => id === options.profileId))
            return false;
          const tags = new Set(words([row.kind, row.label, ...row.cards, row.purpose].join(" ")));
          return [...terms].every((word) => tags.has(word));
        });
        const suggestion = options.suggestion;
        let reason: string | undefined = best.length ? undefined : "none_shared_here";
        if (suggestion) {
          const { place, hint, context } = suggestion;
          const preferred = place
            ? book.preferences?.find((row) => row.key === placeKey(place))?.id
            : undefined;
          const ranked = rankDetails(best, hint, { ...context, preferred }).filter(
            (row) => !row.conflict,
          );
          const top = ranked[0];
          best = ranked.filter((row) => row.score === top?.score).map((row) => row.item);
          reason = top?.reason ?? reason ?? "purpose_mismatch";
        }
        return {
          ...(reason ? { reason } : {}),
          count: best.length,
          matches: best.slice(offset, offset + 8).map((row) => ({
            id: row.id,
            kind: row.kind,
            label: row.label,
            cards: row.cards,
            purpose: row.purpose,
            ...(best.length === 1 && (options.id || terms.size || suggestion)
              ? { value: row.value }
              : {}),
          })),
        };
      }),
    );
  return { run, find };
}
export type PersonalDetailsStore = ReturnType<typeof makePersonalDetails>;
