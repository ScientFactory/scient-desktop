// @effect-diagnostics nodeBuiltinImport:off -- hash the verified job without storing its phone or sender id.
import * as NodeCrypto from "node:crypto";
import {
  type AccountHandoffAccess,
  type AccountHandoffAccessInput,
  type PreviewTabId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { Clock, DateTime, Effect } from "effect";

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
  owner?: SignInDevice & { readonly viewerKey: string };
  viewer?: AbortController;
}
interface ProtectedTab {
  readonly threadId: ThreadId;
  readonly tabId: PreviewTabId;
  readonly job: Job;
  readonly profileName: string;
  readonly permitted: Effect.Effect<boolean>;
  challenge?: Challenge;
  revoked?: true;
}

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
  tab.challenge?.viewer?.abort();
  delete tab.challenge;
};

/**
 * One instance per Accounts service. The URL has no environment, account, message, or credential.
 * The fragment only locates a live challenge. A claim additionally needs a trusted, authenticated
 * device. Restarting the host discards every claim; a recovered job must make a fresh challenge.
 */
export class PrivateSignIns {
  #jobs: readonly Job[] = [];
  readonly #tabs = new Map<string, ProtectedTab>();
  readonly #ordinary = new Map<string, Set<AbortController>>();

  jobs(jobs: readonly Job[]) {
    this.#jobs = jobs;
    for (const tab of this.#tabs.values()) {
      if (!jobs.some((job) => sameJob(job, tab.job))) {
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
      const jobNow = this.job(job);
      return (
        !tab.revoked &&
        this.#tabs.get(tabId) === tab &&
        jobNow !== undefined &&
        sameJob(jobNow, job)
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
        if (!challenge || !sameJob(tab.job, job) || !(yield* this.#live(tab, challenge))) continue;
        result.push({
          id: challenge.invitationId,
          url: DEFAULT_HOSTED_APP_URL + "/finish#" + challenge.locator,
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
      if (!tab || !challenge || !(yield* this.#live(tab, challenge))) return gone;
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
      if (input.action === "claim" && !challenge.owner)
        challenge.owner = { ...device, viewerKey: randomKey() };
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

  protected(tabId: string) {
    return this.#tabs.has(tabId);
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
