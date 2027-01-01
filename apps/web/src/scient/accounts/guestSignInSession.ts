import { type GuestSignInInput, GuestSignInResult } from "@t3tools/contracts/scient/accounts";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";

import {
  initialSignInRequest,
  watchFinishSignInLinks,
  type SignInRequest,
} from "~/lib/finishSignInLink";

type Details = Extract<GuestSignInResult, { state: "pending" }>;
type Claim = Extract<GuestSignInResult, { state: "claimed" }>;
type End = "unavailable" | "ended" | "cancelled" | "finished" | "unconfirmed";
type Review = { details: Details; cancel: () => void; connected: () => void };

export type GuestView =
  | { kind: "checking" | "finishing" | End }
  | { kind: "busy"; retry: () => void }
  | (Review & { kind: "review" | "opening"; open: () => void })
  | (Review & { kind: "approval"; code: string })
  | { kind: "viewing"; details: Details; claim: Claim; cancel: () => void; finish: () => void };

const decode = Schema.decodeUnknownSync(GuestSignInResult);

async function send(input: GuestSignInInput) {
  try {
    const response = await fetch("/api/preview-stream/sign-in", {
      method: "POST",
      mode: "same-origin",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      cache: "no-store",
      keepalive: input.action === "release",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? decode(await response.json()) : null;
  } catch {
    // Neither response bodies nor decoding errors are suitable for the page or logs.
    return null;
  }
}

function start(request: SignInRequest, show: (view: GuestView) => void, onEnd: () => void) {
  const { locator } = request("inspect");
  const browserKey = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const access = (action: GuestSignInInput["action"]) => send({ locator, browserKey, action });
  let closed = false;
  let phase: GuestView["kind"] = "checking";
  let poll: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function end(kind: End) {
    if (closed) return;
    closed = true;
    onEnd();
    clearTimeout(poll);
    clearTimeout(expiry);
    if (
      phase === "viewing" ||
      phase === "approval" ||
      phase === "opening" ||
      kind === "unconfirmed"
    ) {
      void access("release");
    }
    phase = kind;
    show({ kind });
  }

  function cancel() {
    end("cancelled");
  }

  async function inspect() {
    phase = "checking";
    show({ kind: phase });
    const details = await access("inspect");
    if (phase !== "checking") return;
    if (details?.state === "busy") {
      phase = "busy";
      show({
        kind: phase,
        retry: () => {
          if (phase === "busy") void inspect();
        },
      });
      return;
    }
    if (details?.state !== "pending") return end("unavailable");
    reviewSignIn(details);
  }

  function reviewSignIn(details: Details) {
    const deadline = Date.parse(details.expiresAt);
    function live() {
      if (deadline > Date.now()) return true;
      end(phase === "finishing" ? "unconfirmed" : "ended");
      return false;
    }
    if (!live()) return;
    expiry = setTimeout(
      () => end(phase === "finishing" ? "unconfirmed" : "ended"),
      deadline - Date.now(),
    );

    function connected() {
      if ((phase !== "review" && phase !== "approval") || !live()) return;
      // Construct the fragment only on activation. It must never be an href in the DOM.
      cancel();
      window.location.replace(`${DEFAULT_HOSTED_APP_URL}/finish#${locator}`);
    }

    async function finish() {
      if (phase !== "viewing" || details.kind !== "new" || !live()) return;
      phase = "finishing";
      clearTimeout(poll);
      show({ kind: phase });
      const result = await access("finish");
      if (phase !== "finishing") return;
      end(result?.state === "finished" ? "finished" : "unconfirmed");
    }

    async function check(claim: Claim) {
      if (phase !== "viewing" || !live()) return;
      const result = await access("inspect");
      if (phase !== "viewing" || !live()) return;
      if (
        result?.state !== "claimed" ||
        result.threadId !== claim.threadId ||
        result.tabId !== claim.tabId ||
        result.viewerKey !== claim.viewerKey
      )
        return end("ended");
      poll = setTimeout(() => void check(claim), 2_000);
    }

    const review = { details, cancel, connected };
    async function claim() {
      if ((phase !== "opening" && phase !== "approval") || !live()) return;
      const result = await access("claim");
      if (phase !== "opening" && phase !== "approval") {
        // A release sent while opening can reach the host before the claim.
        if (result?.state === "claimed" || result?.state === "approval") void access("release");
        return;
      }
      if (!live()) return;
      if (result?.state === "approval" && details.kind !== "new") {
        phase = "approval";
        show({ kind: phase, ...review, code: result.code });
        poll = setTimeout(() => void claim(), 2_000);
      } else if (result?.state === "claimed") {
        phase = "viewing";
        show({ kind: phase, details, claim: result, cancel, finish });
        poll = setTimeout(() => void check(result), 2_000);
      } else {
        end("unavailable");
      }
    }

    function open() {
      if (phase !== "review" || !live()) return;
      phase = "opening";
      show({ kind: phase, ...review, open });
      void claim();
    }
    phase = "review";
    show({ kind: phase, ...review, open });
  }

  void inspect();
  return cancel;
}

/** Take the bootstrap fragment once, even when StrictMode rehearses the effect. */
export function watchGuestSignIn(show: (view: GuestView) => void) {
  let disposed = false;
  let cancel: (() => void) | undefined;
  let unwatch: (() => void) | undefined;
  function clear() {
    cancel?.();
    cancel = undefined;
  }
  function receive(request: SignInRequest | null) {
    clear();
    if (!request || window.location.protocol !== "https:") return show({ kind: "unavailable" });
    cancel = start(
      request,
      (view) => {
        if (!disposed) show(view);
      },
      () => {
        cancel = undefined;
      },
    );
  }
  function navigate() {
    if (window.location.pathname !== "/finish" || !window.location.hash) clear();
  }
  queueMicrotask(() => {
    if (disposed) return;
    receive(initialSignInRequest);
    window.addEventListener("pagehide", clear);
    window.addEventListener("popstate", navigate, true);
    unwatch = watchFinishSignInLinks(receive);
  });
  return () => {
    disposed = true;
    unwatch?.();
    window.removeEventListener("pagehide", clear);
    window.removeEventListener("popstate", navigate, true);
    clear();
  };
}
