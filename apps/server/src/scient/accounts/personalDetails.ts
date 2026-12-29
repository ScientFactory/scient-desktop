// oxlint-disable-next-line effecttsgo/node-builtin-import -- Server-generated opaque record revisions.
import * as NodeCrypto from "node:crypto";
import {
  AccountsError,
  type DetailSummary,
  privateDetail,
  type DetailPlace,
  type PersonalDetailsInput,
  type PersonalDetailsResult,
} from "@t3tools/contracts/scient/accounts";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import * as Redacted from "effect/Redacted";

import * as Semaphore from "effect/Semaphore";
import type { AccountPersistence } from "./AccountPersistence.ts";
import {
  detailStorage,
  invalidDetail as invalid,
  validDetail,
  type DetailIndex as Book,
  type StoredDetail,
} from "./detailStorage.ts";
import { normalize } from "@t3tools/shared/scientDetailField";
import {
  rankDetails,
  type DetailContext,
  type FieldHint,
} from "@t3tools/shared/scientDetailSuggestions";
function placeKey({ origin, profileId, label, kind, task, projectId }: DetailPlace) {
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        origin,
        profileId,
        kind,
        label.trim().toLowerCase(),
        ...(task || projectId ? [task?.trim().toLowerCase() ?? "", projectId ?? ""] : []),
      ]),
    )
    .digest("hex");
}
const conflict = () =>
  new AccountsError({
    reason: "conflict",
    message: "Personal details changed. Reload before making another change.",
  });
function summary({ ref: _, ...fields }: StoredDetail): DetailSummary {
  return fields;
}
function view(book: Book) {
  const remembered = [...new Set(book.preferences.map((row) => row.id))];
  return {
    revision: book.revision,
    items: book.items.map(summary),
    ...(remembered.length ? { remembered } : {}),
  };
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
  const { read, write, loadValue } = detailStorage(store);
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
        if (input.action === "list") return view(book);

        const prior = "id" in input ? book.items.find((row) => row.id === input.id) : undefined;
        if (
          book.revision !== input.revision &&
          !(input.action === "save" && prior && prior.version === input.version)
        )
          return yield* conflict();
        if ("id" in input && input.id !== undefined && !prior) return yield* conflict();
        if (
          (input.action === "show" || input.action === "insert") &&
          prior &&
          (input.action === "show" || prior.kind !== "private")
        )
          return {
            revision: book.revision,
            items: book.items.map(summary),
            value: Redacted.make(yield* loadValue(prior)),
          };
        const items = [...book.items];
        const values = new Map<string, string>();
        let kept =
          input.action === "remove" || input.action === "forget"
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
          if (prior && prior.kind !== input.fields.kind) return yield* invalid();
          if (!prior && !input.value) return yield* invalid();
          const ref = !prior || input.value ? NodeCrypto.randomUUID() : prior.ref;
          const row = {
            ...input.fields,
            ref,
            version: NodeCrypto.randomUUID(),
            id: prior?.id ?? NodeCrypto.randomUUID(),
          };
          if (privateDetail(row.kind) && row.projects.length) return yield* invalid();
          if (input.value) {
            const raw = Redacted.value(input.value);
            const value = ["email", "name", "phone"].includes(row.kind) ? raw.trim() : raw;
            if (!validDetail(row, value)) return yield* invalid();
            values.set(ref, value);
          }
          if (prior) items[items.indexOf(prior)] = row;
          else items.push(row);
        } else if (input.action === "remove" && prior) items.splice(items.indexOf(prior), 1);
        else if (input.action === "renameCard") {
          const to = input.to.trim();
          if (to === input.from || (!input.from.includes(" / ") && to.includes(" / ")))
            return yield* invalid();
          let changed = false;
          for (const [index, item] of items.entries()) {
            const matches = (name: string) =>
              name === input.from ||
              (!input.from.includes(" / ") && name.startsWith(input.from + " / "));
            if (!item.cards.some(matches)) continue;
            const cards = [
              ...new Set(
                item.cards.flatMap((name) =>
                  !matches(name)
                    ? [name]
                    : to
                      ? [to + name.slice(input.from.length)]
                      : input.from.includes(" / ")
                        ? [input.from.split(" / ")[0]!]
                        : [],
                ),
              ),
            ];
            if (cards.some((name) => name.length > 100)) return yield* invalid();
            items[index] = { ...item, cards, version: NodeCrypto.randomUUID() };
            changed = true;
          }
          if (!changed) return yield* conflict();
        } else if (input.action !== "forget" || !prior) return yield* invalid();
        const next: Book = {
          format: 2,
          preferences: kept,
          revision: NodeCrypto.randomUUID(),
          items,
        };
        customLabels = undefined;
        yield* write(book, next, values);
        return view(next);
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
      visibleAccounts?: ReadonlySet<string>;
      visibleProfiles?: ReadonlySet<string>;
      informationProfile?: string | undefined;
      type?: string | undefined;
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
          if (options.type && row.kind !== options.type) return false;
          const path = options.informationProfile;
          if (
            path !== undefined &&
            !(path === ""
              ? !row.cards.length
              : row.cards.some((name) => name === path || name.startsWith(path + " / ")))
          )
            return false;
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
          const { hint, context } = suggestion;
          // Browser memory is for interactive ordering only. A weak hint cannot break an agent tie.
          const ranked = rankDetails(best, hint, { ...context, preferred: undefined }).filter(
            (row) => !row.conflict,
          );
          const top = ranked[0];
          // Account, profile and host signals can order the alternatives but never select the only answer.
          best = ranked
            .filter((row) => row.semanticScore === top?.semanticScore)
            .map((row) => row.item);
          reason = top?.reason ?? reason ?? "purpose_mismatch";
        }
        const only =
          best.length === 1 && offset === 0 && (options.id || terms.size || suggestion)
            ? best[0]
            : undefined;
        const value = only ? yield* loadValue(only) : undefined;
        return {
          ...(reason ? { reason } : {}),
          count: best.length,
          matches: best.slice(offset, offset + 8).map((row) => ({
            id: row.id,
            kind: row.kind,
            label: row.label,
            cards: row.cards,
            purpose: row.purpose,
            ...(options.visibleAccounts
              ? { accountIds: row.accounts.filter((id) => options.visibleAccounts?.has(id)) }
              : {}),
            ...(options.visibleProfiles
              ? { browserProfileIds: row.profiles.filter((id) => options.visibleProfiles?.has(id)) }
              : {}),
            ...(value !== undefined ? { value } : {}),
          })),
        };
      }),
    );
  return { run, find };
}
export type PersonalDetailsStore = ReturnType<typeof makePersonalDetails>;
