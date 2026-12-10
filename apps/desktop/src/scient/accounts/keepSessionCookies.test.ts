import * as NodeEvents from "node:events";
import type { Cookie, Session } from "electron";
import { describe, expect, it, vi } from "vite-plus/test";
import { keepSessionCookies, keptCookie } from "./keepSessionCookies.ts";
import { makeInsertTracker } from "./mainInserts.ts";

const sessionCookie: Cookie = {
  name: "shibsession",
  value: "value",
  domain: "idp.example.ac.il",
  hostOnly: true,
  path: "/idp",
  secure: true,
  httpOnly: true,
  sameSite: "no_restriction",
  session: true,
};

function fakeSession() {
  const cookies = Object.assign(new NodeEvents.EventEmitter(), {
    set: vi.fn(() => Promise.resolve()),
    flushStore: vi.fn(() => Promise.resolve()),
  });
  return cookies as typeof cookies & Session["cookies"];
}

describe("keepSessionCookies", () => {
  it("gives a session cookie an expiry and keeps everything else about it", () => {
    expect(keptCookie(sessionCookie, 1_000)).toEqual({
      url: "https://idp.example.ac.il/idp",
      name: "shibsession",
      value: "value",
      path: "/idp",
      secure: true,
      httpOnly: true,
      sameSite: "no_restriction",
      expirationDate: 1_000 + 90 * 24 * 60 * 60,
    });
  });

  it("saves a new session cookie once, and leaves stored or removed cookies alone", () => {
    const cookies = fakeSession();
    keepSessionCookies({ cookies });
    cookies.emit("changed", {}, sessionCookie, "inserted", false);
    cookies.emit("changed", {}, { ...sessionCookie, session: false }, "inserted", false);
    cookies.emit("changed", {}, sessionCookie, "explicit", true);
    expect(cookies.set).toHaveBeenCalledTimes(1);
  });
});

describe("the Main insert tracker", () => {
  it("vouches only for times since it started, and raises that floor as it forgets sites", () => {
    const tracker = makeInsertTracker(100, 2);
    tracker.record("a.test", 200);
    tracker.record("b.test", 300);
    expect(tracker.touchedSince(["a.test"], 150)).toBe(true);
    expect(tracker.touchedSince(["a.test"], 250)).toBe(false);
    expect(tracker.touchedSince(["c.test"], 50)).toBe(true);
    tracker.record("c.test", 400);
    expect(tracker.touchedSince(["a.test"], 150)).toBe(true);
    expect(tracker.touchedSince(["a.test"], 250)).toBe(false);
    expect(tracker.touchedSince(["b.test"], 250)).toBe(true);
  });
});
