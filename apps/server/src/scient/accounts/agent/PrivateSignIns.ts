// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- hash the verified job without storing its phone or sender id.
import * as NodeCrypto from "node:crypto";
import type {
  AccountHandoff,
  AccountSignInLinkResult,
  GuestSignInInput,
  GuestSignInResult,
  AccountHandoffAccess,
  AccountHandoffAccessInput,
} from "@t3tools/contracts/scient/accounts";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

/** The listener supplies these from its live Message Yourself jobs, never from an agent argument. */
interface Job {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly storeId: string;
  readonly self: string;
}
type Request = {
  readonly threadId: ThreadId;
  readonly runId?: RunId | undefined;
  readonly selfJob?: string;
};
const tagOf = (job: Job) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([job.threadId, job.runId, job.storeId, job.self]))
    .digest("hex");
export interface SignInDevice {
  readonly sessionId: string;
  readonly proofKeyThumbprint: string;
  /** Re-read the device grant while a live viewer is waiting for input. */
  readonly trusted?: Effect.Effect<boolean>;
}
interface Challenge {
  readonly handoffId: string;
  readonly site: string;
  readonly expiresAt: number;
  readonly locator: string;
  readonly invitationId: string;
  guest?: { browserKey: string; code: string; approved: boolean; failures: number };
  owner?: SignInDevice & { readonly viewerKey: string };
  viewer?: AbortController;
}
interface ProtectedTab {
  readonly threadId: ThreadId;
  readonly tabId: PreviewTabId;
  readonly job?: Job;
  readonly fresh?: FreshSignIn;
  readonly manual?: true;
  expiry?: () => void;
  readonly profileName: string;
  readonly permitted: Effect.Effect<boolean>;
  challenge?: Challenge;
  revoked?: true;
}

export interface FreshSignIn {
  readonly save: Effect.Effect<Extract<AccountSignInLinkResult, { state: "saved" }> | undefined>;
  readonly discard: () => void;
}
/** How long a link works, as the docs promise. */
const LINK_MS = 180_000;
const guestSession = (browserKey: string) =>
  "guest:" + NodeCrypto.createHash("sha256").update(browserKey).digest("hex");
const randomKey = () => NodeCrypto.randomBytes(32).toString("base64url");
// One controller per socket. The claim revokes sockets across multiple Effect scopes.
const socketLifetime = () => new AbortController();

const sameJob = (a: Job, b: Job) =>
  a.threadId === b.threadId && a.runId === b.runId && a.storeId === b.storeId && a.self === b.self;
const sameDevice = (a: SignInDevice | undefined, b: SignInDevice | undefined) =>
  a !== undefined &&
  b !== undefined &&
  a.sessionId === b.sessionId &&
  a.proofKeyThumbprint === b.proofKeyThumbprint;

export interface PrivateSignIn {
  /** False after Stop, an owner change, or a later attempt replacing this one. */
  readonly active: () => boolean;
  /** Check the same attempt and grants again after waiting on the person or the network. */
  readonly current: Effect.Effect<boolean>;
  readonly show: (handoffId: string, site: string, expiresAt: number) => void;
  readonly hide: (handoffId: string) => void;
  readonly finish: () => void;
}

const hide = (tab: ProtectedTab) => {
  tab.expiry?.();
  tab.challenge?.viewer?.abort();
  delete tab.challenge;
};

/** Each handoff owns at most one stream. A fresh browser must prove the link and
 * either receive separate confirmation or start in a brand new isolated profile. */
export class PrivateSignIns {
  #host: Effect.Effect<string | null> = Effect.succeed(null);
  #computer = "Scient";
  readonly #saving = new Map<string, Deferred.Deferred<AccountSignInLinkResult>>();
  #saved = new Map<string, Extract<AccountSignInLinkResult, { state: "saved" }>>();
  configure(host: Effect.Effect<string | null>, computer: string) {
    this.#host = host;
    this.#computer = computer;
  }
  #jobs: readonly Job[] = [];
  readonly #tabs = new Map<string, ProtectedTab>();
  /** The latest cards a person shared, by hand-off: what a visitor typed outlives their link. */
  readonly #shared = new Set<string>();
  readonly #ordinary = new Map<string, Set<AbortController>>();

  jobs(jobs: readonly Job[]) {
    this.#jobs = jobs;
    for (const tab of this.#tabs.values()) {
      const prior = tab.job;
      if (prior && !jobs.some((job) => sameJob(job, prior))) {
        tab.revoked = true;
        hide(tab);
      }
    }
  }

  job(scope: Request) {
    const found = this.#jobs.filter(
      (j) => j.threadId === scope.threadId && j.runId === scope.runId,
    );
    const job = found.length === 1 ? found[0] : undefined;
    return job && (!scope.selfJob || tagOf(job) === scope.selfJob) ? job : undefined;
  }

  jobTag(scope: Request) {
    const job = this.job(scope);
    return job && tagOf(job);
  }

  protect(tab: ProtectedTab): PrivateSignIn {
    const { tabId, job } = tab;
    const old = this.#tabs.get(tabId);
    if (old) hide(old);
    this.#tabs.set(tabId, tab);
    for (const viewer of this.#ordinary.get(tabId) ?? []) viewer.abort();
    const active = () => {
      const jobNow = job && this.job(job);
      return (
        !tab.revoked &&
        this.#tabs.get(tabId) === tab &&
        (!job || (jobNow !== undefined && sameJob(jobNow, job)))
      );
    };
    const current: ProtectedTab = tab;
    return {
      active,
      current: Effect.suspend(() =>
        tab.challenge ? this.#live(tab, tab.challenge) : Effect.succeed(active()),
      ),
      show(handoffId, site, expiresAt) {
        if (!active()) return;
        const prior = current.challenge;
        if (prior?.handoffId === handoffId && prior.site === site) return;
        hide(current);
        current.challenge = {
          handoffId,
          site,
          expiresAt,
          locator: randomKey(),
          invitationId: randomKey(),
        };
      },
      hide(handoffId) {
        if (current.challenge?.handoffId === handoffId) hide(current);
      },
      finish: () => {
        hide(current);
        if (this.#tabs.get(tabId) === current) this.#tabs.delete(tabId);
      },
    };
  }

  readonly #live = Effect.fn("Accounts.privateSignIns.live")(
    { self: this },
    function* (this: PrivateSignIns, tab: ProtectedTab, challenge: Challenge) {
      const allowed = yield* tab.permitted;
      // A release or a second claim can race the asynchronous device lookup.
      let owner: Challenge["owner"];
      let deviceTrusted: boolean;
      do {
        owner = challenge.owner;
        deviceTrusted = owner?.trusted ? yield* owner.trusted : true;
      } while (owner !== challenge.owner);
      const now = yield* Clock.currentTimeMillis;
      if (this.#tabs.get(tab.tabId) !== tab || tab.challenge !== challenge) return false;
      if (!deviceTrusted || !allowed || challenge.expiresAt <= now) {
        tab.revoked = true;
        hide(tab);
        if (tab.manual || tab.fresh) this.#tabs.delete(tab.tabId);
        tab.fresh?.discard();
        return false;
      }
      return true;
    },
  );

  readonly invitations = Effect.fn("Accounts.privateSignIns.invitations")(
    { self: this },
    function* (this: PrivateSignIns, job: Job) {
      const result: { id: string; url: string; expiresAt: number }[] = [];
      for (const tab of this.#tabs.values()) {
        const challenge = tab.challenge;
        if (
          !challenge ||
          !tab.job ||
          !sameJob(tab.job, job) ||
          !(yield* this.#live(tab, challenge))
        )
          continue;
        result.push({
          id: challenge.invitationId,
          url:
            (yield* this.link(challenge.locator)) ??
            DEFAULT_HOSTED_APP_URL + "/finish#" + challenge.locator,
          expiresAt: challenge.expiresAt,
        });
      }
      return result;
    },
  );

  readonly access = Effect.fn("Accounts.privateSignIns.access")(
    { self: this },
    function* (
      this: PrivateSignIns,
      input: AccountHandoffAccessInput,
      device?: SignInDevice,
    ): Effect.fn.Return<AccountHandoffAccess> {
      const gone = { state: "unavailable" } as const;
      if (!device) return gone;
      const tab = [...this.#tabs.values()].find(
        (entry) => entry.challenge?.locator === input.locator,
      );
      const challenge = tab?.challenge;
      if (!tab || tab.fresh || !challenge || !(yield* this.#live(tab, challenge))) return gone;
      const site = {
        site: challenge.site,
        profileName: tab.profileName,
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(challenge.expiresAt)),
      };
      if (challenge.owner && !sameDevice(challenge.owner, device))
        return { state: "busy", ...site } as const;
      if (input.action === "release") {
        challenge.viewer?.abort();
        delete challenge.viewer;
        delete challenge.owner;
      }
      if (input.action === "claim" && !challenge.owner) {
        delete challenge.guest;
        challenge.owner = { ...device, viewerKey: randomKey() };
      }
      if (!challenge.owner) return { state: "pending", ...site } as const;
      return {
        state: "claimed",
        ...site,
        threadId: tab.threadId,
        tabId: tab.tabId,
        viewerKey: challenge.owner.viewerKey,
      } as const;
    },
  );

  available() {
    return this.link("check").pipe(Effect.map(Boolean));
  }

  private link(locator: string) {
    return Effect.map(this.#host, (host) =>
      host && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host)
        ? "https://" + host + "/finish#" + locator
        : undefined,
    );
  }

  private byId(id: string) {
    return [...this.#tabs.values()].find((t) => t.challenge?.handoffId === id);
  }

  /** An ordinary chat remains local until the owner asks for a link. The card can wait much
   * longer than its link: the link ends by itself, and the card can make another. */
  readonly shareCard = Effect.fn("Accounts.privateSignIns.shareCard")(
    { self: this },
    function* (
      this: PrivateSignIns,
      card: AccountHandoff,
      tabId: PreviewTabId,
      profileName: string,
      permitted: Effect.Effect<boolean>,
    ) {
      const until = (yield* Clock.currentTimeMillis) + LINK_MS;
      if (this.byId(card.handoffId)) return;
      if (this.#tabs.has(tabId) || card.tabId !== tabId) return;
      const current: ProtectedTab = {
        manual: true,
        threadId: card.threadId,
        tabId,
        profileName,
        permitted,
      };
      const attempt = this.protect(current);
      attempt.show(card.handoffId, card.site, Math.min(Date.parse(card.expiresAt), until));
      current.expiry = this.#expire(card.handoffId);
      if (this.#shared.size >= 256) this.#shared.delete(this.#shared.keys().next().value!);
      this.#shared.add(card.handoffId);
    },
  );

  wasShared(id: string) {
    return this.#shared.has(id);
  }

  endCard(id: string) {
    const tab = this.byId(id);
    if (!tab || tab.fresh) return;
    hide(tab);
    if (tab.manual) this.#tabs.delete(tab.tabId);
  }

  // This link outlives the owner's RPC. Release even if neither browser comes back.
  #expire(id: string) {
    const timer = setTimeout(() => this.cancel(id), LINK_MS);
    timer.unref();
    return () => clearTimeout(timer);
  }

  readonly startFresh = Effect.fn("Accounts.startFresh")(
    { self: this },
    function* (
      this: PrivateSignIns,
      input: Pick<ProtectedTab, "threadId" | "tabId" | "profileName" | "permitted"> & {
        fresh: FreshSignIn;
        site: string;
      },
    ): Effect.fn.Return<AccountSignInLinkResult> {
      const id = NodeCrypto.randomUUID();
      const current: ProtectedTab = { ...input };
      const attempt = this.protect(current);
      attempt.show(id, input.site, (yield* Clock.currentTimeMillis) + LINK_MS);
      current.expiry = this.#expire(id);
      const result = yield* this.status(id);
      if (result.state !== "ready") this.cancel(id);
      return result;
    },
  );

  cancel(id: string) {
    const tab = this.byId(id);
    if (!tab) return false;
    tab.revoked = true;
    hide(tab);
    if (tab.manual || tab.fresh) this.#tabs.delete(tab.tabId);
    tab.fresh?.discard();
    return true;
  }

  readonly status = Effect.fn("Accounts.linkStatus")(
    { self: this },
    function* (this: PrivateSignIns, id: string): Effect.fn.Return<AccountSignInLinkResult> {
      const saving = this.#saving.get(id);
      if (saving) return yield* Deferred.await(saving);
      const saved = this.#saved.get(id);
      if (saved) return saved;
      const tab = this.byId(id),
        challenge = tab?.challenge;
      if (tab && challenge) {
        const url = yield* this.link(challenge.locator);
        if (url && (yield* this.#live(tab, challenge)))
          return {
            state: "ready",
            handoffId: id,
            url,
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(challenge.expiresAt)),
          };
      }
      // Finish can overtake either of the asynchronous lookups above.
      const concurrent = this.#saving.get(id);
      if (concurrent) return yield* Deferred.await(concurrent);
      return this.#saved.get(id) ?? { state: "unavailable" };
    },
  );

  private confirm(tab: ProtectedTab | undefined, code: string) {
    const challenge = tab?.challenge;
    const live = this.#live;
    return Effect.gen(function* () {
      const guest = challenge?.guest;
      if (
        !tab ||
        !challenge ||
        !guest ||
        guest.approved ||
        challenge.owner ||
        !(yield* live(tab, challenge)) ||
        guest !== challenge.guest ||
        challenge.owner ||
        guest.approved
      )
        return false;
      if (guest.code !== code) {
        if (++guest.failures >= 5) delete challenge.guest;
        return false;
      }
      guest.approved = true;
      return true;
    });
  }

  approveCard(id: string, code: string) {
    return this.confirm(this.byId(id), code);
  }
  approve(job: Job, code: string, invitationId: string) {
    return this.confirm(
      [...this.#tabs.values()].find(
        (t) => t.job && sameJob(t.job, job) && t.challenge?.invitationId === invitationId,
      ),
      code,
    );
  }

  readonly guest = Effect.fn("Accounts.guestSignIn")(
    { self: this },
    function* (this: PrivateSignIns, input: GuestSignInInput): Effect.fn.Return<GuestSignInResult> {
      const gone = { state: "unavailable" } as const;
      const tab = [...this.#tabs.values()].find((t) => t.challenge?.locator === input.locator);
      const challenge = tab?.challenge;
      if (!tab || !challenge || !(yield* this.#live(tab, challenge))) return gone;
      const { browserKey, action } = input;
      const sessionId = guestSession(browserKey);
      if (challenge.owner && challenge.owner.sessionId !== sessionId) return { state: "busy" };
      if (challenge.guest && challenge.guest.browserKey !== browserKey) return { state: "busy" };
      if (action === "release") {
        // Stop viewing consumes this link. It doesn't stop an ongoing sign-in
        // (the user may still complete it on the original computer).
        if (challenge.owner && tab.fresh) this.cancel(challenge.handoffId);
        else if (challenge.owner) this.endCard(challenge.handoffId);
        else delete challenge.guest;
        return gone;
      }
      if (action === "finish") {
        if (!tab.fresh || !challenge.owner) return gone;
        const id = challenge.handoffId;
        // Consume before the first write. No later input can race the saved profile.
        const pending = Deferred.makeUnsafe<AccountSignInLinkResult>();
        this.#saving.set(id, pending);
        hide(tab);
        const fresh = tab.fresh;
        return yield* fresh.save.pipe(
          Effect.map((saved) => {
            if (!saved) return gone;
            if (this.#saved.size >= 32) this.#saved.delete(this.#saved.keys().next().value!);
            this.#saved.set(id, saved);
            return { state: "finished" } as const;
          }),
          Effect.ensuring(
            Effect.suspend(() => {
              this.#saving.delete(id);
              this.#tabs.delete(tab.tabId);
              fresh.discard();
              return Deferred.succeed(pending, this.#saved.get(id) ?? gone);
            }),
          ),
          Effect.uninterruptible,
        );
      }
      if (!challenge.owner && action === "inspect")
        return {
          state: "pending",
          kind: tab.fresh ? "new" : tab.job ? "whatsapp" : "existing",
          site: challenge.site,
          computer: this.#computer,
          expiresAt: DateTime.formatIso(DateTime.makeUnsafe(challenge.expiresAt)),
        };
      if (!challenge.owner) {
        if (!tab.fresh) {
          const pending = (challenge.guest ??= {
            browserKey,
            code: String(NodeCrypto.randomInt(100_000_000)).padStart(8, "0"),
            approved: false,
            failures: 0,
          });
          if (!pending.approved) return { state: "approval", code: pending.code };
        }
        challenge.owner = { sessionId, proofKeyThumbprint: sessionId, viewerKey: randomKey() };
      }
      return {
        state: "claimed",
        threadId: tab.threadId,
        tabId: tab.tabId,
        viewerKey: challenge.owner.viewerKey,
      };
    },
  );

  guestView(threadId: string, tabId: string, viewerKey: string) {
    const sessionId = this.#tabs.get(tabId)?.challenge?.owner?.sessionId;
    return sessionId?.startsWith("guest:")
      ? this.view(threadId, tabId, { sessionId, viewerKey })
      : Effect.undefined;
  }

  // Keep a successful or uncertain handoff until close. Only the attempt which
  // reserved a clean tab can release it after a proven no-write response.
  readonly #details = new Map<string, string>();
  holdsDetails(tabId: string) {
    return this.#details.has(tabId);
  }
  holdDetails(tabId: string, token: string) {
    if (this.#tabs.has(tabId)) return false;
    this.#details.set(tabId, this.#details.has(tabId) ? "" : token);
    for (const viewer of this.#ordinary.get(tabId) ?? []) viewer.abort();
    return true;
  }
  releaseDetails(tabId: string, token?: string) {
    if (token === undefined || (token && this.#details.get(tabId) === token))
      this.#details.delete(tabId);
  }
  protected(tabId: string) {
    return this.holdsDetails(tabId) || this.#tabs.has(tabId);
  }

  /** Someone on another device was let in and is using this tab. */
  claimed(tabId: string) {
    return this.#tabs.get(tabId)?.challenge?.owner !== undefined;
  }

  /** A recording is an ordinary viewer too. Revoke both before the first private frame. */
  ordinaryView(tabId: string) {
    if (this.protected(tabId)) return undefined;
    const viewer = socketLifetime();
    const viewers = this.#ordinary.get(tabId) ?? new Set<AbortController>();
    viewers.add(viewer);
    this.#ordinary.set(tabId, viewers);
    viewer.signal.addEventListener(
      "abort",
      () => {
        viewers.delete(viewer);
        if (!viewers.size) this.#ordinary.delete(tabId);
      },
      { once: true },
    );
    return {
      signal: viewer.signal,
      private: false,
      expiresAt: undefined,
      close: () => viewer.abort(),
    };
  }

  /** Register before attachment, including ordinary viewers, to close the check/attach race. */
  readonly view = Effect.fn("Accounts.privateSignIns.view")(
    { self: this },
    function* (
      this: PrivateSignIns,
      threadId: string,
      tabId: string,
      proof?: { readonly sessionId: string; readonly viewerKey: string },
    ) {
      const tab = this.#tabs.get(tabId);
      if (!tab) return proof ? undefined : this.ordinaryView(tabId);
      const challenge = tab.challenge;
      if (
        !proof ||
        !challenge ||
        tab.threadId !== threadId ||
        !(yield* this.#live(tab, challenge)) ||
        !challenge.owner ||
        challenge.owner.sessionId !== proof.sessionId ||
        challenge.owner.viewerKey !== proof.viewerKey
      )
        return undefined;
      const viewer = socketLifetime();
      // Reconnecting replaces the old socket, even on the same phone.
      challenge.viewer?.abort();
      challenge.viewer = viewer;
      return {
        signal: viewer.signal,
        private: true,
        expiresAt: challenge.expiresAt,
        close: () => {
          viewer.abort();
          if (challenge.viewer === viewer) delete challenge.viewer;
        },
      };
    },
  );
}
