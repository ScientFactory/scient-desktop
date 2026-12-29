import {
  AccountsError,
  type PersonalDetailsInput,
  type PersonalDetailsResult,
  privateDetail,
} from "@t3tools/contracts/scient/accounts";
import { sealPageSecrets } from "@t3tools/shared/scientPageSeal";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { AccountsServiceShape } from "./AccountsService.ts";

// Only options known before reading the book can describe a non-private operation.
// Mixed lists, reveals, removals, releases and delivery all stay out of usage events.
export function ordinaryDetailAction(input: PersonalDetailsInput) {
  if (input.action === "suggest" || input.action === "remember")
    return !privateDetail(input.place.kind);
  return input.action === "save" && !privateDetail(input.fields.kind);
}

// The fourth component of previewRuntimeTabId is the server tab being reserved.
const runtimeTab = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Tuple([Schema.String, Schema.String, Schema.NullOr(Schema.String), Schema.String]),
  ),
);

const stale = () =>
  new AccountsError({
    reason: "conflict",
    message: "Select the field again in Scient on this computer.",
  });

/**
 * The desktop bridge forwards an opaque delivery. A review can only produce a masked
 * ID or a thumbnail. A fill separately re-reads the approved revision and reserves
 * the tab before anything can be passed to the browser. Keep deliberate owner reveal
 * in the manager separate from this path.
 */
export const handoffDetail = Effect.fn("Accounts.handoffDetail")(function* (
  input: PersonalDetailsInput,
  result: PersonalDetailsResult,
  key: Buffer | undefined,
  attempts: AccountsServiceShape["signInAttempts"],
) {
  if (input.action === "release") {
    (yield* attempts).privateSignIns.releaseDetails(input.tabId, input.token);
    return result;
  }
  if (input.action !== "insert") return result;
  const { target, id, token, tabId, revision } = input;
  const item = result.items.find((row) => row.id === id);
  if (
    !key ||
    !result.value ||
    !item ||
    item.kind === "private" ||
    item.kind !== target.kind ||
    result.revision !== revision ||
    (target.review && !privateDetail(item.kind))
  )
    return yield* stale();
  const runtime = runtimeTab(target.runtime);
  const site = URL.parse(target.origin);
  if (
    runtime._tag === "None" ||
    runtime.value[3] !== tabId ||
    !site ||
    site.origin !== target.origin ||
    !/^https?:$/.test(site.protocol)
  )
    return yield* stale();
  const value = Redacted.value(result.value);
  const sealed = sealPageSecrets(
    key,
    {
      offer: "detail-v1",
      at: yield* Clock.currentTimeMillis,
      ...target,
      id,
      revision,
      token,
      tabId,
    },
    target.review && item.kind === "id"
      ? "•••• " + value.slice(Math.max(1, value.length - 3))
      : value,
  );
  if (!sealed) return yield* stale();
  if (!target.review && (!input.projectId || !item.projects.includes(input.projectId))) {
    if (!(yield* attempts).privateSignIns.holdDetails(tabId, token))
      return yield* new AccountsError({
        reason: "denied",
        message: "Finish signing in before filling this field.",
      });
  }
  return { revision, items: [], delivery: Redacted.make(sealed) };
});
