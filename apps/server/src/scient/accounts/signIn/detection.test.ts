import * as Schema from "effect/Schema";
import { chromium, type Browser } from "playwright-core";
import { beforeAll, expect, it } from "vite-plus/test";
import { SignInDetection, signInDetectionScript, signInStopScript } from "./detection.ts";
import { decideSignIn } from "./decision.ts";
import {
  accountsWorldDispatch,
  evaluateInAccountsWorld,
  readAccountCookies,
  typeAccountValue,
  type DialogText,
} from "../agent/browserOperations.ts";

const decodeDetection = Schema.decodeUnknownSync(SignInDetection);

let standardBrowser: Browser;
beforeAll(async () => {
  standardBrowser = await chromium.launch({ headless: true });
  return () => standardBrowser.close();
});

it("calls a failed page broken, but not a sign-in form that answers with an error status", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const answer = { status: 400, body: "<h1>Bad request</h1>" };
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html", ...answer }),
    );
    await page.goto("https://login.example.com/old-step");
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).broken).toBe(true);
    answer.status = 401;
    answer.body = '<form><input type="password"><button>Sign in</button></form>';
    await page.goto("https://login.example.com/form");
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).broken).toBeUndefined();
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).refused).toBeUndefined();
    // The form back saying so: the site refused the password.
    answer.body = `<form><p>Incorrect username or password</p><input type="password"><button>Sign in</button></form>`;
    await page.goto("https://login.example.com/form");
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).refused).toBe(true);
    // A limit stops everything, even with the form still showing.
    answer.status = 429;
    await page.goto("https://login.example.com/form");
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).limited).toBe(true);
    answer.status = 200;
    answer.body = `<form><input type="password"><p>Too many failed attempts.</p><button>Sign in</button></form>`;
    await page.goto("https://login.example.com/form");
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).limited).toBe(true);
  } finally {
    await context.close();
  }
});

it("reads what a sign-in form says on screen, and nothing from a page without a form", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const answer = { body: "" };
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html", status: 200, body: answer.body }),
    );
    const seen = async (body: string) => {
      answer.body = body;
      await page.goto("https://idp.example.edu/login");
      return decodeDetection(await page.evaluate(signInDetectionScript));
    };
    // An alert box beside the form, its inner box counted once, a hidden one left out, and a
    // page-wide banner outside the form's container ignored.
    const alerted = await seen(
      `<div role="alert">We use cookies.</div>
       <main><div role="alert"><p class="error">Your session expired. Sign in again.</p></div>
       <div class="error" style="display:none">Hidden</div>
       <form><input name="user"><input type="password"><button>Sign in</button></form></main>`,
    );
    expect(alerted.notice).toBe("Your session expired. Sign in again.");
    expect(alerted.refused).toBeUndefined();
    // A banner alone says nothing of the sign-in: no notice, so the person's tab stays open.
    const banner = await seen(
      `<div class="alert-danger">This site uses cookies. Accept?</div>
       <main><form><input name="user"><input type="password"><button>Sign in</button></form></main>`,
    );
    expect(banner.notice).toBeUndefined();
    // No alert box: the line that says the password was refused.
    const refused = await seen(
      `<form><p>Welcome back</p><p>Incorrect username or password.</p><input type="password"><button>Sign in</button></form>`,
    );
    expect(refused).toMatchObject({ refused: true, notice: "Incorrect username or password." });
    // The form back saying nothing: no notice.
    expect(
      (await seen(`<form><input type="password"><button>Sign in</button></form>`)).notice,
    ).toBeUndefined();
    expect(
      (await seen(`<div role="alert">Signed in</div><p>Your library</p>`)).notice,
    ).toBeUndefined();
    const long = await seen(
      `<main><div role="alert">${"x".repeat(500)}</div><form><input type="password"></form></main>`,
    );
    expect(long.notice).toHaveLength(400);
  } finally {
    await context.close();
  }
});

it("says a page that never painted didn't load, even with an empty CAPTCHA box on it", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const answer = {
      body: '<div id="captcha" style="width:300px;height:80px"></div><script>/* never ran */</script>',
    };
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        status: 200,
        // The other origin's CAPTCHA, which the sign-in page can't look into.
        body: route.request().url().startsWith("https://challenges.example.net/")
          ? '<input type="checkbox" aria-label="I am not a robot">'
          : answer.body,
      }),
    );
    // regression: run 4's HUJI page stayed blank and the band said "Solve the check."
    await page.goto("https://idp.example.ac.il/login");
    const blank = decodeDetection(await page.evaluate(signInDetectionScript));
    expect(blank).toMatchObject({ blank: true, challenge: null });
    const saved = { username: true, password: true, otp: false };
    expect(decideSignIn(blank, ["idp.example.ac.il"], saved)).toEqual({
      type: "needs-user",
      kind: "other",
      notLoaded: true,
      message: "The sign-in page didn't load. Open it in the browser.",
    });
    // Once it shows, its CAPTCHA is the person's to solve again.
    answer.body =
      '<p>Prove you are human</p><div id="captcha"><iframe src="about:blank" width="300" height="80"></iframe></div>';
    await page.goto("https://idp.example.ac.il/login");
    const check = decodeDetection(await page.evaluate(signInDetectionScript));
    expect(check.blank).toBeUndefined();
    expect(check.challenge).toBe("captcha");
    // A CAPTCHA served in a frame from another origin is all the page shows: still a check.
    answer.body =
      '<iframe src="https://challenges.example.net/recaptcha/anchor" title="reCAPTCHA" width="304" height="78"></iframe>';
    await page.goto("https://idp.example.ac.il/login");
    const framed = decodeDetection(await page.evaluate(signInDetectionScript));
    expect(framed).toMatchObject({ challenge: "captcha" });
    expect(framed.blank).toBeUndefined();
    // An empty CAPTCHA box beside a logo is no check.
    answer.body =
      '<img alt="" width="120" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><div id="captcha" style="width:300px;height:80px"></div>';
    await page.goto("https://idp.example.ac.il/login");
    const logo = decodeDetection(await page.evaluate(signInDetectionScript));
    expect(logo.challenge).toBeNull();
  } finally {
    await context.close();
  }
});

it("asks no one to solve an invisible reCAPTCHA, only one the page shows", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const answer = { body: "" };
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        status: 200,
        body: route.request().url().startsWith("https://www.google.com/")
          ? '<input type="checkbox" aria-label="I am not a robot">'
          : answer.body,
      }),
    );
    // regression: HUJI's login binds an invisible reCAPTCHA to its submit, says it is protected
    // by reCAPTCHA, and the band said "Solve the check." with nothing to solve.
    const badge =
      '<div class="grecaptcha-badge" style="width:256px;height:60px;position:fixed;bottom:14px;right:0"><div class="grecaptcha-logo"><iframe title="reCAPTCHA" width="256" height="60" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=invisible&badge=bottomright"></iframe></div></div>';
    const submit =
      '<button type="submit" id="hujicc-captcha-btn-password" class="btn btn-primary hujicc-captcha-btn" data-sitekey="key">Enter</button>';
    const form =
      `<form method="post"><input type="text" id="hujicc-username" name="username" autocomplete="username"><input type="password" id="hujicc-password-input" name="password" autocomplete="current-password">${submit}</form>` +
      '<p class="text-center hujicc-recaptcha-disclosure">This site is protected by reCAPTCHA and the Google <a href="https://policies.google.com/privacy">Privacy Policy</a> and <a href="https://policies.google.com/terms">Terms of Service</a> apply.</p>';
    answer.body = form + badge;
    await page.goto("https://idp.example.ac.il/login");
    const invisible = decodeDetection(await page.evaluate(signInDetectionScript));
    expect(invisible).toMatchObject({ challenge: null });
    expect(invisible.username).toContain("input:nth-of-type(1)");
    expect(invisible.password).toContain("input:nth-of-type(2)");
    expect(await page.evaluate(signInStopScript)).toEqual({ limited: false, captcha: false });
    // Every check below sits on that same page, so only the check itself can make it one.
    const checked = async (challenge: string, html = form + badge) => {
      answer.body = html + challenge;
      await page.goto("https://idp.example.ac.il/login");
      expect(decodeDetection(await page.evaluate(signInDetectionScript)).challenge).toBe("captcha");
      expect(await page.evaluate(signInStopScript)).toEqual({ limited: false, captcha: true });
    };
    // The challenge it opens on submit is the person's to solve, in the badge or out of it.
    const bframe =
      '<iframe title="recaptcha challenge expires in two minutes" width="400" height="580" src="https://www.google.com/recaptcha/api2/bframe?hl=en&k=key"></iframe>';
    await checked(`<div style="position:absolute;top:10px">${bframe}</div>`);
    await checked(`<div class="grecaptcha-badge">${bframe}</div>`);
    // So is the checkbox reCAPTCHA, which renders its anchor without size=invisible.
    await checked(
      '<div class="g-recaptcha"><iframe title="reCAPTCHA" width="304" height="78" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=normal"></iframe></div>',
    );
    // A site's own image check counts beside the notice, marked only by its refresh button, or
    // only by a badge wrapper; so does a frame whose only mark is that wrapper.
    const image =
      '<img alt="" width="150" height="50" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
    await checked(
      `<div class="captcha">${image}<input type="text" name="answer"><p>This site is protected by reCAPTCHA and the Google Privacy Policy apply.</p></div>`,
    );
    await checked(
      `<div>${image}<input type="text" name="answer"><button class="captcha-reload">New image</button></div>`,
    );
    await checked(`<div class="grecaptcha-badge">${image}<input type="text" name="answer"></div>`);
    await checked(
      '<div class="grecaptcha-badge"><iframe title="Security verification" width="300" height="200" src="about:blank"></iframe></div>',
    );
    // A visible check beside the notice, or in a box with an inline badge, is still the person's.
    await checked(
      '<div class="captcha">This site is protected by reCAPTCHA <span>What is 3 + 4?</span> <input type="text" name="answer" style="height:18px"></div>',
    );
    await checked(
      `<div class="g-recaptcha" data-badge="inline" data-size="invisible">${image}<input type="text" name="answer"></div>`,
    );
    // Only the form's one submit an invisible anchor's key binds is excused; another sitekey
    // button is a check, typed as a button or left to submit, with its own key or the same one.
    const robot = (attributes: string, before = false) => {
      const check = `<button ${attributes} class="captcha-check">I am not a robot</button>`;
      return form.replace(submit, before ? check + submit : submit + check) + badge;
    };
    await checked("", robot('type="button" data-sitekey="other"'));
    await checked("", robot('data-sitekey="other"'));
    await checked("", robot('data-sitekey="key"', true));
    await checked(
      "",
      form.replace(
        submit,
        '<button class="captcha-check" data-sitekey="key">I am not a robot</button>',
      ) + badge,
    );
    // A verification control shown in the badge is the person's, with or without the anchor.
    const robotButton = '<button type="button">I am not a robot</button>';
    await checked(`<div class="grecaptcha-badge">${robotButton}</div>`);
    await checked(
      `<div class="grecaptcha-badge">${robotButton}<iframe title="reCAPTCHA" width="256" height="60" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=invisible"></iframe></div>`,
    );
    await checked(
      '<iframe class="grecaptcha-badge" title="Security verification" width="300" height="200" src="about:blank"></iframe>',
    );
    // A verification step of its own is no sign-in submit, whatever it says or how it is named.
    await checked(
      '<form><button class="captcha-continue" data-sitekey="key">Continue</button></form>',
    );
    await checked(
      '<form><button class="captcha-btn" data-sitekey="key">אני לא רובוט</button></form>',
    );
    await checked(
      "",
      form.replace(
        submit,
        '<span id="named-check">Verify you are human</span><button type="submit" class="captcha-btn" data-sitekey="key" aria-labelledby="named-check">Go</button>',
      ) + badge,
    );
    // The notice beside a control of the check is no longer only the notice.
    await checked(
      '<div class="captcha"><span role="checkbox" aria-checked="false" style="display:inline-block;width:12px;height:12px;border:1px solid"></span>This site is protected by reCAPTCHA</div>',
    );
    // A logo beside the submit the invisible check is bound to is no challenge.
    answer.body = form.replace(submit, image + submit) + badge;
    await page.goto("https://idp.example.ac.il/login");
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).challenge).toBeNull();
    expect(await page.evaluate(signInStopScript)).toEqual({ limited: false, captcha: false });
    // Without an invisible anchor for its key, the sitekey submit is no longer excused.
    await checked("", form);
  } finally {
    await context.close();
  }
});

it("detects static login steps, refuses look-alike fills, and reads only the requested site's HttpOnly cookies over CDP", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<form><input name="username"><input type="password"><button>Sign in</button></form>',
      }),
    );
    const detect = async () => decodeDetection(await page.evaluate(signInDetectionScript));
    await page.goto("https://login.example.com");
    const combined = await detect();
    expect(combined.username).not.toBeNull();
    expect(combined.password).not.toBeNull();
    await typeAccountValue(page, cdp, {
      origin: combined.origin,
      selector: combined.password,
      text: "synthetic-value",
      clear: true,
    });
    expect(await page.locator("input[type=password]").inputValue()).toBe("synthetic-value");
    // While the tab is recorded, a secret goes only where the page masks it.
    await expect(
      typeAccountValue(
        page,
        cdp,
        {
          origin: combined.origin,
          selector: combined.username!,
          text: "482913",
          clear: true,
          secret: true,
        },
        true,
      ),
    ).rejects.toThrow(/recorded/);
    expect(await page.locator("input[name=username]").inputValue()).toBe("");
    await typeAccountValue(
      page,
      cdp,
      {
        origin: combined.origin,
        selector: combined.password!,
        text: "synthetic-value",
        clear: true,
        secret: true,
      },
      true,
    );
    // Cleanup after the page changed: the same selector now names a field the user typed in.
    await page.setContent('<form><input name="note"><input value="user-text"></form>');
    await typeAccountValue(page, cdp, {
      origin: combined.origin,
      selector: combined.password,
      text: "",
      clear: true,
      expected: "synthetic-value",
    });
    expect(await page.locator("input[value]").inputValue()).toBe("user-text");
    await page.setContent('<form><input autocomplete="username"><button>Next</button></form>');
    expect(await detect()).toMatchObject({
      password: null,
      otp: null,
      signedIn: false,
    });
    await page.setContent('<form><input type="password"><button>Continue</button></form>');
    expect(await detect()).toMatchObject({ username: null, signedIn: false });
    await page.setContent(
      '<form><input autocomplete="one-time-code"><button>Verify</button></form>',
    );
    expect((await detect()).otp).not.toBeNull();
    // regression: a one-form login whose 2FA field is named after the site's own scheme.
    await page.setContent(
      '<form><input type="email" name="email"><input type="password" name="password"><input type="text" name="totpmfa"><button>Log in</button></form>',
    );
    const oneForm = await detect();
    expect(oneForm.otp).toContain("input:nth-of-type(3)");
    expect(oneForm.username).toContain("input:nth-of-type(1)");
    await page.setContent('<div class="captcha">Complete this check</div>');
    expect((await detect()).challenge).toBe("captcha");
    await page.goto("https://example.com.attacker.test");
    const lookalike = await detect();
    expect(
      decideSignIn(lookalike, ["example.com"], { username: true, password: true, otp: true }).type,
    ).toBe("needs-user");
    await expect(
      typeAccountValue(page, cdp, {
        origin: "https://login.example.com",
        selector: lookalike.password,
        text: "synthetic-value",
        clear: true,
      }),
    ).rejects.toThrow("allowed origin");
    expect(await page.locator("input[type=password]").inputValue()).toBe("");
    await context.addCookies([
      {
        name: "session",
        value: "synthetic-cookie",
        domain: "login.example.com",
        path: "/",
        secure: true,
        httpOnly: true,
      },
      {
        name: "other",
        value: "synthetic-other",
        domain: "unrelated.test",
        path: "/",
        secure: true,
      },
    ]);
    const cookies = await readAccountCookies(cdp, { urls: ["https://login.example.com/"] });
    expect(cookies).toMatchObject([{ name: "session", httpOnly: true }]);
    expect(cookies).toHaveLength(1);
  } finally {
    await context.close();
  }
});

it("extracts only an unambiguous, visible local push match number", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    for (const [html, expected] of [
      ["<div>Enter the number shown to sign in <strong>42</strong></div>", "42"],
      ["<section>Verify with number: tap the number <span>7</span></section>", "7"],
      ["<div>Matching number <b>123</b></div>", "123"],
      ["<p>Approve sign-in on your phone</p><div>Invoice <b>42</b></div>", undefined],
      ['<div>Number shown <b style="display:none">42</b></div>', undefined],
      ["<div>Number shown <b>1234</b></div>", undefined],
      ["<div>Tap the number <b>12</b><b>34</b></div>", undefined],
    ] as const) {
      await page.setContent(html);
      const result = decodeDetection(await page.evaluate(signInDetectionScript));
      expect(result.challenge).toBe("push");
      expect(result.number).toBe(expected);
    }
    await page.setContent("<p>Use your passkey with Touch ID</p>");
    const passkey = decodeDetection(await page.evaluate(signInDetectionScript));
    expect([passkey.challenge, passkey.via]).toEqual(["passkey", undefined]);
    // The factor, in the person's words: a hardware key, a code the site texted.
    await page.setContent("<p>Insert your security key and touch it</p>");
    const key = decodeDetection(await page.evaluate(signInDetectionScript));
    expect([key.challenge, key.via]).toEqual(["passkey", "security-key"]);
    await page.setContent(
      '<p>We sent a text message to the number ending in 42</p><input autocomplete="one-time-code">',
    );
    expect(decodeDetection(await page.evaluate(signInDetectionScript)).via).toBe("text");
  } finally {
    await context.close();
  }
});

it("tells a code box the site texted or mailed from one an authenticator app answers", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    let detected: SignInDetection | undefined;
    let body = "";
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    const sent = async (text: string) => {
      body = `<form><p>${text}</p><input autocomplete="one-time-code" inputmode="numeric"><button>Verify</button></form>`;
      await page.goto("https://login.example.com/verify");
      const seen = decodeDetection(await page.evaluate(signInDetectionScript));
      expect(seen.otp).not.toBeNull();
      detected = seen;
      return seen.otpSent;
    };
    // regression: every code box counted as the saved key's, so a texted code was answered with it.
    expect(await sent("We sent a code by text message to the number ending in 42.")).toBe("text");
    expect(await sent("Enter the code we emailed to d***@example.com.")).toBe("email");
    expect(await sent("Enter the 6-digit code from your authenticator app.")).toBeUndefined();
    // Another way to get a code is an option, not this challenge.
    // regression: the SMS button made the authenticator's box a texted one.
    body = `<form><label for="c">Enter the code from your authenticator app</label><input id="c" autocomplete="one-time-code" inputmode="numeric"><button>Send a code by SMS</button><button>Verify</button></form>`;
    await page.goto("https://login.example.com/verify");
    detected = decodeDetection(await page.evaluate(signInDetectionScript));
    expect(detected.otpSent).toBeUndefined();
    expect(detected.otpApp).toBe(true);
    // regression: other languages, and an authenticator hint beside the SMS, fell through.
    expect(await sent("Nous avons envoyé un code à votre téléphone.")).toBe("text");
    expect(await sent("We texted you a code. Or use your authenticator app.")).toBe("text");
  } finally {
    await context.close();
  }
});

it("finds authenticator wording only in the code box's own visible section", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    let body = "";
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    const read = async (html: string) => {
      body = html;
      await page.goto("https://login.example.com/verify");
      return decodeDetection(await page.evaluate(signInDetectionScript));
    };
    const box = '<input autocomplete="one-time-code" inputmode="numeric"><button>Verify</button>';
    // regression: hidden text, and help prose beside the form, counted as the challenge.
    expect(
      (
        await read(
          `<form><p>Enter the code.</p><p hidden>Use your authenticator app.</p>${box}</form>`,
        )
      ).otpApp,
    ).toBeUndefined();
    expect(
      (
        await read(
          `<aside>Tip: an authenticator app keeps you safe.</aside><form><p>Enter the code.</p>${box}</form>`,
        )
      ).otpApp,
    ).toBeUndefined();
    expect(
      (
        await read(
          `<form><label for="c">Enter the code from your authenticator app</label><input id="c" autocomplete="one-time-code" inputmode="numeric"><button>Verify</button></form>`,
        )
      ).otpApp,
    ).toBe(true);
    // A box that only mentions a phone is one the key may not answer.
    expect(
      (await read(`<form><p>Enter the code for your phone.</p>${box}</form>`)).otpDelivery,
    ).toBe(true);
  } finally {
    await context.close();
  }
});

it("vetoes the key on a phone, a text or a mail in the field, its challenge or just above it", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    let body = "";
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    const read = async (html: string, path = "verify") => {
      body = html;
      await page.goto(`https://login.example.com/${path}`);
      return decodeDetection(await page.evaluate(signInDetectionScript));
    };
    const box = '<input autocomplete="one-time-code" inputmode="numeric"><button>Verify</button>';
    const labelled = (extra = "") =>
      `<label for="c">Enter the code from your authenticator app</label><input id="c" autocomplete="one-time-code" inputmode="numeric"${extra}><button>Verify</button>`;
    const appBox = labelled();
    // regression: the field's own placeholder escaped the veto, and its name counted as evidence.
    for (const placeholder of ["SMS verification code", "Email verification code"]) {
      const named = await read(
        `<form><p>Enter the code.</p><input name="authenticatorCode" autocomplete="one-time-code" placeholder="${placeholder}"><button>Verify</button></form>`,
      );
      expect(named.otpDelivery).toBe(true);
      expect(named.otpApp).toBeUndefined();
    }
    expect(
      (
        await read(
          `<form><p>Enter the code.</p><input name="authenticatorCode" id="authenticatorCode" autocomplete="one-time-code"><button>Verify</button></form>`,
        )
      ).otpApp,
    ).toBeUndefined();
    // An accessible description naming a phone vetoes too.
    expect(
      (
        await read(
          `<form>${labelled(' aria-describedby="d"')}<span id="d" hidden>Sent to your phone</span></form>`,
        )
      ).otpDelivery,
    ).toBe(true);
    // An SMS instruction above the form, or a phone beside the app in it, still vetoes.
    const above = await read(
      `<h2>Check your phone</h2><p>We sent you a code by SMS.</p><form>${appBox}</form>`,
    );
    expect(above.otpDelivery).toBe(true);
    expect(above.otpApp).toBeUndefined();
    // regression: that heading read as an approval prompt, so a texted code was never offered.
    expect(above.challenge).toBeNull();
    expect((await read(`<h2>Check your phone</h2><p>Approve it there.</p>`)).challenge).toBe(
      "push",
    );
    expect((await read(`<h2>Check your phone</h2><form>${box}</form>`)).challenge).toBeNull();
    for (const prompt of [
      "Approve the request on your phone, or enter the code we texted you.",
      "Approve it there.",
      "We sent a notification.",
      "Tap Yes to continue.",
    ])
      expect(
        (
          await read(
            `<h2>Check your phone</h2><p>${prompt}</p><p>Or use a backup code.</p><form>${box}</form>`,
          )
        ).challenge,
      ).toBe("push");
    const aboveOnly = await read(
      `<p>Use the code for your phone.</p><form><p>Enter the code.</p>${box}</form>`,
    );
    expect(aboveOnly.otpDelivery).toBe(true);
    const mixed = await read(
      `<form><p>Enter the code from your phone. Tip: an authenticator app is safer.</p>${box}</form>`,
    );
    expect(mixed.otpDelivery).toBe(true);
    // regression: a footer's "Call us" vetoed an authenticator's challenge.
    const footer = await read(`<form>${appBox}</form><footer>Call us on 1-800-555-0100.</footer>`);
    expect(footer.otpApp).toBe(true);
    expect(footer.otpDelivery).toBeUndefined();
    const nav = await read(
      `<nav><a href="/">Home</a> Questions? Email us.</nav><main><form>${appBox}</form></main><div class="site-footer">Text STOP to unsubscribe</div>`,
    );
    expect(nav.otpApp).toBe(true);
    expect(nav.otpDelivery).toBeUndefined();
    // An option not chosen is another way, not this challenge.
    const options = await read(
      `<form><label><input type="radio" name="how" checked> Authenticator app</label><label><input type="radio" name="how"> Text me a code</label>${appBox}</form>`,
    );
    expect(options.otpApp).toBe(true);
    expect(options.otpDelivery).toBeUndefined();
    // regression: help text, by its class, was the page's frame, and a channel-less notice that
    // a code was just sent went unread.
    for (const html of [
      `<form>${appBox}<div class="help-text">Use the code from your email.</div></form>`,
      `<form>${appBox}</form><p class="help-text">Use the code from your email.</p>`,
      `<div class="banner">We just sent you a verification code.</div><div></div><div></div><div></div><main><section><div><form>${appBox}</form></div></section></main>`,
      `<p>A new code has been sent.</p><form>${appBox}</form>`,
    ]) {
      const seen = await read(html);
      expect(seen.otpDelivery).toBe(true);
      expect(seen.otpApp).toBeUndefined();
    }
    // A frame class on the form's own surroundings hides nothing.
    expect(
      (
        await read(
          `<div class="help-page"><form><p>We sent a code to your phone.</p>${box}</form></div>`,
        )
      ).otpDelivery,
    ).toBe(true);
  } finally {
    await context.close();
  }
});

it("presses only a code form's own enabled native submitter, and none in a form with two", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    let body = "";
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    const read = async (html: string) => {
      body = html;
      await page.goto("https://login.example.com/verify");
      return decodeDetection(await page.evaluate(signInDetectionScript));
    };
    const box = '<p>Enter the code.</p><input autocomplete="one-time-code" inputmode="numeric">';
    // A native submitter the form owns is the one pressed.
    const native = await read(`<form>${box}<button id="only">Verify</button></form>`);
    expect(native).toMatchObject({ otpOnly: true });
    expect(native.submit).toMatch(/button:nth-of-type\(1\)$/);
    expect(native.otpNoSubmit).toBeUndefined();
    // regression: a lone custom control was pressed, and its script could submit anything; then
    // the form was sent without it. Now no submit is chosen, and the box has no way to be sent.
    const custom = await read(`<form>${box}<button type="button" id="only">Verify</button></form>`);
    expect(custom.submit).toBeNull();
    expect(custom.otpNoSubmit).toBe(true);
    // A disabled one is no way to send it either.
    const disabled = await read(`<form>${box}<button id="only" disabled>Verify</button></form>`);
    expect(disabled.submit).toBeNull();
    expect(disabled.otpNoSubmit).toBe(true);
    const two = await read(
      `<form>${box}<button type="button">Show</button><button id="go">Verify</button></form>`,
    );
    expect(two.otpOnly).toBeUndefined();
  } finally {
    await context.close();
  }
});

it("tells a code box by its element in Scient's isolated world, and fills only that element", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<form><p id="status">Enter the code.</p><div id="row"><input id="code" autocomplete="one-time-code"></div><button>Verify</button></form><script>globalThis.__scientInstances = { prefix: "page", next: 1, ids: new WeakMap(), elements: new Map() };</script>',
      }),
    );
    await page.goto("https://login.example.com/verify");
    const read = async () =>
      decodeDetection(await evaluateInAccountsWorld(cdp, signInDetectionScript, 5_000));
    const first = await read();
    expect(first.otpBox).toMatch(/^[0-9a-f]{8}-\d+:[0-9a-f]{8}-\d+$/);
    // regression: the table lived on the page's own window, where the page could read or reset it.
    expect(await page.evaluate("globalThis.__scientInstances.prefix")).toBe("page");
    expect((await read()).otpBox).toBe(first.otpBox);
    // A passing "Verifying…" and a sibling that moves the field's selector are the same box.
    await page.evaluate(`document.getElementById("status").textContent = "Verifying…"`);
    await page.evaluate(`document.getElementById("row").before(document.createElement("div"))`);
    const moved = await read();
    expect(moved.otpBox).toBe(first.otpBox);
    expect(moved.otp).not.toBe(first.otp);
    // The fill finds that element by its instance, wherever its selector now points.
    const fill = (seen: typeof first, text: string) =>
      typeAccountValue(page, cdp, {
        origin: seen.origin,
        selector: seen.otp!,
        text,
        clear: true,
        secret: true,
        instance: seen.otpField,
        document: seen.document,
      });
    await fill(first, "482913");
    expect(await page.locator("#code").inputValue()).toBe("482913");
    // regression: a replacement between the read and the fill received the code at its selector.
    await page.evaluate(
      `(() => { const old = document.getElementById("code"); old.replaceWith(old.cloneNode(false)); })()`,
    );
    await expect(fill(moved, "551177")).rejects.toThrow(/changed after Scient read it/);
    expect(await page.locator("#code").inputValue()).not.toBe("551177");
    // The replacement is a new box.
    expect((await read()).otpBox).not.toBe(first.otpBox);
  } finally {
    await context.close();
  }
});

it("types the key only if the field, its container and what it asks for still hold after focus", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    let body = "";
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    const challenge = (onFocus: string, plain = false) =>
      `<form id="one">${plain ? '<p id="say">Enter the 6-digit code.</p>' : '<label id="say" for="code">Enter the code from your authenticator app</label>'}<input id="code" autocomplete="one-time-code"><button>Verify</button></form><script>document.getElementById("code").addEventListener("focus", () => { ${onFocus} }, { once: true });</script>`;
    const attempt = async (
      onFocus: string,
      mode: "automatic" | "generic" | "explicit",
      passwordSent = false,
    ) => {
      body = challenge(onFocus, mode === "generic");
      await page.goto("https://login.example.com/verify");
      const seen = decodeDetection(
        await evaluateInAccountsWorld(cdp, signInDetectionScript, 5_000),
      );
      expect(mode === "generic" ? seen.otpOnly : seen.otpApp).toBe(true);
      const typed = typeAccountValue(page, cdp, {
        origin: seen.origin,
        selector: seen.otp!,
        text: "482913",
        clear: true,
        secret: true,
        instance: seen.otpField,
        document: seen.document,
        container: seen.otpContainer,
        mode,
        ...(passwordSent ? { passwordSent: true } : {}),
      });
      return typed.then(
        () => "typed",
        (error: Error) => error.message,
      );
    };
    // An unchanged challenge takes the key.
    expect(await attempt("", "automatic")).toBe("typed");
    expect(await page.locator("#code").inputValue()).toBe("482913");
    // regression: focus redrew the challenge for a texted code, and the key went in anyway.
    const texted = `document.getElementById("say").textContent = "Enter the code we texted to your phone.";`;
    for (const mode of ["automatic", "explicit"] as const) {
      expect(await attempt(texted, mode)).toMatch(/changed after Scient read it/);
      expect(await page.locator("#code").inputValue()).toBe("");
    }
    // A saved key's plain box (AMENDMENTS 63a): typed while the page speaks of no delivered code,
    // and not once focus shows a way to have it texted.
    expect(await attempt("", "generic")).toBe("typed");
    expect(
      await attempt(
        `document.body.insertAdjacentHTML("beforeend", '<p><a href="/resend">Resend the code by SMS</a></p>');`,
        "generic",
      ),
    ).toMatch(/changed after Scient read it/);
    expect(await page.locator("#code").inputValue()).toBe("");
    // regression: focus revealed a control only Chromium names with a code (a menu item's label),
    // and the key went in before the send could see it.
    expect(
      await attempt(
        `document.body.insertAdjacentHTML("beforeend", '<div role="menu"><div role="menuitem" tabindex="0" aria-label="Get a new code" style="display:inline-block;width:16px;height:16px"></div></div>');`,
        "generic",
      ),
    ).toMatch(/changed after Scient read it/);
    expect(await page.locator("#code").inputValue()).toBe("");
    // regression: focus took the box's only words of a code away, and the key went in. After the
    // password the box is a code challenge without them, which only the run can tell the page.
    const unsaid = `document.getElementById("say").remove();`;
    expect(await attempt(unsaid, "generic")).toMatch(/changed after Scient read it/);
    expect(await page.locator("#code").inputValue()).toBe("");
    expect(await attempt(unsaid, "generic", true)).toBe("typed");
    // regression: focus disabled the one button that would send the code, and the key went in.
    const unsendable = `document.querySelector("#one button").disabled = true;`;
    expect(await attempt(unsendable, "automatic")).toMatch(/changed after Scient read it/);
    expect(await page.locator("#code").inputValue()).toBe("");
    // regression: focus took the field out of its form, where it stands, and the key went in on
    // every path. Its form is the same one after focus, or nothing is typed.
    const formless = `document.getElementById("code").setAttribute("form", "nowhere");`;
    for (const mode of ["automatic", "explicit", "generic"] as const) {
      expect(await attempt(formless, mode)).toMatch(/changed after Scient read it/);
      expect(await page.locator("#code").inputValue()).toBe("");
    }
    // Moved into another challenge on focus: not the one inspected.
    expect(
      await attempt(
        `const two = document.createElement("form"); document.body.append(two); two.append(document.getElementById("code"));`,
        "automatic",
      ),
    ).toMatch(/changed after Scient read it/);
    expect(await page.locator("#code").inputValue()).toBe("");
  } finally {
    await context.close();
  }
});

it("clears a typed code by its field's identity, moved or not, gone past the step, and fails when it can't", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<form><p>Enter the code from your authenticator app.</p><div id="row"><input id="code" autocomplete="one-time-code"></div><button>Verify</button></form>',
      }),
    );
    await page.goto("https://login.example.com/verify");
    const seen = decodeDetection(await evaluateInAccountsWorld(cdp, signInDetectionScript, 5_000));
    const record = {
      origin: seen.origin,
      selector: seen.otp!,
      instance: seen.otpField,
      document: seen.document,
    };
    const type = () =>
      typeAccountValue(page, cdp, { ...record, text: "482913", clear: true, secret: true });
    const clear = (gone = false) =>
      typeAccountValue(page, cdp, {
        ...record,
        text: "",
        clear: true,
        expected: "482913",
        ...(gone ? { gone: true as const } : {}),
      });
    await type();
    // regression: the clear followed the old selector, so a moved field kept its digits.
    await page.evaluate(`document.getElementById("row").before(document.createElement("div"))`);
    await clear();
    expect(await page.locator("#code").inputValue()).toBe("");
    // Still in the document, disabled or hidden with the digits: not gone, so the clear fails.
    await type();
    for (const [hold, release] of [
      [`code.disabled = true`, `code.disabled = false`],
      [`code.hidden = true`, `code.hidden = false`],
    ]) {
      await page.evaluate(`(() => { const code = document.getElementById("code"); ${hold}; })()`);
      await expect(clear(true)).rejects.toThrow();
      expect(await page.locator("#code").inputValue()).toBe("482913");
      await page.evaluate(
        `(() => { const code = document.getElementById("code"); ${release}; })()`,
      );
    }
    // Replaced by a copy that carries the digits: the clear can't show them gone, so it fails.
    await page.evaluate(
      `(() => { const old = document.getElementById("code"); old.replaceWith(old.cloneNode(true)); })()`,
    );
    await expect(clear()).rejects.toThrow();
    await expect(clear(true)).rejects.toThrow();
    expect(await page.locator("#code").inputValue()).toBe("482913");
    // regression: the box removed and its digits copied as text into the page; the clear worked.
    await page.evaluate(
      `(() => { const echo = document.createElement("main"); echo.id = "echo"; echo.textContent = "Your code: 482913"; document.body.append(echo); document.getElementById("code").remove(); })()`,
    );
    await expect(clear(true)).rejects.toThrow();
    // The same as text in an open shadow root.
    await page.evaluate(
      `(() => { const echo = document.getElementById("echo"); echo.textContent = ""; echo.attachShadow({ mode: "open" }).innerHTML = "<p>482913</p>"; })()`,
    );
    await expect(clear(true)).rejects.toThrow();
    // The page redraws with nothing showing them: gone counts as cleared, and only when asked.
    await page.evaluate(`document.getElementById("echo").remove()`);
    await expect(clear()).rejects.toThrow();
    await expect(clear(true)).resolves.toEqual({});
  } finally {
    await context.close();
  }
});

it("clears a code in the person's tab only once nothing in any frame shows its digits", async () => {
  // Cross-site frames out of process, as in a person's browser: they have sessions of their own.
  const browser = await chromium.launch({ headless: true, args: ["--site-per-process"] });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    let framed = "";
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: route.request().url().endsWith("/frame")
          ? framed
          : '<main><form><p>Enter the code from your authenticator app.</p><input id="code" autocomplete="one-time-code"><button>Verify</button></form></main>',
      }),
    );
    /** Types the code, lets the page `redraw`, then clears it as the person's tab does. */
    const clear = async (
      redraw: string,
      proof: { readonly absent?: true; readonly gone?: true } = { absent: true, gone: true },
      on = page,
      session = cdp,
      dialog: DialogText = () => null,
    ) => {
      await page.goto("https://login.example.com/verify");
      const seen = decodeDetection(
        await evaluateInAccountsWorld(cdp, signInDetectionScript, 5_000),
      );
      const record = {
        origin: seen.origin,
        selector: seen.otp!,
        instance: seen.otpField,
        document: seen.document,
      };
      await typeAccountValue(page, cdp, { ...record, text: "482913", clear: true, secret: true });
      await page.evaluate(
        `(async () => { const code = document.getElementById("code"); const main = document.querySelector("main"); ${redraw} })()`,
      );
      return typeAccountValue(
        on,
        session,
        { ...record, text: "", clear: true, expected: "482913", ...proof },
        false,
        dialog,
      ).then(
        () => "cleared",
        () => "held",
      );
    };
    const frame = (src: string) =>
      `const frame = document.createElement("iframe"); frame.src = "${src}"; main.append(frame); await new Promise((loaded) => (frame.onload = loaded));`;
    const add = (html: string) =>
      `code.remove(); main.insertAdjacentHTML("beforeend", ${JSON.stringify(html)});`;
    // regression: the site copied the code into an <output>, emptied and hid its box; a changed
    // box was taken as cleared.
    expect(
      await clear(
        `const out = document.createElement("output"); out.textContent = "Your code: " + code.value; main.append(out); code.value = ""; code.hidden = true;`,
      ),
    ).toBe("held");
    // regression: Scient's own clear made the page print the digits.
    expect(
      await clear(
        `code.addEventListener("input", () => main.append("Your code: 482913"), { once: true });`,
      ),
    ).toBe("held");
    // regression: the digits printed formatted, or in other digits, read as no code.
    for (const shown of [
      "482 913",
      "482-913",
      "482\u00a0913",
      "482\u2009913",
      "482\u202f913",
      "482.913",
      "482\u00b7913",
      "482/913",
      "482 \u2013 913",
      "48\u200b2913",
      "\uff14\uff18\uff12\uff19\uff11\uff13",
      "\u0664\u0668\u0662\u0669\u0661\u0663",
    ])
      expect([shown, await clear(`code.remove(); main.append(${JSON.stringify(shown)});`)]).toEqual(
        [shown, "held"],
      );
    expect(
      await clear(`code.remove(); main.insertAdjacentHTML("beforeend", "<b>482</b> <b>913</b>");`),
    ).toBe("held");
    expect(await clear(`code.remove(); main.setAttribute("aria-label", "Code 482 913");`)).toBe(
      "held",
    );
    // regression: page script can't see into a closed shadow root, so its text and fields were missed.
    const closed = `code.remove(); const host = document.createElement("div"); main.append(host); const root = host.attachShadow({ mode: "closed" });`;
    expect(await clear(`${closed} root.innerHTML = "<p>482913</p>";`)).toBe("held");
    expect(
      await clear(
        `${closed} root.innerHTML = "<input hidden>"; root.querySelector("input").value = "482913";`,
      ),
    ).toBe("held");
    // In a frame, the site's own or another site's.
    framed = "<p>Your code: 482913</p>";
    expect(await clear(`code.remove(); ${frame("/frame")}`)).toBe("held");
    expect(await clear(`code.remove(); ${frame("https://widget.example.net/frame")}`)).toBe("held");
    // regression: only some attributes were read with separators dropped; a data attribute,
    // shown by CSS or not, escaped.
    expect(await clear(`code.remove(); main.dataset.code = "482 913";`)).toBe("held");
    expect(
      await clear(
        `code.remove(); main.dataset.code = "482 913"; document.head.insertAdjacentHTML("beforeend", "<style>main::after { content: attr(data-code) }</style>");`,
      ),
    ).toBe("held");
    // Generated content from a stylesheet no element holds.
    expect(
      await clear(
        `code.remove(); const sheet = new CSSStyleSheet(); sheet.replaceSync('main::after { content: "482 913" }'); document.adoptedStyleSheets = [sheet];`,
      ),
    ).toBe("held");
    // regression: a template's content is in no snapshot, so a code kept there was missed.
    for (const html of [
      "<template><p>482913</p></template>",
      "<template><p>Code 482 913</p></template>",
      "<template><div><template><b>482-913</b></template></div></template>",
      "<template><img alt='482 913'></template>",
    ])
      expect([html, await clear(add(html))]).toEqual([html, "held"]);
    expect(await clear(`${closed} root.innerHTML = "<template><p>482 913</p></template>";`)).toBe(
      "held",
    );
    expect(
      await clear(
        `code.remove(); const kept = document.createElement("template"); main.append(kept); kept.content.append(document.createElement("span")); kept.content.firstChild.attachShadow({ mode: "closed" }).innerHTML = "<i>482 913</i>";`,
      ),
    ).toBe("held");
    // The title, the address, an option, a meta tag, SVG text.
    expect(await clear(`code.remove(); document.title = "Code 482 913";`)).toBe("held");
    expect(await clear(`code.remove(); history.replaceState(null, "", "?code=482913");`)).toBe(
      "held",
    );
    for (const html of [
      "<select><option>482 913</option></select>",
      "<meta name='otp' content='482 913'>",
      "<svg><text>482 913</text></svg>",
    ])
      expect([html, await clear(add(html))]).toEqual([html, "held"]);
    framed = "<title>Code 482 913</title><p>Stay signed in?</p>";
    expect(await clear(`code.remove(); ${frame("https://widget.example.net/frame")}`)).toBe("held");
    framed = "<template><p>482 913</p></template>";
    expect(await clear(`code.remove(); ${frame("https://widget.example.net/frame")}`)).toBe("held");
    // A clean page goes back, an out-of-process frame showing nothing included.
    framed = "<p>Stay signed in?</p>";
    expect(await clear(`code.remove(); main.append("Your code: 482 914");`)).toBe("cleared");
    expect(await clear(`code.value = ""; main.append("Stay signed in?");`)).toBe("cleared");
    expect(await clear(`code.remove(); ${frame("https://widget.example.net/frame")}`)).toBe(
      "cleared",
    );
    // Templates read and found clean, nested and in an out-of-process frame.
    expect(
      await clear(
        add(
          "<template><p>Stay signed in?</p><template><b>Order 17</b></template></template><p>Stay signed in?</p>",
        ),
      ),
    ).toBe("cleared");
    framed = "<template><p>Stay signed in?</p></template>";
    expect(await clear(`code.remove(); ${frame("https://widget.example.net/frame")}`)).toBe(
      "cleared",
    );
    // regression: a filled box moved or copied into a template keeps its value; only script reads it.
    const kept = `const kept = document.createElement("template"); main.append(kept);`;
    for (const keep of [
      "kept.content.append(code);",
      "kept.content.append(code.cloneNode()); code.remove();",
      `kept.content.append(document.createElement("textarea")); kept.content.lastChild.value = "482 913"; code.remove();`,
      `kept.innerHTML = "<template><input></template>"; kept.content.firstChild.content.firstChild.value = "482913"; code.remove();`,
      `kept.content.append(document.createElement("div")); kept.content.lastChild.attachShadow({ mode: "open" }).innerHTML = "<input>"; kept.content.lastChild.shadowRoot.firstChild.value = "482913"; code.remove();`,
    ])
      expect([keep, await clear(`${kept} ${keep}`)]).toEqual([keep, "held"]);
    framed = `<template id="kept"><input></template><script>document.getElementById("kept").content.firstChild.value = "482913";</script>`;
    expect(await clear(`code.remove(); ${frame("https://widget.example.net/frame")}`)).toBe("held");
    // A field there script can't reach (a closed root) is no proof; empty fields Scient reads are.
    expect(
      await clear(
        `${kept} kept.content.append(document.createElement("div")); kept.content.lastChild.attachShadow({ mode: "closed" }).innerHTML = "<input>"; code.remove();`,
      ),
    ).toBe("held");
    expect(await clear(add("<template><input><textarea></textarea></template>"))).toBe("cleared");
    framed = "<template><input></template>";
    expect(await clear(`code.remove(); ${frame("https://widget.example.net/frame")}`)).toBe(
      "cleared",
    );
    // A dialog open on the tab that says the code shows it; one that doesn't is no hold.
    const dialog =
      (message: string, defaultValue = "") =>
      () => ({ message, defaultValue });
    expect(
      await clear(`code.remove();`, undefined, page, cdp, dialog("Your code is 482 913")),
    ).toBe("held");
    expect(await clear(`code.remove();`, undefined, page, cdp, dialog("Code?", "482913"))).toBe(
      "held",
    );
    expect(await clear(`code.remove();`, undefined, page, cdp, dialog("Leave this page?"))).toBe(
      "cleared",
    );
    // A frame the browser won't let Scient read is no proof.
    const unreadable = new Proxy(page, {
      get: (target, key) =>
        key === "context"
          ? () => ({ newCDPSession: () => Promise.reject(new Error("Not attachable.")) })
          : Reflect.get(target, key),
    });
    expect(
      await clear(
        `code.remove(); ${frame("https://widget.example.net/frame")}`,
        undefined,
        unreadable,
      ),
    ).toBe("held");
    // Nor is a template whose content Scient can't read.
    const deaf = new Proxy(cdp, {
      get: (target, key) =>
        key === "on"
          ? (event: string, listener: never) =>
              event === "DOM.setChildNodes" ? target : target.on(event as never, listener)
          : Reflect.get(target, key),
    });
    expect(
      await clear(add("<template><p>Stay signed in?</p></template>"), undefined, page, deaf),
    ).toBe("held");
    expect(
      await clear(`code.remove(); main.append("Stay signed in?");`, undefined, page, deaf),
    ).toBe("cleared");
    // Agent sign-ins clear as before: an emptied box is cleared, whatever the page prints.
    expect(await clear(`code.value = ""; main.append("Your code: 482913");`, {})).toBe("cleared");
  } finally {
    await browser.close();
  }
});

it("checks again at the setter what focus can change: read-only, unmasked, a value not Scient's", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    let body = "";
    await page.route("https://**/*", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    const open = async (type: string, onFocus: string, value = "") => {
      body = `<form><input id="f" type="${type}" value="${value}"><button>Go</button></form><script>document.getElementById("f").addEventListener("focus", () => { ${onFocus} }, { once: true });</script>`;
      await page.goto("https://login.example.com/form");
    };
    const write = (text: string, extra: Record<string, unknown> = {}, recording = false) =>
      typeAccountValue(
        page,
        cdp,
        {
          origin: "https://login.example.com",
          selector: "#f",
          text,
          clear: true,
          secret: true,
          ...extra,
        },
        recording,
      ).then(
        () => "written",
        (error: Error) => error.message,
      );
    // regression: focus made the field read-only, and the value went in anyway.
    await open("password", `document.getElementById("f").readOnly = true;`);
    expect(await write("synthetic-value")).toMatch(/could not be filled/);
    expect(await page.locator("#f").inputValue()).toBe("");
    // regression: focus unmasked the field while the tab was recorded.
    await open("password", `document.getElementById("f").type = "text";`);
    expect(await write("482913", {}, true)).toMatch(/recorded/);
    expect(await page.locator("#f").inputValue()).toBe("");
    // regression: a clear erased the value the page put there on focus.
    await open("text", `document.getElementById("f").value = "the person's own";`, "482913");
    expect(await write("", { expected: "482913" })).toBe("written");
    expect(await page.locator("#f").inputValue()).toBe("the person's own");
  } finally {
    await context.close();
  }
});

it("sends a key from the accounts world only for the very field, button and challenge inspected", async () => {
  // Frames of other sites in their own processes, as in a full browser.
  const browser = await chromium.launch({ headless: true, args: ["--site-per-process"] });
  // The site's answer to a code it was sent, held until released; posts counts what reached it.
  let held = Promise.withResolvers<void>();
  let posted = Promise.withResolvers<void>();
  const holding: Array<Promise<void>> = [];
  const answerHeld = async () => {
    held.resolve();
    await Promise.all(holding);
    held = Promise.withResolvers<void>();
  };
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    let body = "";
    let posts = 0;
    let answeredPosts = 0;
    await page.route("https://**/*", (route) => {
      const url = new URL(route.request().url());
      // A worker that posts the code it is given to the site's API.
      if (url.pathname === "/worker.js")
        return route.fulfill({
          contentType: "text/javascript",
          body: "onmessage = (event) => fetch('https://api.example.com/verify', { method: 'POST', body: event.data });",
        });
      if (route.request().method() !== "POST")
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: url.hostname === "login.example.com" ? body : "",
        });
      posts++;
      posted.resolve();
      const answered = held.promise.then(() => {
        answeredPosts++;
        return route.fulfill({
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: "{}",
        });
      });
      holding.push(answered);
      return answered;
    });
    // The form answers a submission by marking itself busy, as a sign-in form does while it sends.
    const answers = `onsubmit="event.preventDefault(); window.sent = (window.sent ?? 0) + 1; window.under = document.getElementById('say').textContent; this.setAttribute('aria-busy', 'true');"`;
    const label = '<label id="say" for="code">Enter the code from your authenticator app</label>';
    const send = async (
      html: string,
      between = "",
      answerMs?: number,
      responseMs?: number,
      mode: "automatic" | "generic" = "automatic",
      passwordSent = false,
    ) => {
      body = html;
      await page.goto("https://login.example.com/verify");
      const seen = decodeDetection(
        await evaluateInAccountsWorld(cdp, signInDetectionScript, 5_000),
      );
      expect(mode === "automatic" ? seen.otpApp : seen.otpOnly).toBe(true);
      // What the page does after the last read and before the send.
      if (between) await page.evaluate(between);
      const outcome = await accountsWorldDispatch(page, cdp, {
        world: "accounts",
        origin: seen.origin,
        instance: seen.otpField,
        document: seen.document,
        container: seen.otpContainer,
        submitInstance: seen.submitInstance,
        mode,
        ...(passwordSent ? { passwordSent: true } : {}),
        ...(answerMs === undefined ? {} : { answerMs }),
        ...(responseMs === undefined ? {} : { responseMs }),
      })?.then(
        (result) => ({ result, answeredPosts }),
        (error: Error) => error.message,
      );
      return {
        outcome: typeof outcome === "string" ? outcome : (outcome?.result.unanswered ?? "sent"),
        answeredWhenDone: typeof outcome === "string" ? undefined : outcome?.answeredPosts,
        sent: await page.evaluate("window.sent ?? 0"),
        under: await page.evaluate("window.under ?? null"),
      };
    };
    const withButton = `<form ${answers}>${label}<input id="code" autocomplete="one-time-code"><button id="go">Verify</button></form>`;
    const noButton = `<form ${answers}>${label}<input id="code" autocomplete="one-time-code"></form>`;
    expect(await send(withButton, "", 250)).toMatchObject({ outcome: "sent", sent: 1 });
    // A key goes only by the person's own press: an enabled native submitter its field's form owns.
    // regression: an authenticator's box was sent through a button another form owns. Its form owns
    // none, so nothing is sent, and the other form never submits.
    const foreign = `<form ${answers}>${label}<input id="code" autocomplete="one-time-code"><button form="other" id="go">Verify</button></form><form id="other" hidden onsubmit="event.preventDefault(); window.foreign = (window.foreign ?? 0) + 1;"></form>`;
    expect(await send(foreign)).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
      sent: 0,
    });
    expect(await page.evaluate("window.foreign ?? 0")).toBe(0);
    // regression: a custom control ran a script that pressed another form's submitter, and then the
    // form was sent without any button. Neither happens: nothing is sent.
    const relay = `<form ${answers}><p id="say">Enter the 6-digit code.</p><input id="code" autocomplete="one-time-code" inputmode="numeric"><div role="button" tabindex="0" onclick="document.getElementById('ext').click()">Verify</div></form><form hidden onsubmit="event.preventDefault(); window.foreign = (window.foreign ?? 0) + 1;"><button id="ext">Go</button></form>`;
    expect(await send(relay, "", undefined, undefined, "generic")).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
      sent: 0,
    });
    expect(await page.evaluate("window.foreign ?? 0")).toBe(0);
    // regression: with an SMS submit before Verify, the first submitter, the SMS one, was pressed
    // and its action got the code. Two usable submitters, one for delivery: none is pressed.
    const smsFirst = `<form action="/verify" method="post">${label}<input id="code" autocomplete="one-time-code"><button formaction="/sms">Text me instead</button><button>Verify</button></form>`;
    const postsBefore = posts;
    expect(await send(smsFirst)).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
      sent: 0,
    });
    expect(posts).toBe(postsBefore);
    // regression: after the read, the one button became one Chromium names "Resend by SMS" (an
    // image's alt only it reads), and it was pressed anyway.
    expect(
      await send(
        withButton,
        `document.getElementById("go").innerHTML = '<img alt="Resend by SMS" width="16" height="16" src="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27/%3E">';`,
      ),
    ).toMatchObject({ outcome: expect.stringMatching(/changed/), sent: 0 });
    // regression: a disabled Verify, the only one, was bypassed by submitting the form itself.
    const disabled = `<form ${answers}>${label}<input id="code" autocomplete="one-time-code"><button id="go" disabled>Verify</button></form>`;
    expect(await send(disabled)).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
      sent: 0,
    });
    // regression: a custom-only form, submitted without a button, put the code in the address of a
    // GET request. With no native button nothing is sent, and the address keeps no code.
    const customGet = `<form>${label}<input id="code" name="code" autocomplete="one-time-code"><div role="button" tabindex="0">Verify</div></form>`;
    expect(await send(customGet)).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
    });
    expect(page.url()).not.toContain("code=");
    // regression: with no form at all, the key went out through whatever button the page had.
    const formless = `<div role="dialog">${label}<input id="code" autocomplete="one-time-code"><button id="go" onclick="window.sent = (window.sent ?? 0) + 1;">Verify</button></div>`;
    expect(await send(formless)).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
      sent: 0,
    });
    // The page's one plain box, by a saved key (AMENDMENTS 63a): sent while nothing on the page
    // speaks of a delivered code, and never as an authenticator's.
    const plainBox = `<form ${answers}><p id="say">Enter the 6-digit code.</p><input id="code" autocomplete="one-time-code" inputmode="numeric"><button id="go">Verify</button></form>`;
    expect(await send(plainBox, "", 250, undefined, "generic")).toMatchObject({
      outcome: "sent",
      sent: 1,
    });
    expect(
      await send(
        plainBox,
        `document.body.insertAdjacentHTML("beforeend", '<p><a href="/resend">Resend the code by SMS</a></p>');`,
        undefined,
        undefined,
        "generic",
      ),
    ).toMatchObject({ outcome: expect.stringMatching(/changed/), sent: 0 });
    // regression: a control only Chromium names with a code (a menu item's label), added after the
    // read, didn't stop the send.
    expect(
      await send(
        plainBox,
        `document.body.insertAdjacentHTML("beforeend", '<div role="menu"><div role="menuitem" tabindex="0" aria-label="Get a new code" style="display:inline-block;width:16px;height:16px"></div></div>');`,
        undefined,
        undefined,
        "generic",
      ),
    ).toMatchObject({ outcome: expect.stringMatching(/changed/), sent: 0 });
    // The box's words of a code gone after the read: only after the password is it still a code
    // challenge, which the run tells the send.
    const unsaid = `document.getElementById("say").textContent = "";`;
    expect(await send(plainBox, unsaid, undefined, undefined, "generic")).toMatchObject({
      outcome: expect.stringMatching(/changed/),
      sent: 0,
    });
    expect(await send(plainBox, unsaid, 250, undefined, "generic", true)).toMatchObject({
      outcome: "sent",
      sent: 1,
    });
    // regression: the click resolved a selector, so an identical replacement button took it.
    expect(
      await send(
        withButton,
        `(() => { const old = document.getElementById("go"); old.replaceWith(old.cloneNode(true)); })()`,
      ),
    ).toMatchObject({ outcome: expect.stringMatching(/changed/), sent: 0 });
    // regression: a redraw for a texted code after the last read was sent anyway.
    expect(
      await send(
        withButton,
        `document.getElementById("say").textContent = "Enter the code we texted to your phone";`,
      ),
    ).toMatchObject({ outcome: expect.stringMatching(/changed/), sent: 0 });
    // regression: with no button the send focused the field first, and its focus handler switched
    // the prompt to SMS before the form was submitted. With no button there is no send at all.
    const switchesOnFocus = `${noButton}<script>document.getElementById("code").addEventListener("focus", () => { document.getElementById("say").textContent = "Enter the code we texted to your phone"; });</script>`;
    expect(await send(switchesOnFocus)).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
      sent: 0,
    });
    // regression: with no form, Enter went to whatever had focus, here another field. No checked
    // way to send it: nothing is sent, and no key is pressed.
    const noForm = `<div role="dialog">${label}<input id="code" autocomplete="one-time-code"><input id="other"></div><script>document.getElementById("code").addEventListener("focus", () => document.getElementById("other").focus()); document.getElementById("other").addEventListener("keydown", (event) => { if (event.key === "Enter") window.sent = (window.sent ?? 0) + 1; });</script>`;
    expect(await send(noForm)).toMatchObject({
      outcome: expect.stringMatching(/no button or form/),
      sent: 0,
    });
    // A button that only answers a real press: the script click is ignored and the page stays as
    // it was. A picture it loads on the click is no answer to the code. Silent, and told so.
    const trustedOnly = `<form ${answers}>${label}<input id="code" autocomplete="one-time-code"><button id="go" onclick="new Image().src = '/pixel.png'; if (!event.isTrusted) event.preventDefault();">Verify</button></form>`;
    expect(await send(trustedOnly, "", 500)).toMatchObject({ outcome: "silent", sent: 0 });
    // regression: a site still answering its request after the look for an answer was taken to
    // want a real press, so the code was taken back while the site had it. Its answer is waited
    // for, and nothing is sent again.
    const posting = (to: string) =>
      `<form onsubmit="event.preventDefault(); fetch('${to}', { method: 'POST', body: document.getElementById('code').value });">${label}<input id="code" autocomplete="one-time-code"><button id="go">Verify</button></form>`;
    // The site answers 1 s after it gets the code: the send returns only with that answer. Any send
    // that returns without one fails the checks below.
    const answeredLate = async (html: string) => {
      posted = Promise.withResolvers<void>();
      const sending = send(html);
      await Promise.race([posted.promise, sending]);
      await page.waitForTimeout(1_000);
      await answerHeld();
      return sending;
    };
    expect(await answeredLate(posting("/verify-code"))).toMatchObject({
      outcome: "sent",
      answeredWhenDone: 1,
    });
    expect(posts).toBe(1);
    // regression: a code posted to the site's API on another origin was taken for silence.
    posts = 0;
    answeredPosts = 0;
    expect(await answeredLate(posting("https://api.example.com/verify"))).toMatchObject({
      outcome: "sent",
      answeredWhenDone: 1,
    });
    expect(posts).toBe(1);
    // regression: a worker's POST and a form posted into another site's frame weren't seen, so
    // the send was taken for silence while the site had the code.
    posts = 0;
    answeredPosts = 0;
    const byWorker = `<form onsubmit="event.preventDefault(); new Worker('/worker.js').postMessage(document.getElementById('code').value);">${label}<input id="code" autocomplete="one-time-code"><button id="go">Verify</button></form>`;
    expect(await answeredLate(byWorker)).toMatchObject({ outcome: "sent", answeredWhenDone: 1 });
    expect(posts).toBe(1);
    posts = 0;
    answeredPosts = 0;
    const intoFrame = `<form action="https://verify.other.test/code" method="post" target="sink">${label}<input id="code" name="code" autocomplete="one-time-code"><button id="go">Verify</button></form><iframe name="sink" src="https://verify.other.test/blank"></iframe>`;
    expect(await answeredLate(intoFrame)).toMatchObject({ outcome: "sent", answeredWhenDone: 1 });
    expect(posts).toBe(1);
    // An answer that doesn't come in time: told as still with the site, sent once.
    posts = 0;
    answeredPosts = 0;
    expect(await send(posting("https://api.example.com/verify"), "", 500, 500)).toMatchObject({
      outcome: "in flight",
      answeredWhenDone: 0,
    });
    expect(posts).toBe(1);
  } finally {
    // Held answers go out first: closing the browser under one fails its route.
    await answerHeld();
    await browser.close();
  }
});

it("tells a code box the person started from one only Scient or the page wrote in", async () => {
  const context = await standardBrowser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.route("https://**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<form><p>Enter the code we texted you.</p><input id="code" autocomplete="one-time-code"><button>Verify</button></form>',
      }),
    );
    await page.goto("https://login.example.com/verify");
    const touched = async () =>
      decodeDetection(await evaluateInAccountsWorld(cdp, signInDetectionScript, 5_000)).otpTouched;
    expect(await touched()).toBeUndefined();
    // The page's own script, or Scient's untrusted fill, is not the person.
    await page.evaluate(
      `(() => { const box = document.getElementById("code"); box.value = "1"; box.dispatchEvent(new Event("input", { bubbles: true })); box.value = ""; })()`,
    );
    expect(await touched()).toBeUndefined();
    // Two digits of the person's own, then deleted: the box is still theirs.
    await page.locator("#code").pressSequentially("48");
    expect(await touched()).toBe(true);
    await page.locator("#code").fill("");
    expect(await touched()).toBe(true);
  } finally {
    await context.close();
  }
});
