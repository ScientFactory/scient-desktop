import type { PreviewAutomationStatus, PreviewEvent, PreviewTabId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AccountsService } from "../AccountsService.ts";
import { previewInvoker } from "../agent/broker.ts";
import type { HeldCode, PrivateHistory } from "../agent/signInAttempts.ts";
import { keepPrivateUntil, showsTab } from "./keepPrivate.ts";

/** How long a held page's hand-off says it waits; the hold itself ends only once the tab is clear. */
const HELD_WAIT_MS = 10 * 60_000;

/** The browser's `accountHistory`: the tab's entry now (null: unreadable) and every entry it has. */
const TabHistory = Schema.Struct({
  entry: Schema.NullOr(Schema.Number),
  entries: Schema.Array(Schema.Number),
});
export const decodeTabHistory = Schema.decodeUnknownOption(TabHistory);

/**
 * Shows the tab's page clear of every code Scient typed in the tab: each emptied where it still
 * holds it, and nothing in the tab showing it. `here`: the page now, on whatever entry; otherwise
 * only a page on a private entry needs it. The entry it showed clear stops being private, and
 * entries gone from the tab's history go too; a closed tab is forgotten.
 */
const prove = Effect.fn("AccountsAgent.proveHistoryClear")(function* (
  tabId: PreviewTabId,
  held: PrivateHistory,
  here: boolean,
) {
  const { privateHistory } = yield* (yield* AccountsService).signInAttempts;
  const invoke = previewInvoker(yield* PreviewAutomationBroker, held.invocation, {
    updateCurrentTab: false,
  });
  const numbered = () => [...held.entries].filter((entry) => entry !== null);
  // Each read also tells the browser the entries no agent operation may run on.
  const read = Effect.suspend(() =>
    invoke<unknown>("accountHistory", { private: numbered() }, tabId),
  ).pipe(
    Effect.option,
    Effect.map((reply) => Option.getOrUndefined(Option.flatMap(reply, decodeTabHistory))),
  );
  const forget = () => {
    if (privateHistory.get(tabId) === held) privateHistory.delete(tabId);
  };
  const before = yield* read;
  if (before !== undefined)
    for (const entry of numbered()) if (!before.entries.includes(entry)) held.entries.delete(entry);
  const at = before?.entry ?? null;
  if (!here && at !== null && !held.entries.has(at) && !held.entries.has(null)) return true;
  for (const code of held.codes) {
    const cleared = yield* invoke("accountType", { ...code, text: "", clear: true }, tabId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (cleared) continue;
    const closed = yield* invoke<PreviewAutomationStatus>("status", {}, tabId).pipe(
      Effect.map((status) => !showsTab(status, tabId)),
      Effect.orElseSucceed(() => false),
    );
    if (closed) forget();
    return closed;
  }
  // Shown clear on the entry read before only if the tab is still on it.
  if (at !== null && (yield* read)?.entry === at) {
    held.entries.delete(at);
    yield* read;
  }
  if (held.entries.size === 0) forget();
  return true;
});

/**
 * Keeps the tab private and the person's, with a hand-off, until its page is shown clear; at once
 * when it is, with no hand-off. One hold per tab: while one runs, the tab stays private. True when
 * shown clear at once.
 */
const holdUntilClear = Effect.fn("AccountsAgent.holdHistoryUntilClear")(function* (
  tabId: PreviewTabId,
  held: PrivateHistory,
  here: boolean,
  waitMs: number,
) {
  if (held.holding) return false;
  held.holding = true;
  const services = yield* Effect.context<AccountsService | PreviewAutomationBroker>();
  const invoke = previewInvoker(yield* PreviewAutomationBroker, held.invocation, {
    updateCurrentTab: false,
  });
  return yield* keepPrivateUntil({
    tabId,
    threadId: held.invocation.threadId,
    accountId: held.accountId,
    accountName: held.accountName,
    site: new URL(held.codes[0]!.origin).host,
    reason:
      "The code Scient typed may still show in this tab. Clear it, leave the page or close the tab.",
    waitMs,
    settle: prove(tabId, held, here).pipe(
      Effect.tap((clear) =>
        Effect.sync(() => {
          if (clear) held.holding = false;
        }),
      ),
      Effect.provideContext(services),
    ),
    show: invoke("open", { tabId, reuseExistingTab: true, open: true }, tabId).pipe(Effect.ignore),
  });
});

/**
 * At the end of a code run in the person's tab: notes the codes Scient typed and the history
 * entries it typed them on, then keeps the tab private until its page now is shown clear. Those
 * entries stay private after, each until the tab is shown clear on it. True when clear at once.
 */
export const holdTypedCodes = Effect.fn("AccountsAgent.holdTypedCodes")(function* (
  tabId: PreviewTabId,
  typed: Omit<PrivateHistory, "entries" | "codes" | "holding"> & {
    readonly entries: ReadonlyArray<number | null>;
    readonly codes: ReadonlyArray<HeldCode>;
  },
  waitMs: number,
) {
  const { privateHistory } = yield* (yield* AccountsService).signInAttempts;
  const held = privateHistory.get(tabId) ?? {
    invocation: typed.invocation,
    accountId: typed.accountId,
    accountName: typed.accountName,
    entries: new Set<number | null>(),
    codes: [],
    holding: false,
  };
  for (const entry of typed.entries) held.entries.add(entry);
  held.codes.push(...typed.codes);
  privateHistory.set(tabId, held);
  return yield* holdUntilClear(tabId, held, true, waitMs);
});

/**
 * Whether the person's tab is private now for a page in its history that may show a code Scient
 * typed: a hold on it runs, or the tab is on such an entry and isn't shown clear there at once
 * (then held until it is). Read at the time of asking, not from navigation events.
 */
export const historyHeld = Effect.fn("AccountsAgent.historyHeld")(function* (tabId: PreviewTabId) {
  const { privateHistory } = yield* (yield* AccountsService).signInAttempts;
  const held = privateHistory.get(tabId);
  if (held === undefined) return false;
  if (held.holding) return true;
  const broker = yield* Effect.serviceOption(PreviewAutomationBroker);
  if (Option.isNone(broker)) return true;
  return !(yield* holdUntilClear(tabId, held, false, HELD_WAIT_MS).pipe(
    Effect.provideService(PreviewAutomationBroker, broker.value),
  ));
});

/**
 * Asks again as each such tab commits a navigation (Back, Forward, a reload or a page's own
 * `history.go`), so a hold starts before any agent asks; a closed tab is forgotten.
 */
export const watchPrivateHistory = (events: PubSub.Subscription<PreviewEvent>) =>
  PubSub.take(events).pipe(
    Effect.flatMap((event) =>
      event.type === "closed"
        ? Effect.gen(function* () {
            (yield* (yield* AccountsService).signInAttempts).privateHistory.delete(event.tabId);
          })
        : event.type === "navigated" || event.type === "failed"
          ? historyHeld(event.tabId).pipe(Effect.ignore)
          : Effect.void,
    ),
    Effect.forever,
  );
