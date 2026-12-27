import { expect, it } from "vite-plus/test";

import {
  securePageHeaderRules,
  unspecifiedAddressRules,
  userAgentRule,
  type RequestRule,
} from "./sessionRequestRules.ts";
import {
  answerWithRules,
  rewriteRequestHeaders,
  setTunnelBeforeRequest,
  watchBeforeRequest,
  watchRequestOutcomes,
  type BeforeRequestSession,
} from "./sessionWebRequest.ts";

type Details = Electron.OnBeforeRequestListenerDetails;
type Respond = (response: Electron.CallbackResponse) => void;

const TUNNEL_URLS = ["http", "https", "ws", "wss"].flatMap((scheme) => [
  `${scheme}://0.0.0.0/*`,
  `${scheme}://[::]/*`,
]);

/**
 * A session as Electron keeps one before-request listener: a filter it refuses as Chromium's
 * pattern parser does (a wildcard over an IP literal, a missing path) throws, leaving the
 * listener before it registered.
 */
function session() {
  let filter: string[] | null = null;
  let listener: ((details: Details, respond: Respond) => void) | undefined;
  const parses = (pattern: string) => {
    const match = /^(\*|https?|wss?):\/\/([^/]+)\/.*$/.exec(pattern);
    if (!match) return false;
    const host = match[2]!;
    return !(host.startsWith("*.") && (host.slice(2).startsWith("[") || /^\d/.test(host.slice(2))));
  };
  const fake = {
    webRequest: {
      onBeforeRequest: (next: { urls: string[] } | null, handler?: typeof listener) => {
        if (next && !next.urls.every(parses)) throw new Error("Invalid url pattern");
        filter = next?.urls ?? null;
        listener = next ? handler : undefined;
      },
    },
  } as unknown as BeforeRequestSession;
  return {
    fake,
    filter: () => filter,
    /** A request as Chromium sends it here: only one the filter covers reaches the listener. */
    send(url: string) {
      const covered = filter?.some((pattern) => {
        const [scheme, rest] = pattern.split("://") as [string, string];
        const host = rest.slice(0, rest.indexOf("/"));
        const target = new URL(url);
        return (
          (scheme === "*" || `${scheme}:` === target.protocol) &&
          (host.startsWith("*.")
            ? target.hostname === host.slice(2) || target.hostname.endsWith(host.slice(1))
            : target.hostname === host)
        );
      });
      if (!covered || !listener) return undefined;
      let answer: Electron.CallbackResponse | undefined;
      listener({ url, method: "GET" } as Details, (response) => (answer = response));
      return answer;
    },
  };
}

const tunnel = {
  urls: TUNNEL_URLS,
  handle: (details: Details, respond: Respond) => {
    const url = new URL(details.url);
    if (url.protocol === "ws:" || url.protocol === "wss:") return respond({ cancel: true });
    url.hostname = "localhost";
    respond({ redirectURL: url.toString() });
  },
  rules: unspecifiedAddressRules,
};

it("keeps every tunnel scheme's redirect while a watch shares the session's listener", () => {
  const browser = session();
  setTunnelBeforeRequest(browser.fake, tunnel);
  const seen: string[] = [];
  const stop = watchBeforeRequest(browser.fake, ["https://example.com/*"], (details) => {
    seen.push(details.url);
    throw new Error("a watcher's own failure");
  });
  for (const scheme of ["http", "https"])
    for (const host of ["0.0.0.0", "[::]"])
      expect(browser.send(`${scheme}://${host}:5173/app`)).toEqual({
        redirectURL: `${scheme}://localhost:5173/app`,
      });
  for (const scheme of ["ws", "wss"])
    for (const host of ["0.0.0.0", "[::]"])
      expect(browser.send(`${scheme}://${host}:5173/socket`)).toEqual({ cancel: true });
  expect(browser.send("https://example.com/password")).toEqual({});
  expect(seen).toContain("https://example.com/password");
  stop();
  expect(browser.filter()).toEqual(TUNNEL_URLS);
  setTunnelBeforeRequest(browser.fake, null);
  expect(browser.filter()).toBeNull();
});

it("undoes a watch Electron refuses, the tunnel's patterns whole", () => {
  const browser = session();
  setTunnelBeforeRequest(browser.fake, tunnel);
  expect(() => watchBeforeRequest(browser.fake, ["https://*.[2001:db8::1]/*"], () => {})).toThrow();
  expect(browser.filter()).toEqual(TUNNEL_URLS);
  expect(browser.send("http://0.0.0.0:3000/")).toEqual({ redirectURL: "http://localhost:3000/" });
  // The refused watch isn't kept: a later valid one registers alongside the tunnel only.
  const stop = watchBeforeRequest(browser.fake, ["https://[2001:db8::1]/*"], () => {});
  expect(browser.filter()).toEqual([...TUNNEL_URLS, "https://[2001:db8::1]/*"]);
  stop();
});

it("runs every header rewrite on one listener, in order, and stops with the last", () => {
  type Listener = (
    details: { url: string; requestHeaders: Record<string, string> },
    respond: (answer: { requestHeaders?: Record<string, string> }) => void,
  ) => void;
  let current: { urls: string[]; listener: Listener } | null = null;
  const fake = {
    webRequest: {
      onBeforeSendHeaders: (filter: { urls: string[] } | null, listener?: Listener) => {
        current = filter ? { urls: filter.urls, listener: listener! } : null;
      },
    },
  } as unknown as Parameters<typeof rewriteRequestHeaders>[0];
  const send = () => {
    let answer = {};
    current!.listener({ url: "https://a.test/", requestHeaders: { base: "1" } }, (given) => {
      answer = given;
    });
    return answer;
  };
  const stopBrowser = rewriteRequestHeaders(fake, {
    urls: ["https://*/*"],
    rewrite: (_, headers) => ({ ...headers, agent: "scient" }),
    rules: [],
  });
  const stopFailing = rewriteRequestHeaders(fake, {
    urls: ["https://*/*"],
    rewrite: () => {
      throw new Error("its own failure");
    },
    rules: [],
  });
  const stopLater = rewriteRequestHeaders(fake, {
    urls: ["https://*/*"],
    rewrite: (_, headers) => ({ ...headers, agent: "later", extra: "1" }),
    rules: [],
  });
  expect(send()).toEqual({ requestHeaders: { base: "1", agent: "later", extra: "1" } });
  stopLater();
  stopFailing();
  expect(send()).toEqual({ requestHeaders: { base: "1", agent: "scient" } });
  stopBrowser();
  expect(current).toBeNull();
});

it("gives a session that runs extensions its rules in place of listeners, and takes them back", async () => {
  const live = new Set<string>();
  const on = (name: string) => (filter: unknown, listener?: unknown) =>
    void (filter && listener ? live.add(name) : live.delete(name));
  const fake = {
    webRequest: {
      onBeforeRequest: on("request"),
      onBeforeSendHeaders: on("headers"),
      onCompleted: on("completed"),
      onErrorOccurred: on("failed"),
    },
  } as unknown as Parameters<typeof answerWithRules>[0];
  rewriteRequestHeaders(fake, {
    urls: ["https://*/*"],
    rewrite: () => undefined,
    rules: securePageHeaderRules({ "sec-ch-ua": "x" }),
  });
  watchRequestOutcomes(fake, { urls: ["https://*/*"], look: () => {} });
  expect([...live].sort()).toEqual(["completed", "failed", "headers"]);

  const given: number[] = [];
  const stop = await answerWithRules(fake, async (rules) => void given.push(rules.length));
  expect([...live]).toEqual([]);
  // The tunnel's part arrives as rules too, and a watcher, which no rule can be, is refused.
  await setTunnelBeforeRequest(fake, tunnel);
  expect(given).toEqual([2, 4]);
  expect([...live]).toEqual([]);
  expect(() => watchBeforeRequest(fake, ["https://example.com/*"], () => {})).toThrow("extensions");
  stop();
  expect([...live].sort()).toEqual(["completed", "failed", "headers", "request"]);

  // Rules that can't be given end it by themselves: Scient's listeners answer again, and it says so.
  const lost: unknown[] = [];
  await answerWithRules(
    fake,
    async (rules) => {
      if (rules.length < 4) throw new Error("refused");
    },
    (cause) => void lost.push(cause),
  );
  expect([...live]).toEqual([]);
  await setTunnelBeforeRequest(fake, null);
  expect([...live].sort()).toEqual(["completed", "failed", "headers"]);
  expect(lost).toMatchObject([{ message: "refused" }]);

  // A change while the first rules are on their way: the listeners stay until it is in force too.
  const sent: number[] = [];
  const during: string[][] = [];
  const started = answerWithRules(fake, async (rules) => {
    sent.push(rules.length);
    if (sent.length === 1) void setTunnelBeforeRequest(fake, tunnel);
    await Promise.resolve();
    during.push([...live].sort());
  });
  (await started)();
  expect(sent).toEqual([2, 4]);
  expect(during[1]).toEqual(["completed", "failed", "headers", "request"]);
  await expect(answerWithRules(fake, () => Promise.reject(new Error("no")))).rejects.toThrow();
  expect([...live].sort()).toEqual(["completed", "failed", "headers", "request"]);
});

it("writes its rules for the addresses its listeners answer", () => {
  const matches = (rule: RequestRule | undefined, url: string) =>
    new RegExp(rule?.condition.regexFilter ?? "$^").test(url);
  const [secure, local] = securePageHeaderRules({ a: "1" });
  expect(secure?.condition.urlFilter).toBe("|https://");
  for (const url of [
    "http://localhost/",
    "http://localhost:5173/a",
    "http://app.localhost:3000",
    "http://127.0.0.1:8080/x",
    "http://[::1]:3000/",
    "http://user@127.9.9.9/",
  ])
    expect([url, matches(local, url)]).toEqual([url, true]);
  for (const url of [
    "http://example.com/",
    "http://localhost.evil.test/",
    "http://127.0.0.1.evil.test/",
    "http://evil.test/?http://localhost/",
  ])
    expect([url, matches(local, url)]).toEqual([url, false]);
  expect(userAgentRule("https://accounts.google.com/", "E").condition.urlFilter).toBe(
    "|https://accounts.google.com/",
  );

  const [redirect, refuse] = unspecifiedAddressRules;
  const sent = (url: string) =>
    redirect?.action.type === "redirect"
      ? url.replace(
          new RegExp(redirect.condition.regexFilter ?? "$^"),
          redirect.action.redirect.regexSubstitution.replaceAll(/\\(\d)/g, "$$$1"),
        )
      : url;
  expect(sent("http://0.0.0.0:5173/app?x=1")).toBe("http://localhost:5173/app?x=1");
  expect(sent("https://u:p@[::]/")).toBe("https://u:p@localhost/");
  expect(sent("http://0.0.0.0")).toBe("http://localhost");
  expect(sent("http://0.0.0.0.evil.test/")).toBe("http://0.0.0.0.evil.test/");
  expect(matches(refuse, "ws://0.0.0.0:5173/socket")).toBe(true);
  expect(matches(refuse, "wss://[::]/")).toBe(true);
  expect(matches(refuse, "ws://example.com/0.0.0.0")).toBe(false);
});
