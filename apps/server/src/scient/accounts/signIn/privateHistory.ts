import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AccountsService } from "../AccountsService.ts";
import { previewInvoker } from "../agent/broker.ts";
import type { HeldCode, PrivateHistory } from "../agent/signInAttempts.ts";
import { keepPrivateUntil, showsTab } from "./keepPrivate.ts";

/** How long a held page's hand-off says it waits; the hold itself ends only once the tab is clear. */
const HELD_WAIT_MS = 10 * 60_000;

// History can outlive the job. Keep its original binding even if a different run is now active.
const historyInvoker = (
  broker: PreviewAutomationBroker["Service"],
  held: Pick<PrivateHistory, "invocation" | "persistent">,
) =>
  previewInvoker(broker, held.invocation, {
    guardedSignIn: true,
    updateCurrentTab: false,
    persistent: held.persistent && { scientPersistentKey: held.persistent.scientPersistentKey },
  });

/**
 * The browser's `accountHistory`, which owns the tab's marks: its entry and main-frame document now
 * (null: unreadable), whether it is in a private place, and whether any is left.
 */
export const decodeTabHistory = Schema.decodeUnknownOption(
  Schema.Struct({
    entry: Schema.NullOr(Schema.Number),
    document: Schema.NullOr(Schema.String),
    private: Schema.Boolean,
    marked: Schema.Boolean,
  }),
);

/**
 * Shows the tab's page clear of every code Scient typed in it. `here`: the page now, wherever it
 * is; otherwise only one in a private place. The browser unmarks the entry and document shown
 * clear; with none left, or the tab closed, the tab is forgotten.
 */
const prove = Effect.fn("AccountsAgent.proveHistoryClear")(function* (
  tabId: PreviewTabId,
  held: PrivateHistory,
  here: boolean,
) {
  const { privateHistory } = yield* (yield* AccountsService).signInAttempts;
  const invoke = historyInvoker(yield* PreviewAutomationBroker, held);
  const read = (input: object) =>
    invoke<unknown>("accountHistory", input, tabId).pipe(
      Effect.option,
      Effect.map((reply) => Option.getOrUndefined(Option.flatMap(reply, decodeTabHistory))),
    );
  const forget = () => {
    if (privateHistory.get(tabId) === held) privateHistory.delete(tabId);
  };
  const closed = invoke<PreviewAutomationStatus>("status", {}, tabId).pipe(
    Effect.map((status) => !showsTab(status, tabId)),
    Effect.tap((gone) =>
      Effect.sync(() => {
        if (gone) forget();
      }),
    ),
    Effect.orElseSucceed(() => false),
  );
  let before = yield* read(held.unsure ? { everywhere: true } : {});
  // A browser with no marks on a tab still held lost them (a reconnect): every page is private.
  if (before?.marked === false) before = yield* read({ everywhere: true });
  if (held.persistent && !before) return yield* closed;
  if (before !== undefined) held.unsure = false;
  if (!here && before?.private === false) return true;
  for (const code of held.codes) {
    const cleared = yield* invoke("accountType", { ...code, text: "", clear: true }, tabId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!cleared) return yield* closed;
  }
  // Shown clear on the entry and in the document read before only if the tab is still on them.
  const after = yield* read({
    clean: { entry: before?.entry ?? null, document: before?.document ?? null },
  });
  if (held.persistent && !after) return yield* closed;
  if (after?.marked === false) forget();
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
  const invoke = historyInvoker(yield* PreviewAutomationBroker, held);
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
    show: invoke(
      "open",
      {
        tabId,
        reuseExistingTab: true,
        open: true,
        ...(held.persistent ? { profileId: held.persistent.profileId } : {}),
      },
      tabId,
    ).pipe(Effect.ignore),
  });
});

/**
 * At the end of a code run in the person's tab: has the browser mark the history entries and
 * documents Scient typed codes in (`null`: unreadable, so every page), notes the codes, then keeps
 * the tab private until its page now is shown clear. The marked places stay private after, each
 * until shown clear there. True when clear at once.
 */
export const holdTypedCodes = Effect.fn("AccountsAgent.holdTypedCodes")(function* (
  tabId: PreviewTabId,
  typed: Omit<PrivateHistory, "codes" | "unsure" | "holding"> & {
    readonly entries: ReadonlyArray<number | null>;
    readonly documents: ReadonlyArray<string>;
    readonly codes: ReadonlyArray<HeldCode>;
  },
  waitMs: number,
) {
  const { privateHistory } = yield* (yield* AccountsService).signInAttempts;
  const prior = privateHistory.get(tabId);
  if (
    prior &&
    (prior.persistent?.scientPersistentKey !== typed.persistent?.scientPersistentKey ||
      prior.persistent?.profileId !== typed.persistent?.profileId)
  )
    return false;
  const entries = typed.entries.filter((entry) => entry !== null);
  const marked = yield* historyInvoker(yield* PreviewAutomationBroker, typed)(
    "accountHistory",
    {
      mark: { entries, documents: typed.documents },
      everywhere: entries.length < typed.entries.length,
    },
    tabId,
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  const held = privateHistory.get(tabId) ?? {
    invocation: typed.invocation,
    ...(typed.persistent ? { persistent: typed.persistent } : {}),
    accountId: typed.accountId,
    accountName: typed.accountName,
    codes: [],
    unsure: false,
    holding: false,
  };
  held.codes.push(...typed.codes);
  held.unsure ||= !marked;
  privateHistory.set(tabId, held);
  return yield* holdUntilClear(tabId, held, true, waitMs);
});

/**
 * Whether the person's tab is private now for a page in its history that may show a code Scient
 * typed: a hold on it runs, or the tab is in a private place and isn't shown clear there at once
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
 * Before Scient itself reads the person's tab: whether its page now is shown clear of the codes
 * typed in it. A page loaded anew where one went in is private too until then, its address
 * included. Unlike `historyHeld`, a page that isn't clear starts no hold: nobody asked to see it.
 */
export const historyClear = Effect.fn("AccountsAgent.historyClear")(function* (
  tabId: PreviewTabId,
) {
  const { privateHistory } = yield* (yield* AccountsService).signInAttempts;
  const held = privateHistory.get(tabId);
  return held === undefined || (!held.holding && (yield* prove(tabId, held, false)));
});
