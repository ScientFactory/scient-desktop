import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { cookieValueDigest } from "@t3tools/shared/scientCookieWriteBack";
import type { CDPSession, Page } from "playwright-core";

import {
  accountsWorldDispatch,
  clearAccountCookies,
  typeAccountValue,
  waitForAccountPage,
  writeAccountCookie,
} from "./browserOperations.ts";

it("does not start an unlimited load or a settle delay beyond the account request budget", async () => {
  const waited: number[] = [];
  const page = {
    waitForLoadState: async (_state: string, { timeout }: { timeout: number }) => {
      waited.push(timeout);
    },
    waitForTimeout: async (ms: number) => {
      waited.push(ms);
    },
  } as unknown as Page;
  await waitForAccountPage(page, { loadMs: 0 }, 100);
  expect(waited).toEqual([]);
  await waitForAccountPage(page, { loadMs: 3000 }, 150);
  expect(waited).toEqual([150]);
  await expect(waitForAccountPage(page, { loadMs: 0, settleMs: 1000 }, 100)).rejects.toMatchObject({
    name: "TimeoutError",
  });
  expect(waited).toEqual([150]);
});

/** A tab's jar over CDP: `jar` is what Network.getCookies answers; writes are recorded. */
const cdpWith = (jar: Array<Record<string, unknown>>) => {
  const writes: string[] = [];
  const cdp = {
    send: async (method: string) => {
      if (method === "Network.getCookies") return { cookies: jar };
      writes.push(method);
      return {};
    },
  } as unknown as CDPSession;
  return { cdp, writes };
};

const slot = {
  name: "sid",
  value: "synthetic-old",
  domain: "hours.example.test",
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "Lax",
};
const write = {
  url: "https://hours.example.test/",
  name: "sid",
  path: "/",
  expected: cookieValueDigest("synthetic-old"),
  sameSite: "lax",
};

describe("writeAccountCookie", () => {
  it("writes nothing over a slot that is no longer the Secure, HttpOnly one Scient read", async () => {
    // regression: only the value was compared, so a same-value cookie a page made readable was replaced.
    const { cdp, writes } = cdpWith([{ ...slot, httpOnly: false }]);
    expect(await writeAccountCookie(cdp, write)).toEqual({ outcome: "changed" });
    expect(writes).toEqual([]);
    const unchanged = cdpWith([slot]);
    expect(await writeAccountCookie(unchanged.cdp, write)).toEqual({ outcome: "lost" });
    expect(unchanged.writes).toEqual(["Network.deleteCookies"]);
  });

  it("writes nothing over a slot the site tightened to Strict with the same value", async () => {
    // regression: SameSite was left out of the compare, so the tightened slot was replaced.
    const { cdp, writes } = cdpWith([{ ...slot, sameSite: "Strict" }]);
    expect(await writeAccountCookie(cdp, write)).toEqual({ outcome: "changed" });
    expect(writes).toEqual([]);
  });
});

describe("clearAccountCookies", () => {
  it("ends a session on any host of a Sign out target, and no other site's", async () => {
    const jar = ["idp.example.edu", ".example.edu", "other.edu", "accounts.google.com"].map(
      (domain) => ({ ...slot, domain }),
    );
    const deleted: string[] = [];
    const cdp = {
      send: async (method: string, input: { domain: string }) => {
        // What the browser would send to https://example.edu/: never a sibling host's own cookie.
        if (method === "Network.getCookies") return { cookies: [jar[1]] };
        if (method === "Network.getAllCookies") return { cookies: jar };
        deleted.push(input.domain);
        return {};
      },
    } as unknown as CDPSession;
    const urls = ["https://example.edu/"];
    await clearAccountCookies(cdp, { urls });
    expect(new Set(deleted)).toEqual(new Set([".example.edu"]));
    // regression: the university's own sign-in host kept its session.
    await clearAccountCookies(cdp, { urls, sites: ["example.edu"] });
    expect(new Set(deleted)).toEqual(new Set([".example.edu", "idp.example.edu"]));
  });
});

describe("typeAccountValue", () => {
  const before = process.env.DEBUG;
  afterEach(() => {
    if (before === undefined) delete process.env.DEBUG;
    else process.env.DEBUG = before;
  });

  /** A tab whose accounts world says the secret went in, as long as Scient got as far as typing it. */
  const page = {} as Page;
  const cdp = {
    send: async (method: string) =>
      method === "Page.getFrameTree"
        ? { frameTree: { frame: { id: "frame", loaderId: "load" } } }
        : method === "Page.createIsolatedWorld"
          ? { executionContextId: 1 }
          : { result: { value: true } },
  } as unknown as CDPSession;
  const typeSecret = () =>
    typeAccountValue(page, cdp, {
      origin: "https://example.com",
      selector: "#password",
      text: "synthetic-secret",
      clear: true,
      secret: true,
    });

  it("checks control again after finding the Accounts world, before sending the value", async () => {
    let changed = false;
    const scripts: string[] = [];
    const session = {
      send: async (method: string, params?: { expression?: string }) => {
        if (method === "Page.getFrameTree") changed = true;
        if (params?.expression) scripts.push(params.expression);
        return cdp.send(method as Parameters<CDPSession["send"]>[0], params as never);
      },
    } as unknown as CDPSession;
    await expect(
      typeAccountValue(
        page,
        session,
        {
          origin: "https://example.test",
          selector: "#field",
          text: "synthetic-value",
          clear: true,
        },
        false,
        () => null,
        () => {
          if (changed) throw new Error("Control changed");
        },
      ),
    ).rejects.toThrow("Control changed");
    expect(scripts.join(" ")).not.toContain("synthetic-value");
  });

  it.each([
    { fails: "stalls past its deadline", error: "The page could not be read in time." },
    { fails: "leaves with its document", error: "Execution context was destroyed." },
  ])("doesn't say nothing was typed when the typing script $fails", async ({ error }) => {
    let typed = 0;
    const session = {
      send: async (method: string, params?: { expression?: string }) => {
        if (method === "Runtime.evaluate" && params?.expression?.includes("synthetic-value")) {
          typed += 1;
          throw new Error(error);
        }
        return cdp.send(method as Parameters<CDPSession["send"]>[0], params as never);
      },
    } as unknown as CDPSession;
    // regression: a person arriving after the value was sent read as nothing typed, so the same
    // code could be typed and submitted again.
    await expect(
      typeAccountValue(
        page,
        session,
        {
          origin: "https://example.test",
          selector: "#field",
          text: "synthetic-value",
          clear: true,
        },
        false,
        () => null,
        () => {
          if (typed > 0) throw new Error("Control changed");
        },
      ),
    ).rejects.toThrow("could not be filled");
    expect(typed).toBe(1);
  });

  it("gives a page that never answers ten seconds to take the value", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const stalled = { send: () => new Promise(() => {}) } as unknown as CDPSession;
      let failed = false;
      void typeAccountValue(page, stalled, {
        origin: "https://example.test",
        selector: "#field",
        text: "",
        clear: true,
      }).catch(() => void (failed = true));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(failed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(failed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("types no secret while any setting of DEBUG turns on a Playwright log", async () => {
    for (const setting of ["pw*", "*protocol", "pw:prot*", "pw:server:channel", "x, *"]) {
      process.env.DEBUG = setting;
      await expect(typeSecret(), setting).rejects.toThrow("Browser debugging is on");
    }
    for (const setting of ["", "express:*", "pw:*,-pw:*"]) {
      process.env.DEBUG = setting;
      await expect(typeSecret(), setting).resolves.toEqual({});
    }
  });
});

describe("accountsWorldDispatch", () => {
  it("looks three seconds for an answer to a code, and waits thirty for a request it sent", async () => {
    const send = async (onPress: (emit: (request: object) => void) => void) => {
      const listeners: Array<(request: object) => void> = [];
      let waited = 0;
      const page = {
        on: (event: string, listener: (request: object) => void) =>
          void (event === "request" && listeners.push(listener)),
        off: () => undefined,
        waitForTimeout: async (ms: number) => void (waited += ms),
      } as unknown as Page;
      const cdp = {
        send: async (method: string, params?: { expression?: string }) => {
          if (method === "Page.getFrameTree")
            return { frameTree: { frame: { id: "frame", loaderId: "load" } } };
          if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
          if (method !== "Runtime.evaluate") return { nodes: [] };
          if (params?.expression?.includes('return "submitted"')) {
            onPress((request) => listeners.forEach((listener) => listener(request)));
            return { result: { value: "submitted" } };
          }
          return { result: { value: false } };
        },
      } as unknown as CDPSession;
      const outcome = await accountsWorldDispatch(page, cdp, {
        world: "accounts",
        mode: "explicit",
        origin: "https://example.test",
        instance: "field",
        document: 1,
      });
      return { outcome, waited };
    };
    expect(await send(() => undefined)).toEqual({
      outcome: { unanswered: "silent" },
      waited: 3_000,
    });
    expect(await send((emit) => emit({ resourceType: () => "fetch" }))).toEqual({
      outcome: { unanswered: "in flight" },
      waited: 30_000,
    });
  });
});
