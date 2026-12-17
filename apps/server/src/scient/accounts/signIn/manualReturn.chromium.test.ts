import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import { chromium, type Browser } from "playwright-core";
import { profileDetectionScript, type ProfileDetection } from "../agent/profileDetection.ts";
import { sessionState } from "../checkAccounts.ts";
import { signInDetectionScript, type SignInDetection } from "./detection.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(() => browser.close());

const menu = `<button aria-expanded="false" aria-controls="user">My account</button>
  <div id="user" hidden><a href="/login/logout.php">התנתקות</a></div>`;
// Moodle core/user_menu before the first click. Bootstrap has not set aria-expanded yet.
const moodle = (version: "4.5" | "5.0") => `<div class="dropdown show">
  <a href="#" role="button" id="user-menu-toggle" ${version === "4.5" ? "data-toggle" : "data-bs-toggle"}="dropdown"
     aria-label="User menu" aria-haspopup="true" aria-controls="user-action-menu" class="btn dropdown-toggle">
    <span class="userbutton">Reader</span>
  </a>
  <div id="user-action-menu" class="dropdown-menu dropdown-menu-${version === "4.5" ? "right" : "end"}" style="display:none">
    <div id="usermenu-carousel" class="carousel slide"><div class="carousel-inner">
      <div id="carousel-item-main" role="menu" class="carousel-item active">
        <a href="/login/logout.php" class="dropdown-item" role="menuitem" tabindex="-1">Log out</a>
      </div>
    </div></div>
  </div>
</div>`;
const detect = async (body: string) => {
  const tab = await browser.newPage();
  try {
    await tab.route("**/*", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    await tab.goto("https://portal.example.com/my/");
    return {
      interactive: await tab.evaluate<SignInDetection>(signInDetectionScript),
      profile: await tab.evaluate<ProfileDetection>(profileDetectionScript),
    };
  } finally {
    await tab.close();
  }
};

it("reads a page between two loads, which has no body yet", async () => {
  const tab = await browser.newPage();
  try {
    await tab.evaluate("document.body.remove()");
    // regression: the reader threw here, mid-redirect, during a real sign-in.
    const seen = await tab.evaluate<SignInDetection>(signInDetectionScript);
    expect(seen).toMatchObject({ username: null, password: null, signedIn: false });
  } finally {
    await tab.close();
  }
});

it("follows a home page's Sign in past its sign-up and newsletter boxes", async () => {
  const home = (form: string) => detect(`<a href="/login">Sign in</a>${form}`);
  for (const form of [
    '<form action="/signup" aria-label="Sign up for Example"><input type="email" name="user_email"></form>',
    '<form action="/newsletter/subscribe"><input type="email"></form>',
    '<form action="/auth/signup"><input type="email"></form>',
    '<form action="/go"><input type="email"><button>Subscribe</button></form>',
    // regression: "session", the host's "login" or a hidden box made these a login's.
    '<form action="/sessions/signup"><input type="email"><button>Sign up</button></form>',
    '<form action="/sessions/signup"><input type="email"><button>Next</button></form>',
    '<form action="/sessions" aria-label="Sign up"><input type="email"><button>Next</button></form>',
    '<form action="/signup-session" aria-label="Sign up"><input type="email"><button>Next</button></form>',
    '<form action="https://login.example.com/signup"><input type="email"></form>',
    '<form action="//login.example.com/signup?from=/login"><input type="email"></form>',
    '<form action="/signup"><input type="email"><input type="password" style="display:none"></form>',
    '<form action="/signup"><input type="email"><button>Next</button><button hidden>Log in</button></form>',
  ]) {
    const { interactive } = await home(form);
    // regression: github.com's sign-up box passed for a login, so Scient stopped there and filled it.
    expect(interactive.username).toBeNull();
    expect(interactive.signInLink).toBeTruthy();
  }
  for (const form of [
    '<form action="/session"><input type="email"></form>',
    '<form action="/login-or-register"><input type="email"></form>',
    '<form action="/signup"><input type="email"><input type="password"></form>',
    '<form aria-label="Registered users"><input type="email"><button>Next</button></form>',
    '<form action="/register"><input autocomplete="username"><button>Next</button></form>',
    '<form action="/go"><input type="email"><button>Next</button><button>Create account</button></form>',
    '<form action="https://signup.example.com/login"><input type="email"></form>',
    '<form action="/login-or-register/identifier"><input type="email"><button>Continue</button></form>',
    '<form action="/signup/session"><input type="email"><button>Next</button></form>',
    '<form action="/signup"><input type="email"><button>Sign up</button><button>Log in</button></form>',
  ])
    expect((await home(form)).interactive.username).not.toBeNull();
  // A code box is one wherever the form goes.
  const device = await home(
    '<form action="/register-device"><input autocomplete="one-time-code"><button>Verify</button></form>',
  );
  expect(device.interactive.otp).not.toBeNull();
});

it.each([
  moodle("4.5"),
  moodle("5.0"),
  '<span data-email="reader@example.com">Me</span><button>Log out</button>',
  "<p>Manage your security key</p><button>Log out</button>",
  "<p>Use keyboard shortcuts</p><button>Log out</button>",
  "<p>Because keys can expire</p><button>Log out</button>",
  "<button>Sign out</button>",
  '<div role="menuitem">Log out</div>',
  '<span role="button">Sign off</span>',
  '<a href="/logout">התנתק</a>',
  menu,
  '<button aria-expanded="false" data-bs-toggle="dropdown">Me</button><div class="dropdown-menu" hidden><a href="/login/logout.php">Log out</a></div>',
])("the profile and interactive sign-in recognize the same logout control %s", async (body) => {
  const { interactive, profile } = await detect(body);
  expect(profile.signOutLink).toBe(true);
  expect(interactive.signedIn).toBe(true);
});

it.each([
  moodle("5.0").replace("aria-haspopup", 'aria-expanded="true" aria-haspopup'),
  moodle("4.5").replace("aria-haspopup", "hidden aria-haspopup"),
  "<div hidden><button>Log out</button></div>",
  menu.replace("/login/logout.php", "https://elsewhere.example/logout"),
  menu.replace("/login/logout.php", "/help"),
  '<a href="/exit">יציאה</a>',
  menu + '<a href="/login">Sign in</a>',
  menu + '<input autocomplete="one-time-code">',
  menu + '<input type="password">',
  menu + '<input type="password" autocomplete="new-password"><input type="password">',
  menu + '<input autocomplete="one-time-code" disabled>',
  '<div hidden><a href="/logout">Log out</a></div>',
  '<div style="opacity:0"><button>Log out</button></div>',
  menu + "<p>Approve on your phone</p>",
  "<button>Log out</button><p>Approve on your phone</p>",
  "<button>Log out</button><p>Insert your security key</p>",
])("does not finish a handoff on an ambiguous or unfinished page %s", async (body) => {
  expect((await detect(body)).interactive.signedIn).toBe(false);
});

it("a newsletter signup does not sign out an existing session", async () => {
  const { profile } = await detect("<button>Log out</button><button>Sign up</button>");
  expect(profile.signInLink).toBe(true);
  expect(
    sessionState(
      { details: { kind: "website", sites: ["https://portal.example.com"] }, secrets: {} },
      profile.finalUrl,
      profile,
      false,
    ),
  ).toBe("signed-in");
});
