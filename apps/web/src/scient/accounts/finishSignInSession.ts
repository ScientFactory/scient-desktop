import type {
  AccountHandoffAccess,
  AccountHandoffAccessInput,
} from "@t3tools/contracts/scient/accounts";

type Details = Exclude<AccountHandoffAccess, { state: "unavailable" }>;
type Claim = Extract<Details, { state: "claimed" }>;
type Access = (action: AccountHandoffAccessInput["action"]) => Promise<AccountHandoffAccess | null>;

export type SignInView =
  | { kind: "checking" | "unavailable" | "stopped" | "ended" | "reconnecting" }
  | { kind: "review" | "opening" | "busy"; details: Details }
  | { kind: "viewing"; details: Claim };

function live(result: AccountHandoffAccess | null): result is Details {
  return (
    result !== null && result.state !== "unavailable" && Date.parse(result.expiresAt) > Date.now()
  );
}

function matches(result: AccountHandoffAccess | null, reviewed: Details): result is Claim {
  return (
    live(result) &&
    result.state === "claimed" &&
    result.site === reviewed.site &&
    result.profileName === reviewed.profileName &&
    result.expiresAt === reviewed.expiresAt &&
    (reviewed.state !== "claimed" ||
      (result.threadId === reviewed.threadId &&
        result.tabId === reviewed.tabId &&
        result.viewerKey === reviewed.viewerKey))
  );
}

/** Created by a person's Review click, bound to just that computer for its entire lifetime. */
export function reviewSignIn(access: Access, show: (view: SignInView) => void) {
  let reviewed: Details | null = null;
  let claim: Claim | null = null;
  let closed = false;
  let connected = true;
  let generation = 0;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(poll);
    clearTimeout(expiry);
    if (claim) void access("release");
  }

  function unavailable() {
    const kind = claim ? "ended" : "unavailable";
    close();
    show({ kind });
  }

  function stop() {
    if (closed) return;
    close();
    show({ kind: "stopped" });
  }

  function scheduleCheck() {
    poll = setTimeout(() => void check(), 2_000);
  }

  async function check() {
    if (closed || !claim || !connected) return;
    const current = generation;
    const result = await access("inspect");
    if (closed || current !== generation) return;
    if (result === null) {
      show({ kind: "reconnecting" });
    } else if (matches(result, claim)) {
      show({ kind: "viewing", details: claim });
    } else {
      // A different viewer may now own it. Never release on their behalf.
      claim = null;
      close();
      // The website may have accepted the login. Only the host can verify it.
      show({ kind: "ended" });
      return;
    }
    scheduleCheck();
  }

  function setConnected(next: boolean) {
    if (closed || connected === next) return;
    connected = next;
    generation++;
    clearTimeout(poll);
    if (!claim) return;
    if (connected) void check();
    else show({ kind: "reconnecting" });
  }

  async function open() {
    if (closed || !connected || !reviewed) return;
    if (!live(reviewed)) return unavailable();
    const expected = reviewed;
    reviewed = null;
    const current = generation;
    show({ kind: "opening", details: expected });
    const result = await access("claim");
    if (closed || !matches(result, expected)) {
      if (result?.state === "claimed") void access("release");
      if (!closed) unavailable();
      return;
    }
    claim = result;
    if (current !== generation) {
      show({ kind: "reconnecting" });
      if (connected) void check();
      return;
    }
    show({ kind: "viewing", details: claim });
    scheduleCheck();
  }

  show({ kind: "checking" });
  void access("inspect").then((result) => {
    if (closed) return;
    if (!live(result)) return unavailable();
    expiry = setTimeout(unavailable, Date.parse(result.expiresAt) - Date.now());
    if (result.state === "busy") return show({ kind: "busy", details: result });
    // Even a previous claim by this device needs a deliberate Open click.
    reviewed = result;
    show({ kind: "review", details: result });
  });
  return { open, stop, close, setConnected };
}
