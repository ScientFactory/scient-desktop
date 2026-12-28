// oxlint-disable effecttsgo/node-builtin-import -- random ids for new, isolated profiles.
import * as NodeCrypto from "node:crypto";
import {
  BrowserProfileId,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
} from "@t3tools/contracts/browserProfile";
import type {
  AccountSignInLinkInput,
  AccountSignInLinkResult,
} from "@t3tools/contracts/scient/accounts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ServerBrowser } from "../../../preview/ServerBrowser.ts";
import type { AccountsServiceShape } from "../AccountsService.ts";
import { signInSite } from "../../browser/IsolatedSignIn.ts";

export type LinkBrowser = Pick<
  ServerBrowser["Service"],
  "openIsolatedSignIn" | "canShareSignIn" | "clearProfile"
>;
const unavailable = { state: "unavailable" } as const;
const offline = { state: "offline" } as const;

export const ownerSignInLink = Effect.fn("Accounts.ownerSignInLink")(function* (
  accounts: AccountsServiceShape,
  browser: LinkBrowser,
  input: AccountSignInLinkInput,
  trusted: Effect.Effect<boolean>,
): Effect.fn.Return<AccountSignInLinkResult> {
  const { privateSignIns: registry } = yield* accounts.signInAttempts;
  if (input.action === "new") {
    const site = signInSite(input.url);
    if (!site || !browser.openIsolatedSignIn) return unavailable;
    if (!(yield* registry.available())) return offline;
    const tab = yield* browser.openIsolatedSignIn(input.url);
    if (!tab) return unavailable;
    const permitted = trusted.pipe(Effect.map((allowed) => allowed && tab.active()));
    const name = site.slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH);
    const save = Effect.gen(function* () {
      if (!(yield* permitted)) return undefined;
      const profileId = BrowserProfileId.make("profile-" + NodeCrypto.randomUUID());
      // Apply access controls before any session can become visible to agents.
      return yield* Effect.gen(function* () {
        yield* accounts.setControls({
          target: { type: "profile", profileId },
          access: "off",
          scriptSignIn: false,
        });
        yield* accounts.updateProfile({
          profileId,
          madeInScient: DateTime.formatIso(yield* DateTime.now),
        });
        if (!(yield* permitted) || !(yield* tab.save(profileId)) || !(yield* permitted))
          return undefined;
        yield* accounts.reportProfiles([{ profileId, name }]);
        return { state: "saved", profileId, name } as const;
      }).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.tap((result) =>
          result
            ? Effect.void
            : browser
                .clearProfile(profileId)
                .pipe(Effect.andThen(accounts.removeProfile(profileId)), Effect.ignore),
        ),
      );
    });
    return yield* registry.startFresh({
      threadId: tab.threadId,
      tabId: tab.tabId,
      site,
      profileName: name,
      permitted,
      fresh: { save, discard: tab.discard },
    });
  }
  const id = input.handoffId;
  if (input.action === "approve")
    return (yield* registry.approveCard(id, input.code)) ? { state: "approved" } : unavailable;
  if (input.action === "cancel") return registry.cancel(id) ? { state: "cancelled" } : unavailable;
  const existing = yield* registry.status(id);
  if (input.action === "status" || existing.state !== "unavailable") return existing;
  if (!(yield* registry.available())) return offline;
  const read = accounts.snapshot.pipe(
    Effect.map((state) => state.handoffs?.find((item) => item.handoffId === id)),
    Effect.orElseSucceed(() => undefined),
  );
  const card = yield* read;
  if (!card?.tabId || !browser.canShareSignIn?.(card.threadId, card.tabId)) return unavailable;
  const { tabId, threadId } = card;
  const permitted = Effect.gen(function* () {
    const live = yield* read;
    return (
      !!live &&
      live.threadId === threadId &&
      live.accountId === card.accountId &&
      live.tabId === tabId &&
      !(yield* accounts.handoffCancelled(id)) &&
      (yield* trusted) &&
      !!browser.canShareSignIn?.(threadId, tabId)
    );
  });
  if (!(yield* permitted)) return unavailable;
  yield* registry.shareCard(card, tabId, card.accountName, permitted);
  const result = yield* registry.status(id);
  if (result.state === "unavailable") registry.endCard(id);
  return result;
}, Effect.uninterruptible);
