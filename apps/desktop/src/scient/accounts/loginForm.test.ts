// oxlint-disable effecttsgo/node-builtin-import -- Generate ephemeral synthetic values instead of credential fixtures.
import * as NodeCrypto from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { collectLoginFields } from "@t3tools/shared/scientLoginFields";
import {
  loginFillScript,
  loginDocumentState,
  loginFormReportScript,
  pageSecretsScript,
  signInPageStateScript,
  submitPageLookScript,
} from "./loginFields.ts";
import { installLoginFormDetection } from "./autofill.ts";
import { scanStep } from "./hujiScanStep.ts";
import { detailField } from "./detailFields.ts";
import { installSignInCapture } from "./capture.ts";

function fixture(
  html = '<form><input autocomplete="username"><input type="password"><input autocomplete="one-time-code"><button type="submit"><span>Go</span></button></form>',
) {
  document.body.innerHTML = html;
  const inputs = [...document.querySelectorAll("input")];
  const stack = new DisposableStack();
  for (const input of inputs)
    stack.use(vi.spyOn(input, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList));
  return {
    inputs,
    [Symbol.dispose]() {
      stack.dispose();
      document.body.replaceChildren();
    },
  };
}

it("fills through native setters and input/change events while refusing a changed origin", () => {
  using f = fixture();
  document.body.insertAdjacentHTML(
    "afterbegin",
    '<form id="newsletter"><input type="email"></form>',
  );
  const newsletter = document.querySelector<HTMLInputElement>("#newsletter input")!;
  using _newsletterRect = vi
    .spyOn(newsletter, "getClientRects")
    .mockReturnValue({ length: 1 } as DOMRectList);
  const values = {
    username: NodeCrypto.randomBytes(16).toString("hex"),
    password: NodeCrypto.randomBytes(16).toString("hex"),
    otp: NodeCrypto.randomBytes(16).toString("hex"),
  };
  const events: string[] = [];
  for (const input of f.inputs) {
    for (const type of ["input", "change"]) input.addEventListener(type, () => events.push(type));
    Object.defineProperty(input, "value", {
      get: () =>
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.get?.call(input),
      set: () => {
        throw new Error("Framework override must be bypassed.");
      },
    });
  }
  expect(window.eval(loginFillScript(values, "https://other.example.test"))).toBe(false);
  expect(f.inputs.every((input) => input.value === "")).toBe(true);
  expect(window.eval(loginFillScript(values, location.origin))).toBe(true);
  expect(f.inputs.every((input, index) => input.value === Object.values(values)[index])).toBe(true);
  expect(newsletter.value === "").toBe(true);
  expect(events).toEqual(["input", "change", "input", "change", "input", "change"]);
});

it("fills the empty password beside the username the page already holds, and only that one", () => {
  // Microsoft's password step: the email in a text box moved out of sight, the password on show.
  using f = fixture(
    '<form><div aria-hidden="true"><input type="text" name="loginfmt" tabindex="-1"></div><input type="password" name="passwd" autocomplete="current-password"><button type="submit">Sign in</button></form>',
  );
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      () => {},
    ),
  };
  const [email, password] = f.inputs as [HTMLInputElement, HTMLInputElement];
  const secret = NodeCrypto.randomUUID();
  const page = "Ada@Example.com";
  const report = () => window.eval(loginFormReportScript);
  const fill = (usernameExpected: string) =>
    window.eval(
      loginFillScript({ usernameExpected, password: secret }, location.origin, {
        documentId: loginDocumentState()!.documentId,
        automatic: true,
      }),
    );
  // Nothing filled in, or a password already there: no username to match.
  expect(report()).not.toHaveProperty("prefilledUsername");
  email.value = page;
  password.value = "typed";
  expect(report()).not.toHaveProperty("prefilledUsername");
  password.value = "";
  expect(report()).toMatchObject({ hasValues: true, prefilledUsername: page });
  // The page names someone else by the time the password arrives: it gets nothing.
  email.value = "bob@example.com";
  expect(fill(page)).toBe(false);
  expect(password.value).toBe("");
  email.value = page;
  let touched = 0;
  email.addEventListener("input", () => touched++);
  expect(fill(page)).toBe(true);
  expect([email.value, password.value === secret, touched]).toEqual([page, true, 0]);
  // Once per box, however it was emptied: not even asked for again.
  password.value = "";
  expect(report()).not.toHaveProperty("prefilledUsername");
  expect(fill(page)).toBe(false);
});

it("takes a page's own username only from one plain sign-in form, when reported and when filled", () => {
  using _rects = vi
    .spyOn(HTMLElement.prototype, "getClientRects")
    .mockReturnValue({ length: 1 } as DOMRectList);
  using _page = { [Symbol.dispose]: () => document.body.replaceChildren() };
  const secret = NodeCrypto.randomUUID();
  const ada = "ada@example.com";
  const show = (html: string) => {
    document.body.innerHTML = html;
    const stop = installLoginFormDetection(
      () => true,
      () => {},
    );
    return {
      named: () => window.eval(loginFormReportScript)?.prefilledUsername,
      fill: () =>
        window.eval(
          loginFillScript(
            { usernameExpected: ada, password: secret, otp: "123456" },
            location.origin,
            { documentId: loginDocumentState()!.documentId, automatic: true },
          ),
        ),
      holdsSecret: () =>
        [...document.querySelectorAll("input")].some((input) =>
          [secret, "123456"].includes(input.value),
        ),
      type: (selector: string) => {
        const event = new Event("input", { bubbles: true });
        Object.defineProperty(event, "isTrusted", { value: true });
        document.querySelector(selector)!.dispatchEvent(event);
      },
      [Symbol.dispose]: stop,
    };
  };
  const signIn = `<form action="/login"><input name="username" value="${ada}"><input type="password"><button>Sign in</button></form>`;
  const profile = `<form action="/profile"><input type="email" value="${ada}"><button>Save</button></form>`;
  // Another form's email is no sign-in's username: each password goes only with its own form's.
  {
    using tab = show(
      `${profile}<form action="/login"><input name="username" id="bob" value="bob"><input type="password"><button>Sign in</button></form>`,
    );
    expect(tab.named()).toBe("bob");
    expect(tab.fill()).toBe(false);
    tab.type("#bob");
    expect(tab.named()).toBeUndefined();
    expect(tab.fill()).toBe(false);
    expect(tab.holdsSecret()).toBe(false);
  }
  // Who signs in, or what the password is for, isn't plain: the person fills it.
  for (const html of [
    `<form><input type="email" value="${ada}"><input type="email" value="bob@example.com"><input type="password"></form>`,
    `<form><input type="email" value="${ada}"><input name="team" value="bob"><input type="password"></form>`,
    `<div><input type="email" value="${ada}"></div><div><input name="login" value="bob"><input type="password"></div>`,
    `${signIn}<form><input name="login" value="bob"><input type="password"></form>`,
    `<form><input name="username" value="${ada}"><input type="password" autocomplete="current-password"><input type="password" autocomplete="new-password"></form>`,
    `<form action="/signup"><input type="email" value="${ada}"><input type="password"><button>Create account</button></form>`,
    `<form aria-label="Register"><input type="email" value="${ada}"><input type="password"><button>Continue</button></form>`,
    `<form id="entry"><input type="email" value="${ada}"><input type="password"></form><button form="entry">Create account</button>`,
    `<form action="/login"><input type="email" value="${ada}"><input type="password"><button formaction="/register">Continue</button></form>`,
    `<form><input type="email" value="${ada}"><input type="password"><button type="button">Show</button><button type="button">Sign up</button></form>`,
    // Nothing that also says it signs in makes up for one word of signing up.
    signIn.replace("</form>", "<button>Create account</button></form>"),
    ...[
      'type="button">Sign in with Google',
      'type="reset">Back to sign in',
      ">Sign in",
      "><span>Sign\n in with</span><span>Google</span>",
      ">Sign in with Google (passwordless)",
    ].map(
      (other) =>
        `<form action="/register"><input name="username" value="${ada}"><button ${other}</button><input type="password"><button>Register</button></form>`,
    ),
    `<form><input type="email" value="${ada}"><input type="password"><button name="action" value="account">Create</button></form>`,
    `<form><input type="email" value="${ada}"><input type="password"><button name="action" value="account"><u>C</u>reate</button></form>`,
    // Any part of an address says it, not only the last.
    ...['action="/register/session"><button', '><button formaction="/register/session"'].map(
      (address) =>
        `<form ${address}>Continue</button><input type="email" value="${ada}"><input type="password"></form>`,
    ),
    // Markup breaks a label's words over lines and elements, and sites word it their own way.
    ...[
      "Sign\n  up",
      "Create\n an  account",
      "Create your account",
      "Create a new account",
      "Register and sign\n in",
      "<span>Register</span><span>now</span>",
      "Register<b>now</b>",
      "<span>Reg</span>ister<br>now",
      'Sign <span style="display:none">in</span><span>up</span>',
    ].map(
      (label) =>
        `<form><input type="email" value="${ada}"><input type="password"><button>${label}</button></form>`,
    ),
  ]) {
    using tab = show(html);
    expect([html, tab.named(), tab.fill(), tab.holdsSecret()]).toEqual([
      html,
      undefined,
      false,
      false,
    ]);
  }
  // Nor on a sign-up page, by its address or its title, whatever its form says.
  {
    const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
    const before = location.href;
    using _url = { [Symbol.dispose]: () => happy.setURL(before) };
    happy.setURL(new URL("/register/session", before).href);
    for (const html of [signIn, signIn.replace("Sign in", "Continue").replace("/login", "/next")]) {
      using tab = show(html);
      expect([tab.named(), tab.fill(), tab.holdsSecret()]).toEqual([undefined, false, false]);
    }
  }
  {
    using _title = { [Symbol.dispose]: () => (document.title = "") };
    document.title = "Create your account";
    using titled = show(signIn);
    expect([titled.named(), titled.fill()]).toEqual([undefined, false]);
    document.title = "Sign in to your account";
    expect(titled.named()).toBe(ada);
  }
  // Only its own form's "Remember me" is ticked.
  {
    const remember = '<label><input type="checkbox">Remember me</label>';
    using tab = show(
      `<form>${remember}</form>${signIn.replace("<button>", `${remember}<button>`)}`,
    );
    expect(tab.fill()).toBe(true);
    const boxes = [...document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((box) => box.checked)).toEqual([false, true]);
  }
  // The same document changes after it was reported: the late password goes nowhere.
  for (const change of [
    (form: HTMLFormElement) =>
      form.insertAdjacentHTML("beforeend", '<input type="password" autocomplete="new-password">'),
    (form: HTMLFormElement) =>
      form.insertAdjacentHTML("afterbegin", '<input type="email" value="bob@example.com">'),
    (form: HTMLFormElement) => {
      form.querySelector("input[type=password]")!.outerHTML =
        '<input name="code" autocomplete="one-time-code">';
    },
    (form: HTMLFormElement) => form.setAttribute("aria-label", "Create account"),
  ]) {
    using tab = show(signIn.replace("Sign in", "Continue").replace("/login", "/next"));
    expect(tab.named()).toBe(ada);
    change(document.querySelector("form")!);
    expect([String(change), tab.fill(), tab.holdsSecret()]).toEqual([String(change), false, false]);
  }
});

it("captures trusted submit controls and Enter once, after guest permission and a nonempty password", () => {
  using f = fixture();
  let permitted = false;
  const captured: { username: string; password: string }[] = [];
  using _capture = {
    [Symbol.dispose]: installSignInCapture(
      () => permitted,
      (value) => captured.push(value),
    ),
  };
  using time = vi.spyOn(performance, "now").mockReturnValue(0);
  const form = document.querySelector("form")!;
  const dispatch = (target: Element, event: Event) => {
    Object.defineProperty(event, "isTrusted", { value: true });
    target.dispatchEvent(event);
  };
  const username = NodeCrypto.randomBytes(16).toString("hex");
  const password = NodeCrypto.randomBytes(16).toString("hex");
  f.inputs[0]!.value = username;
  f.inputs[1]!.value = password;
  dispatch(form, new Event("submit", { bubbles: true, cancelable: true }));
  expect(captured).toHaveLength(0);
  permitted = true;
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(captured).toHaveLength(0);
  dispatch(
    document.querySelector("span")!,
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  dispatch(f.inputs[1]!, new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  dispatch(form, new Event("submit", { bubbles: true, cancelable: true }));
  expect(captured).toHaveLength(1);
  expect(captured[0]?.username === username && captured[0]?.password === password).toBe(true);
  time.mockReturnValue(5_000);
  f.inputs[1]!.value = "";
  // A username step on its own, which the desktop carries to the password step.
  dispatch(form, new Event("submit", { bubbles: true }));
  expect(captured).toHaveLength(2);
  expect(captured[1]).toMatchObject({ step: "username", password: "" });
  f.inputs[1]!.value = password;
  dispatch(f.inputs[1]!, new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(captured).toHaveLength(3);
  expect(captured[2]).toMatchObject({ step: "password", path: location.pathname });
  time.mockReturnValue(10_000);
  dispatch(form, new Event("submit", { bubbles: true, cancelable: true }));
  expect(captured).toHaveLength(4);
});

it("reads a box's visible label and title, so a masked code box gets no password and no save", () => {
  document.body.innerHTML =
    '<form><label for="code">Temporary code</label><input id="code" name="code" type="password"><button type="submit">Enter</button></form>' +
    '<form hidden><input name="username"><input type="password" name="o_password" title="OTP code"></form>';
  const [code, , otpBox] = [...document.querySelectorAll("input")] as HTMLInputElement[];
  using _rect = vi.spyOn(code!, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
  using _page = { [Symbol.dispose]: () => document.body.replaceChildren() };
  const captured: unknown[] = [];
  using _capture = {
    [Symbol.dispose]: installSignInCapture(
      () => true,
      (value) => captured.push(value),
    ),
  };
  const secret = NodeCrypto.randomUUID();
  expect(window.eval(loginFillScript({ password: secret }, location.origin))).toBe(false);
  expect(code!.value).toBe("");
  // A code the user typed is not a sign-in to save.
  code!.value = String(NodeCrypto.randomInt(100_000, 999_999));
  const submit = new Event("submit", { bubbles: true });
  Object.defineProperty(submit, "isTrusted", { value: true });
  document.querySelector("form")!.dispatchEvent(submit);
  expect(captured).toEqual([]);
  // HUJI's OTP tab: o_password titled "OTP code" takes only a code.
  document.querySelector("form")!.toggleAttribute("hidden", true);
  document.querySelectorAll("form")[1]!.toggleAttribute("hidden", false);
  using _otpRect = vi
    .spyOn(otpBox!, "getClientRects")
    .mockReturnValue({ length: 1 } as DOMRectList);
  expect(window.eval(loginFillScript({ password: secret }, location.origin))).toBe(false);
  expect(otpBox!.value).toBe("");
});

it("automatically fills each box once, never a typed one, and rejects a stale same-origin page", () => {
  using f = fixture();
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      () => undefined,
    ),
  };
  const state = loginDocumentState()!;
  const values = { password: NodeCrypto.randomUUID() };
  const options = { documentId: state.documentId, automatic: true };
  expect(
    window.eval(loginFillScript(values, location.origin, { ...options, documentId: "stale" })),
  ).toBe(false);
  f.inputs[0]!.value = NodeCrypto.randomUUID();
  expect(window.eval(loginFillScript(values, location.origin, options))).toBe(false);
  f.inputs[0]!.value = "";
  const edited = new Event("input", { bubbles: true });
  Object.defineProperty(edited, "isTrusted", { value: true });
  f.inputs[0]!.dispatchEvent(edited);
  expect(window.eval(loginFillScript(values, location.origin, options))).toBe(false);
  state.edited.delete(f.inputs[0]!);
  expect(window.eval(loginFillScript(values, location.origin, options))).toBe(true);
  f.inputs[1]!.value = "";
  expect(window.eval(loginFillScript(values, location.origin, options))).toBe(false);
  expect(window.eval(loginFillScript(values, location.origin))).toBe(true);
});

it("replaces a refused password only while the box still holds Scient's own typing", () => {
  using f = fixture();
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      () => undefined,
    ),
  };
  const state = loginDocumentState()!;
  const options = { documentId: state.documentId, automatic: true };
  const [refused, next] = [NodeCrypto.randomUUID(), NodeCrypto.randomUUID()];
  expect(
    window.eval(loginFillScript({ username: "ada", password: refused }, location.origin, options)),
  ).toBe(true);
  const again = { username: "ada", password: next, passwordExpected: refused };
  // Not what Scient typed there: kept.
  f.inputs[1]!.value = "person-typed";
  expect(window.eval(loginFillScript(again, location.origin, options))).toBe(false);
  expect(f.inputs[1]!.value).toBe("person-typed");
  // Scient's own typing, untouched: the next version goes over it.
  f.inputs[1]!.value = refused;
  expect(window.eval(loginFillScript(again, location.origin, options))).toBe(true);
  expect(f.inputs[1]!.value).toBe(next);
  // The person typed in the box (even the same value back): never replaced.
  const edited = new Event("input", { bubbles: true });
  Object.defineProperty(edited, "isTrusted", { value: true });
  f.inputs[1]!.dispatchEvent(edited);
  const third = { username: "ada", password: refused, passwordExpected: next };
  expect(window.eval(loginFillScript(third, location.origin, options))).toBe(false);
  expect(f.inputs[1]!.value).toBe(next);
});

it("never fills an automatic password whose username fits no box, as on HUJI's email tab", () => {
  using f = fixture(
    '<form><label for="mail">Email</label><input id="mail" name="username"><input type="password"></form>',
  );
  const [mail, password] = f.inputs;
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      () => undefined,
    ),
  };
  const options = { documentId: loginDocumentState()!.documentId, automatic: true };
  const id = { username: "123456789", password: NodeCrypto.randomUUID() };
  expect(window.eval(loginFillScript(id, location.origin, options))).toBe(false);
  expect([mail!.value, password!.value]).toEqual(["", ""]);
  // The person's own choice from the key goes in whole.
  expect(window.eval(loginFillScript(id, location.origin))).toBe(true);
  expect([mail!.value, password!.value]).toEqual([id.username, id.password]);
});

it("fills a change form's new boxes and its current one, reports its rules, and sends the new one", () => {
  using f = fixture(
    '<form><p>Use at least 12 characters, with a symbol. Your code is 482913.</p><input type="password" name="old"><input type="password" name="next" minlength="12"><input type="password" name="again"><button type="submit">Change</button></form>',
  );
  const { inputs } = f;
  const reports: Array<{ readonly newPassword?: object }> = [];
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      (form) => reports.push(form),
    ),
  };
  // What the form's words state leaves the page; the words themselves (a code here) don't.
  expect(reports[0]?.newPassword).toEqual({
    minLength: 12,
    maxLength: -1,
    pattern: "",
    passwordRules: "",
    statedMinLength: 12,
    statedMaxLength: -1,
    required: ["symbol"],
    noSymbols: false,
    refusal: false,
  });
  expect(JSON.stringify(reports[0])).not.toContain("482913");
  const [current, fresh] = [NodeCrypto.randomUUID(), NodeCrypto.randomUUID()];
  expect(
    window.eval(loginFillScript({ password: current, newPassword: fresh }, location.origin)),
  ).toBe(true);
  expect(inputs.map((input) => input.value)).toEqual([current, fresh, fresh]);
  const captured: Array<{ password: string; newPassword?: string }> = [];
  using _capture = {
    [Symbol.dispose]: installSignInCapture(
      () => true,
      (value) => captured.push(value),
    ),
  };
  const submit = new Event("submit", { bubbles: true, cancelable: true });
  Object.defineProperty(submit, "isTrusted", { value: true });
  document.querySelector("form")!.dispatchEvent(submit);
  expect(captured).toMatchObject([{ password: current, newPassword: fresh }]);
});

it("fills one change form only, never one naming another account, and sends only a valid one", () => {
  // The change form for "bea", and another form with a new-password box below it.
  using f = fixture(
    '<form id="change"><input type="email" name="email" value="bea@example.test"><input type="password" name="next" autocomplete="new-password" required><button type="submit">Change</button></form><form id="other"><input type="password" name="pin" autocomplete="new-password"></form>',
  );
  const { inputs } = f;
  const fresh = NodeCrypto.randomUUID();
  // The first new-password box's form, and nothing outside it.
  expect(window.eval(loginFillScript({ newPassword: fresh }, location.origin))).toBe(true);
  expect(inputs.map((input) => input.value)).toEqual(["bea@example.test", fresh, ""]);
  // A Fix for "ada" types nothing into a form that shows "bea".
  const next = inputs[1]!;
  next.value = "";
  expect(
    window.eval(
      loginFillScript({ username: "ada@example.test", newPassword: fresh }, location.origin),
    ),
  ).toBe(false);
  expect(next.value).toBe("");
  // A click on Change while the form can't be sent (its new password still empty) sends nothing.
  const captured: unknown[] = [];
  using _capture = {
    [Symbol.dispose]: installSignInCapture(
      () => true,
      (value) => captured.push(value),
    ),
  };
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  Object.defineProperty(click, "isTrusted", { value: true });
  document.querySelector("button")!.dispatchEvent(click);
  expect(captured).toEqual([]);
});

it("never fills a password for another username than the one in the username box", () => {
  using f = fixture();
  const [username, password] = f.inputs as [HTMLInputElement, HTMLInputElement];
  username.value = "someone@example.test";
  const secret = NodeCrypto.randomUUID();
  expect(window.eval(loginFillScript({ password: secret }, location.origin))).toBe(false);
  expect(password.value).toBe("");
  expect(
    window.eval(
      loginFillScript({ username: "someone@example.test", password: secret }, location.origin),
    ),
  ).toBe(true);
  expect(password.value).toBe(secret);
});

it("never fills a password beside another name when the page keeps the box outside its form", () => {
  using f = fixture(
    '<form id="entry"><input type="email"><button>Create account</button></form><input type="password" form="entry">',
  );
  const [email, password] = f.inputs as [HTMLInputElement, HTMLInputElement];
  using _button = vi
    .spyOn(document.querySelector("button")!, "getClientRects")
    .mockReturnValue({ length: 1 } as DOMRectList);
  const ada = { username: "ada@example.com", password: NodeCrypto.randomUUID() };
  const fill = () => window.eval(loginFillScript(ada, location.origin));
  email.value = "bob@example.com";
  expect(fill()).toBe(false);
  expect([email.value, password.value]).toEqual(["bob@example.com", ""]);
  email.value = ada.username;
  expect(fill()).toBe(true);
  expect(password.value).toBe(ada.password);
});

it("submits only a complete sign-in, and only when asked", () => {
  using f = fixture();
  const form = document.querySelector("form")!;
  using submitted = vi.spyOn(form, "requestSubmit").mockImplementation(() => undefined);
  const username = NodeCrypto.randomBytes(8).toString("hex");
  const password = NodeCrypto.randomBytes(8).toString("hex");
  window.eval(loginFillScript({ username, password }, location.origin));
  expect(submitted).not.toHaveBeenCalled();
  window.eval(loginFillScript({ password }, location.origin, { submit: true }));
  expect(submitted).not.toHaveBeenCalled();
  window.eval(loginFillScript({ username, password }, location.origin, { submit: true }));
  expect(submitted).toHaveBeenCalledOnce();
  expect(f.inputs[1]?.value).toBe(password);
});

it("ticks remember me beside a filled password, but never a shared-computer option", () => {
  using f = fixture();
  const form = document.querySelector("form")!;
  form.insertAdjacentHTML(
    "beforeend",
    '<label><input type="checkbox" id="shared">Public computer, do not remember me</label>' +
      '<label><input type="checkbox" id="keep">Keep me signed in</label>',
  );
  const password = NodeCrypto.randomBytes(16).toString("hex");
  expect(window.eval(loginFillScript({ password }, location.origin))).toBe(true);
  expect(f.inputs[1]?.value).toBe(password);
  expect(document.querySelector<HTMLInputElement>("#keep")?.checked).toBe(true);
  expect(document.querySelector<HTMLInputElement>("#shared")?.checked).toBe(false);
});

it("tells a finished sign-in from a code step: only no login or code box left is done", () => {
  const shows = (html: string) => {
    using _page = fixture(html);
    return window.eval(signInPageStateScript) as string;
  };
  expect(shows('<form><input autocomplete="username"><input type="password"></form>')).toBe(
    "login",
  );
  // regression: a redirect to a code-only step read as no login form, so as success.
  expect(shows('<form><input autocomplete="one-time-code"></form>')).toBe("code");
  expect(shows('<main><input type="search" name="q"></main>')).toBe("done");
});

it("fills a formless change box only inside its own container, never by a search's button", () => {
  // No forms: the change box with its button, then a search box with its own password field.
  using f = fixture(
    '<div id="change"><input type="password" name="next" autocomplete="new-password"><input type="password" name="again" autocomplete="new-password"><button>Change password</button></div><div id="search"><input type="password" name="pin" autocomplete="new-password"><button>Find</button></div>',
  );
  const { inputs } = f;
  // The change box's own container only, nothing in the search's.
  const fresh = NodeCrypto.randomUUID();
  expect(window.eval(loginFillScript({ newPassword: fresh }, location.origin))).toBe(true);
  expect(inputs.map((input) => input.value)).toEqual([fresh, fresh, ""]);
  // The search's box first: its "Find" button makes no change form of it, so nothing is filled.
  document.body.prepend(document.querySelector("#search")!);
  for (const input of inputs) input.value = "";
  expect(window.eval(loginFillScript({ newPassword: fresh }, location.origin))).toBe(false);
  expect(inputs.map((input) => input.value)).toEqual(["", "", ""]);
  // A wrapper whose only "Save" sits above its boxes (another section's) is no change form.
  using _layout = fixture(
    '<div><button>Save layout</button><input type="password" name="next" autocomplete="new-password"><input type="password" name="again" autocomplete="new-password"></div>',
  );
  expect(window.eval(loginFillScript({ newPassword: fresh }, location.origin))).toBe(false);
});

it("reads a page's secrets only in the document its form report named", () => {
  using f = fixture();
  const reports: Array<{ readonly documentId: string }> = [];
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      (form) => reports.push(form),
    ),
  };
  const key = "otpauth://totp/Example:ada?secret=JBSWY3DPEHPK3PXP";
  const link = document.createElement("a");
  link.href = key;
  link.textContent = "Can't scan?";
  f.inputs[0]!.form!.append(link);
  const documentId = reports[0]!.documentId;
  expect(window.eval(pageSecretsScript("two-factor-setup", documentId))).toMatchObject({
    setup: { uris: [key] },
  });
  expect(window.eval(pageSecretsScript("two-factor-setup", "another-document"))).toBeNull();
});

it("fills a formless change box with no container of its own nowhere, never the whole page", () => {
  // regression: no form and no button beside the box used to fall back to the whole document,
  // and a button anywhere on the page made the body its container.
  using f = fixture(
    '<div><div><input type="password" name="next" autocomplete="new-password"></div></div><div><input type="password" name="pin" autocomplete="new-password"></div><button>Search</button>',
  );
  const { inputs } = f;
  const fresh = NodeCrypto.randomUUID();
  expect(window.eval(loginFillScript({ newPassword: fresh }, location.origin))).toBe(false);
  expect(inputs.map((input) => input.value)).toEqual(["", ""]);
});

it("refreshes a code only over Scient's own earlier one, never over what the person typed", () => {
  using f = fixture('<form><input autocomplete="one-time-code" name="code"></form>');
  const box = f.inputs[0]!;
  box.value = "123456";
  expect(
    window.eval(loginFillScript({ otp: "654321", otpExpected: "111111" }, location.origin)),
  ).toBe(false);
  expect(box.value).toBe("123456");
  box.value = "111111";
  expect(
    window.eval(loginFillScript({ otp: "654321", otpExpected: "111111" }, location.origin)),
  ).toBe(true);
  expect(box.value).toBe("654321");
  // Cleared for a fresh one: the next code goes in.
  box.value = "";
  expect(
    window.eval(loginFillScript({ otp: "777777", otpExpected: "654321" }, location.origin)),
  ).toBe(true);
  expect(box.value).toBe("777777");
});

it("reads the page right after a change's answer: boxes gone, and its alerts' refusal", () => {
  document.body.innerHTML =
    '<main><p role="alert">Your current password is incorrect.</p><p>Welcome back</p></main>';
  const alert = document.querySelector("p")!;
  using _rect = vi.spyOn(alert, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
  using _page = { [Symbol.dispose]: () => document.body.replaceChildren() };
  expect(window.eval(submitPageLookScript)).toMatchObject({
    formGone: true,
    refusal: true,
    origin: location.origin,
  });
  alert.textContent = "Password changed.";
  expect(window.eval(submitPageLookScript)).toMatchObject({ formGone: true, refusal: false });
});

it("never puts a saved username in a home page's sign-up box", () => {
  const fills = (form: string) => {
    using page = fixture(form);
    using _detection = {
      [Symbol.dispose]: installLoginFormDetection(
        () => true,
        () => undefined,
      ),
    };
    const state = loginDocumentState()!;
    const filled = window.eval(
      loginFillScript({ username: "reader@example.com" }, location.origin, {
        documentId: state.documentId,
        automatic: true,
      }),
    );
    return filled && page.inputs[0]!.value;
  };
  expect(fills('<form action="/signup"><input type="email"></form>')).toBe(false);
  expect(fills('<form action="/login"><input type="email"></form>')).toBe("reader@example.com");
});

it("reports a code step on its own, as a code and never as a form to fill", () => {
  const reports = (html: string) => {
    using _page = fixture(html);
    const sent: Array<{
      readonly code?: true;
      readonly oneTimeCode?: true;
      readonly hasPassword: boolean;
    }> = [];
    using _detection = {
      [Symbol.dispose]: installLoginFormDetection(
        () => true,
        (form) => void sent.push(form),
      ),
    };
    return sent.at(-1);
  };
  expect(
    reports('<form><input autocomplete="one-time-code"><button>Verify</button></form>'),
  ).toMatchObject({ code: true, oneTimeCode: true, hasPassword: false });
  // A box the kit takes for a code by its words alone: a code step, with no one-time mark.
  const plain = reports(
    '<form><label for="c">Verification code</label><input id="c"><button>Verify</button></form>',
  );
  expect(plain).toMatchObject({ code: true });
  expect(plain?.oneTimeCode).toBeUndefined();
  // Autocomplete values a site sets only to stop autofill hide no code step.
  for (const purpose of ["nope", "off", "chrome-off"])
    expect(
      reports(
        `<form><label for="c">Verification code</label><input id="c" autocomplete="${purpose}"><button>Verify</button></form>`,
      )?.code,
    ).toBe(true);
  // A checkout: a ZIP, a card's 4-digit security code and a promo box are no sign-in's code.
  for (const box of [
    '<label for="z">ZIP code</label><input id="z" inputmode="numeric" maxlength="5">',
    '<label for="s">Security code (CVV)</label><input id="s" inputmode="numeric" maxlength="4">',
    '<input name="csc" autocomplete="cc-csc" inputmode="numeric" maxlength="4">',
    '<label for="d">Code</label><input id="d" autocomplete="shipping postal-code">',
    '<label for="p">Promo code</label><input id="p">',
    '<label for="g">Gift card code</label><input id="g">',
  ])
    expect(reports(`<form>${box}<button>Apply</button></form>`)?.code).toBeUndefined();
  // A code box beside the password is the sign-in form itself, filled as before.
  expect(
    reports('<form><input type="password"><input autocomplete="one-time-code"></form>')?.code,
  ).toBeUndefined();
  expect(reports('<main><input type="search" name="q"></main>')).toBeUndefined();
});

it("reveals HUJI’s QR once after the PIN and waits for a visible scan target", () => {
  using _form = fixture(
    '<button type="button">Show QR code</button><canvas hidden id="qr"></canvas>',
  );
  const button = document.querySelector("button")!;
  const qr = document.querySelector("canvas")!;
  const show = vi.fn();
  button.addEventListener("click", show);
  button.innerText = "Show QR code";
  for (const element of [button, qr]) {
    element.checkVisibility = () => !element.hidden;
    element.getClientRects = () => ({ length: element.hidden ? 0 : 1 }) as DOMRectList;
  }
  qr.getBoundingClientRect = () => ({ width: 185, height: 185 }) as DOMRect;
  qr.scrollIntoView = vi.fn();
  const world = {};
  const run = window.eval(`(location, globalThis, reveal)=>${scanStep}(reveal)`);
  const origin = "https://gauth.huji.ac.il";
  const look = (reveal = true) => run({ origin }, world, reveal)?.qr;
  let text = "Show QR code";
  using _text = vi.spyOn(document.body, "innerText", "get").mockImplementation(() => text);
  look();
  text = "PIN: 1234";
  const logo = document.body.appendChild(document.createElement("canvas"));
  logo.className = "campus-photo";
  button.scrollIntoView = vi.fn();
  logo.getClientRects = () => ({ length: 1 }) as DOMRectList;
  logo.checkVisibility = () => true;
  logo.getBoundingClientRect = qr.getBoundingClientRect;
  expect(look(false)).toBeUndefined();
  button.type = "submit";
  look();
  button.type = "button";
  run({ origin: "https://example.org" }, world, true);
  look(false);
  expect(show).not.toHaveBeenCalled();
  expect(look()).toBeUndefined();
  expect(look()).toBeUndefined();
  expect(show).toHaveBeenCalledTimes(1);
  expect(button.scrollIntoView).toHaveBeenCalledTimes(1);
  qr.hidden = false;
  expect(look()).toBe(qr);
  expect(look(false)).toBe(qr);
  expect(qr.scrollIntoView).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("resize"));
  expect(qr.scrollIntoView).toHaveBeenCalledTimes(2);
  expect(show).toHaveBeenCalledTimes(1);
  qr.hidden = true;
  window.dispatchEvent(new Event("resize"));
  expect(qr.scrollIntoView).toHaveBeenCalledTimes(2);
  expect(look(false)).toBeUndefined();
});

it.each([
  ['<div class="btn btn-primary"></div>', true],
  ["<button></button>", true],
  ["<summary></summary>", true],
  ['<button type="submit"></button>', false],
  ['<a href="/send"></a>', false],
  ['<button formaction="/send"></button>', false],
  ['<button aria-disabled="true"></button>', false],
] as const)("handles a HUJI reveal in a form (%s)", (html, automatic) => {
  using _form = fixture(
    `<form id="frm"><h2>Scan the QR code</h2><canvas></canvas>${html}<canvas hidden></canvas></form>`,
  );
  const form = document.querySelector("form")!;
  const control = form.children[2] as HTMLElement;
  const qr = form.lastElementChild as HTMLElement;
  const submit = vi.fn((event: Event) => event.preventDefault());
  const click = vi.fn((event: Event) =>
    expect(event.defaultPrevented).toBe(control.matches("button")),
  );
  form.addEventListener("submit", submit);
  control.addEventListener("click", click);
  control.innerText = "Show \u200fQR";
  for (const el of form.children) {
    const node = el as HTMLElement;
    node.checkVisibility = () => !node.hidden;
    node.getClientRects = () => ({ length: node.hidden ? 0 : 1 }) as DOMRectList;
    node.getBoundingClientRect = () => ({ width: 180, height: 180 }) as DOMRect;
    node.scrollIntoView = vi.fn();
  }
  const world = {};
  const run = window.eval(`(location,globalThis)=>${scanStep}(true)`);
  const look = () => run({ origin: "https://gauth.huji.ac.il" }, world);
  using _text = vi
    .spyOn(document.body, "innerText", "get")
    .mockReturnValue("Scan the QR code\nYour card PIN\u00a0code: 1234 - Save your PIN card code");
  // The first square below the heading is a logo. A failed decode must
  // leave both automatic and manual reveal available.
  expect(look()?.qr).toBe(form.children[1]);
  expect(click).not.toHaveBeenCalled();
  const expected = automatic
    ? "reveal-requested"
    : control.matches('[type="submit"]')
      ? "submit-control"
      : control.matches("a")
        ? "link-control"
        : "manual-reveal";
  expect(look()).toBe(expected);
  expect(look()).toBe(expected);
  expect(click).toHaveBeenCalledTimes(automatic ? 1 : 0);
  expect(submit).not.toHaveBeenCalled();
  expect(control.scrollIntoView).toHaveBeenCalledTimes(1);
  qr.hidden = false;
  expect(look()).toEqual({ qr, pin: "1234" });
  expect(click).toHaveBeenCalledTimes(automatic ? 1 : 0);
});

it("guides the verification step only when its field is visible, without reading its value", () => {
  using f = fixture(
    '<form id="frm"><input id="tz9"><input id="email"><label>Verification code<input hidden></label></form>',
  );
  const code = f.inputs[2]!;
  for (const input of f.inputs) {
    input.checkVisibility = () => !input.hidden;
    input.getClientRects = () => ({ length: 1 }) as DOMRectList;
  }
  using value = vi.spyOn(code, "value", "get");
  using _text = vi
    .spyOn(document.body, "innerText", "get")
    .mockReturnValue("Generate QR for Google Authenticator. Send verification code");
  const look = window.eval(`(location)=>${scanStep}(true)`);
  expect(look({ origin: "https://gauth.huji.ac.il" })).toBe("details");
  code.hidden = false;
  code.scrollIntoView = vi.fn();
  expect(look({ origin: "https://gauth.huji.ac.il" })).toBe("verification");
  expect(value).not.toHaveBeenCalled();
  expect(code.autocomplete).toBe("one-time-code");
  expect(code.scrollIntoView).toHaveBeenCalledOnce();
  f.inputs[0]!.focus();
  look({ origin: "https://gauth.huji.ac.il" });
  expect(document.activeElement).toBe(f.inputs[0]);
});

it("distinguishes a retained read-only HUJI ID from an active form on the scan page", () => {
  using f = fixture('<form id="frm"><input id="tz9"><button type="button">Show QR</button></form>');
  const id = f.inputs[0]!;
  const button = document.querySelector("button")!;
  const click = vi.fn();
  button.innerText = "Show QR";
  button.addEventListener("click", click);
  button.scrollIntoView = vi.fn();
  button.getClientRects = () => ({ length: 1 }) as DOMRectList;
  button.checkVisibility = id.checkVisibility = () => true;
  let text = "Scan the QR code";
  using _text = vi.spyOn(document.body, "innerText", "get").mockImplementation(() => text);
  const run = window.eval(`(location,globalThis)=>${scanStep}(true)`);
  const world = {};
  const look = () => run({ origin: "https://gauth.huji.ac.il" }, world);
  id.readOnly = true;
  expect(look()).toBe("id-pin-count");
  text = "PIN: 1234";
  expect(look()).toBe("id-no-heading");
  text = "Scan the QR code. PIN: 1234";
  id.readOnly = false;
  expect(look()).toBe("id-editable");
  expect(click).not.toHaveBeenCalled();
  id.readOnly = true;
  expect(look()).toBe("reveal-requested");
  expect(look()).toBe("reveal-requested");
  expect(click).toHaveBeenCalledTimes(1);
});

it("counts a wrapper and its HUJI reveal button once without touching a separate control", () => {
  using _f = fixture(
    '<div class="btn"><button type="button"></button></div><button type="button"></button>',
  );
  const nodes = [...document.querySelectorAll<HTMLElement>(".btn,button")];
  for (const node of nodes) {
    Object.defineProperty(node, "innerText", { value: "Show QR" });
    node.scrollIntoView = vi.fn();
    node.checkVisibility = () => !node.hidden;
    node.getClientRects = () => ({ length: 1 }) as DOMRectList;
  }
  using _text = vi
    .spyOn(document.body, "innerText", "get")
    .mockReturnValue("Scan the QR code. PIN: 1234");
  const click = vi.fn();
  nodes[1]!.addEventListener("click", click);
  const world = {};
  const run = window.eval(`(location,globalThis)=>${scanStep}(true)`);
  const look = () => run({ origin: "https://gauth.huji.ac.il" }, world);
  expect(look()).toBe("multiple-controls");
  expect(click).not.toHaveBeenCalled();
  nodes[2]!.hidden = true;
  expect(look()).toBe("reveal-requested");
  look();
  expect(click).toHaveBeenCalledOnce();
});

// regression: 0.6.42 read only HUJI's password tab, which Moodle's sign-in never shows, so its ID
// and email went unfilled; 0.6.41 had read the masked ID box as a password, then saved the ID.
it("reads HUJI's ID as who signs in on its code tabs, never a password, and keeps it as an ID", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x");
  // HUJI's own ids and attributes, as Moodle's sign-in shows them: the code request first.
  document.body.innerHTML =
    '<form id="hujicc-form-sms-request" method="post"><input type="password" inputmode="numeric" id="hujicc-tz9" name="tz9" autocomplete="username" minlength="9" maxlength="9"><input type="email" id="hujicc-sms-email" name="email" autocomplete="email"><button type="submit" id="hujicc-captcha-btn-sms-request">Send</button></form>' +
    '<form id="hujicc-form-otp" method="post" hidden><input type="password" inputmode="numeric" id="hujicc-otp-username" name="username" autocomplete="username" pattern="[0-9]{9}"><input type="password" inputmode="numeric" id="hujicc-otp-password" name="o_password" autocomplete="off" title="OTP code"><button type="submit" id="hujicc-captcha-btn-otp">Enter</button></form>';
  const [tz9, email, otpId, otpCode] = [...document.querySelectorAll("input")];
  const stack = new DisposableStack();
  for (const input of [tz9!, email!, otpId!, otpCode!])
    stack.use(vi.spyOn(input, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList));
  stack.defer(() => {
    document.body.replaceChildren();
    happy.setURL(before);
  });
  using _page = stack;
  const reports: Array<Record<string, unknown>> = [];
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      (form) => reports.push(form),
    ),
  };
  const captured: unknown[] = [];
  using _capture = {
    [Symbol.dispose]: installSignInCapture(
      () => true,
      (value) => captured.push(value),
    ),
  };
  // A HUJI page says it isn't the code step, so nothing sent before it is kept.
  const nothing = {
    url: location.origin,
    path: location.pathname,
    username: "",
    password: "",
    page: expect.any(String),
  };
  expect(captured).toEqual([{ ...nothing, step: "huji-page" }]);
  captured.length = 0;
  // Synthetic values in HUJI's shapes: nine digits, and a HUJI address.
  const id = String(NodeCrypto.randomInt(100_000_000, 1_000_000_000));
  const address = `${NodeCrypto.randomBytes(6).toString("hex")}@mail.huji.ac.il`;
  const options = { documentId: loginDocumentState()!.documentId, automatic: true };
  expect(reports.at(-1)).toMatchObject({ hujiStep: "sms", hasPassword: false });
  expect(reports.at(-1)?.boxes).toEqual([
    { email: false, minLength: 9, maxLength: 9, pattern: "" },
    expect.objectContaining({ email: true }),
  ]);
  // A saved username never goes into the ID box; only HUJI's own fill does, for the tab it names.
  const generic = { username: id, otherUsername: address };
  expect(window.eval(loginFillScript(generic, location.origin, options))).toBe(false);
  const values = { hujiId: id, hujiEmail: address };
  const sms = { ...options, hujiStep: "sms" as const };
  const otp = { ...options, hujiStep: "otp" as const };
  expect(window.eval(loginFillScript(values, location.origin, otp))).toBe(false);
  expect([tz9!.value, email!.value]).toEqual(["", ""]);
  // The ID goes only in the ID box, the address only in its own; nothing as a password.
  expect(window.eval(loginFillScript(values, location.origin, sms))).toBe(true);
  expect([tz9!.value, email!.value]).toEqual([id, address]);
  // Each box once: a second report of the same form fills nothing over it.
  expect(window.eval(loginFillScript(values, location.origin, sms))).toBe(false);
  // Sending the code request keeps no password, and Scient's own fill isn't kept again: the
  // submission goes with nothing to keep, so it can't confirm an earlier one.
  const trusted = <E extends Event>(event: E) => {
    Object.defineProperty(event, "isTrusted", { value: true });
    return event;
  };
  const send = () =>
    tz9!.form!.dispatchEvent(trusted(new Event("submit", { bubbles: true, cancelable: true })));
  send();
  expect(captured).toEqual([{ ...nothing, step: "huji-id" }]);
  captured.length = 0;
  // The ID the person typed goes as an ID alone, with the address beside it, once per submit.
  const typed = String(NodeCrypto.randomInt(100_000_000, 1_000_000_000));
  const typedId = (value: string) => {
    tz9!.value = value;
    tz9!.dispatchEvent(trusted(new Event("input", { bubbles: true })));
  };
  typedId(typed);
  send();
  send();
  const kept = (hujiId: string) => ({ ...nothing, step: "huji-id", username: address, hujiId });
  expect(captured).toEqual([kept(typed)]);
  // Corrected at once, the new ID goes too: the last one sent is the one HUJI answers.
  const corrected = String(NodeCrypto.randomInt(100_000_000, 1_000_000_000));
  typedId(corrected);
  send();
  expect(captured).toEqual([kept(typed), kept(corrected)]);
  captured.length = 0;
  // With OTP, without proven codes: the ID alone; the PIN and code are the person's.
  tz9!.form!.hidden = true;
  otpId!.form!.hidden = false;
  expect(window.eval(loginFormReportScript)).toMatchObject({
    hujiStep: "otp",
    hasPassword: false,
    boxes: [expect.objectContaining({ email: false, pattern: "[0-9]{9}" })],
  });
  // A fill meant for the other tab, late, puts nothing here.
  expect(window.eval(loginFillScript(values, location.origin, sms))).toBe(false);
  expect(otpId!.value).toBe("");
  // The person's PIN in the code box leaves the whole form to them, and the report says so.
  otpCode!.value = "1234";
  expect(window.eval(loginFormReportScript)).toMatchObject({ hasValues: true });
  expect(window.eval(loginFillScript(values, location.origin, otp))).toBe(false);
  otpCode!.value = "";
  expect(window.eval(loginFormReportScript)).toMatchObject({ hasValues: false });
  expect(window.eval(loginFillScript(values, location.origin, otp))).toBe(true);
  expect([otpId!.value, otpCode!.value]).toEqual([id, ""]);
  // An ID sent from With OTP is never kept: no address says whose it is.
  otpId!.value = typed;
  otpId!.dispatchEvent(trusted(new Event("input", { bubbles: true })));
  otpCode!.value = "1234567890";
  otpId!.form!.dispatchEvent(trusted(new Event("submit", { bubbles: true, cancelable: true })));
  expect(captured).toEqual([{ ...nothing, step: "huji-id" }]);
  otpId!.value = id;
  otpCode!.value = "";
  expect(window.eval(loginFillScript({ password: id }, location.origin))).toBe(false);
  expect(otpCode!.value).toBe("");
  // Scient's own sign-in reads these forms by id, and never sends a text by itself.
  const page = collectLoginFields([...document.querySelectorAll("input")], {
    skipHujiIdBoxes: true,
  });
  expect([page.username, page.password, page.otp, page.hujiStep]).toEqual([-1, -1, -1, undefined]);
});

it("fills HUJI's email alone where no ID is saved yet, and keeps no ID that isn't one", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x");
  document.body.innerHTML =
    '<form id="hujicc-form-sms-request" method="post"><input type="password" inputmode="numeric" id="hujicc-tz9" name="tz9" autocomplete="username" minlength="9" maxlength="9"><input type="email" id="hujicc-sms-email" name="email" autocomplete="email"><button type="submit">Send</button></form>';
  const [tz9, email] = [...document.querySelectorAll("input")];
  const stack = new DisposableStack();
  for (const input of [tz9!, email!])
    stack.use(vi.spyOn(input, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList));
  stack.defer(() => {
    document.body.replaceChildren();
    happy.setURL(before);
  });
  using _page = stack;
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      () => {},
    ),
  };
  const captured: unknown[] = [];
  using _capture = {
    [Symbol.dispose]: installSignInCapture(
      () => true,
      (value) => captured.push(value),
    ),
  };
  const address = `${NodeCrypto.randomBytes(6).toString("hex")}@mail.huji.ac.il`;
  const options = { documentId: loginDocumentState()!.documentId, automatic: true };
  const nothing = {
    url: location.origin,
    path: location.pathname,
    username: "",
    password: "",
    page: expect.any(String),
  };
  expect(captured).toEqual([{ ...nothing, step: "huji-page" }]);
  captured.length = 0;
  // No address, or a tab that isn't the texted code: nothing.
  expect(window.eval(loginFillScript({}, location.origin, { ...options, hujiStep: "sms" }))).toBe(
    false,
  );
  expect(
    window.eval(
      loginFillScript({ hujiEmail: address }, location.origin, { ...options, hujiStep: "otp" }),
    ),
  ).toBe(false);
  expect(
    window.eval(
      loginFillScript({ hujiEmail: address }, location.origin, { ...options, hujiStep: "sms" }),
    ),
  ).toBe(true);
  expect([tz9!.value, email!.value]).toEqual(["", address]);
  // Something not an ID sent from the ID box is kept as nothing at all.
  tz9!.value = "12345";
  const send = new Event("submit", { bubbles: true, cancelable: true });
  Object.defineProperty(send, "isTrusted", { value: true });
  tz9!.form!.dispatchEvent(send);
  expect(captured).toEqual([{ ...nothing, step: "huji-id" }]);
});

it("says on each HUJI page whether HUJI asks for the code it texted, and nothing elsewhere", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  using _url = { [Symbol.dispose]: () => happy.setURL(before) };
  const sent: unknown[] = [];
  const page = (url: string, html: string) => {
    happy.setURL(url);
    document.body.innerHTML = html;
    sent.length = 0;
    const stop = installSignInCapture(
      () => true,
      (value) => sent.push(value),
    );
    stop();
    document.body.replaceChildren();
    return [...sent];
  };
  const verify =
    '<form id="hujicc-form-sms-verify" method="post"><input id="hujicc-sms-code" name="code"></form>';
  expect(page("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login", verify)).toEqual([
    {
      url: "https://idp.cc.huji.ac.il",
      path: "/simplesaml/module.php/hujicc/login",
      step: "huji-confirmed",
      username: "",
      password: "",
      page: expect.any(String),
    },
  ]);
  expect(
    page("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login", "<form></form>"),
  ).toEqual([
    {
      url: "https://idp.cc.huji.ac.il",
      path: "/simplesaml/module.php/hujicc/login",
      step: "huji-page",
      username: "",
      password: "",
      page: expect.any(String),
    },
  ]);
  expect(page("https://example.com/login", verify)).toEqual([]);
});

it("names the document a HUJI submission and its late load come from, and none on return from history", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login");
  document.body.innerHTML =
    '<form id="hujicc-form-sms-request" method="post"><input type="password" inputmode="numeric" id="hujicc-tz9" name="tz9" minlength="9" maxlength="9"><input type="email" id="hujicc-sms-email" name="email"></form>';
  const [tz9, email] = [...document.querySelectorAll("input")];
  const stack = new DisposableStack();
  for (const input of [tz9!, email!])
    stack.use(vi.spyOn(input, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList));
  // Still loading: the person sends before the page's own load event.
  stack.use(vi.spyOn(document, "readyState", "get").mockReturnValue("loading"));
  stack.defer(() => {
    document.body.replaceChildren();
    happy.setURL(before);
  });
  using _page = stack;
  const captured: Array<{ step: string; page?: string }> = [];
  using _capture = {
    [Symbol.dispose]: installSignInCapture(
      () => true,
      (value) => captured.push(value),
    ),
  };
  tz9!.value = String(NodeCrypto.randomInt(100_000_000, 1_000_000_000));
  email!.value = `${NodeCrypto.randomBytes(6).toString("hex")}@mail.huji.ac.il`;
  const submit = new Event("submit", { bubbles: true, cancelable: true });
  Object.defineProperty(submit, "isTrusted", { value: true });
  tz9!.form!.dispatchEvent(submit);
  document.dispatchEvent(new Event("DOMContentLoaded"));
  const restored = new Event("pageshow") as PageTransitionEvent;
  Object.defineProperty(restored, "persisted", { value: true });
  window.dispatchEvent(restored);
  expect(captured.map(({ step }) => step)).toEqual(["huji-id", "huji-page", "huji-page"]);
  expect(captured[1]!.page).toBe(captured[0]!.page);
  expect(captured[2]).not.toHaveProperty("page");
  // Sending the same ID again at once, back on the restored page, is a new submission.
  tz9!.form!.dispatchEvent(submit);
  expect(captured.map(({ step }) => step)).toEqual([
    "huji-id",
    "huji-page",
    "huji-page",
    "huji-id",
  ]);
});

it("never reads HUJI's code step reached by Back, Forward or reload as an answer", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login");
  document.body.innerHTML =
    '<form id="hujicc-form-sms-verify" method="post"><input id="hujicc-sms-code" name="code"></form>';
  using _page = {
    [Symbol.dispose]: () => {
      document.body.replaceChildren();
      happy.setURL(before);
    },
  };
  const steps = (type: string) => {
    using _entry = vi
      .spyOn(performance, "getEntriesByType")
      .mockReturnValue([{ type } as unknown as PerformanceEntry]);
    const sent: Array<{ step: string }> = [];
    installSignInCapture(
      () => true,
      (value) => sent.push(value),
    )();
    return sent.map(({ step }) => step);
  };
  expect(steps("navigate")).toEqual(["huji-confirmed"]);
  expect(steps("back_forward")).toEqual(["huji-page"]);
  expect(steps("reload")).toEqual(["huji-page"]);
});

it("chooses HUJI's With OTP once for proven codes, fills its ID and code, and refreshes only its own", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x");
  document.body.innerHTML =
    '<a class="nav-link active" id="hujicc-sms-tab" href="#hujicc-sms" role="tab">With temporary code</a><a class="nav-link" id="hujicc-otp-tab" href="#hujicc-otp" role="tab">With OTP</a>' +
    '<form id="hujicc-form-sms-request" method="post"><input type="password" inputmode="numeric" id="hujicc-tz9" name="tz9" autocomplete="username" minlength="9" maxlength="9"><input type="email" id="hujicc-sms-email" name="email" autocomplete="email"><button type="submit">Send</button></form>' +
    '<form id="hujicc-form-otp" method="post" hidden><input type="password" inputmode="numeric" id="hujicc-otp-username" name="username" autocomplete="username" pattern="[0-9]{9}"><input type="password" inputmode="numeric" id="hujicc-otp-password" name="o_password" autocomplete="off" title="OTP code"><button type="submit">Enter</button></form>';
  const [tz9, email, otpId, otpCode] = [...document.querySelectorAll("input")];
  const [smsTab, otpTab] = [...document.querySelectorAll<HTMLElement>("a")];
  const stack = new DisposableStack();
  for (const element of [tz9!, email!, otpId!, otpCode!, smsTab!, otpTab!])
    stack.use(vi.spyOn(element, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList));
  stack.defer(() => {
    document.body.replaceChildren();
    happy.setURL(before);
  });
  using _page = stack;
  // HUJI's own script shows the tab clicked.
  const show = (codes: boolean) => {
    tz9!.form!.hidden = codes;
    otpId!.form!.hidden = !codes;
  };
  const chose = vi.fn(() => show(true));
  otpTab!.addEventListener("click", chose);
  smsTab!.addEventListener("click", () => show(false));
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      () => {},
    ),
  };
  const id = String(NodeCrypto.randomInt(100_000_000, 1_000_000_000));
  const address = `${NodeCrypto.randomBytes(6).toString("hex")}@mail.huji.ac.il`;
  // A PIN and code, then the next period's: synthetic digits, never the same.
  const code = String(NodeCrypto.randomInt(10_000_000, 50_000_000));
  const fresher = String(NodeCrypto.randomInt(50_000_000, 100_000_000));
  const options = { documentId: loginDocumentState()!.documentId, automatic: true };
  const sms = { ...options, hujiStep: "sms" as const };
  const otp = { ...options, hujiStep: "otp" as const };
  const values = { hujiId: id, hujiEmail: address, hujiCode: code };
  // The texted-code tab gives way to With OTP, filling nothing itself; its form reports next.
  expect(window.eval(loginFillScript(values, location.origin, sms))).toBe(false);
  expect(chose).toHaveBeenCalledOnce();
  expect([tz9!.value, email!.value]).toEqual(["", ""]);
  // The ID and the PIN-and-code go in; the email has no box there.
  expect(window.eval(loginFillScript(values, location.origin, otp))).toBe(true);
  expect([otpId!.value, otpCode!.value]).toEqual([id, code]);
  // A fresher code only over Scient's own earlier one, never over another or a changed ID.
  const refresh = (expected: string) =>
    window.eval(
      loginFillScript(
        { hujiId: id, hujiCode: fresher, hujiCodeExpected: expected },
        location.origin,
        otp,
      ),
    );
  expect(refresh("00000000")).toBe(false);
  expect(refresh(code)).toBe(true);
  expect(otpCode!.value).toBe(fresher);
  otpId!.value = "000000018";
  expect(refresh(fresher)).toBe(false);
  expect(otpCode!.value).toBe(fresher);
  // Back on the texted code, the person's choice stands: the ID and email, no second switch.
  smsTab!.click();
  expect(window.eval(loginFillScript(values, location.origin, sms))).toBe(true);
  expect(chose).toHaveBeenCalledOnce();
  expect([tz9!.value, email!.value]).toEqual([id, address]);
});

it("never switches HUJI back to With OTP once the page showed it and the person left it", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x");
  // HUJI remembered With OTP: the page opens on it.
  document.body.innerHTML =
    '<a class="nav-link" id="hujicc-sms-tab" href="#hujicc-sms" role="tab">With temporary code</a><a class="nav-link active" id="hujicc-otp-tab" href="#hujicc-otp" role="tab">With OTP</a>' +
    '<form id="hujicc-form-sms-request" method="post" hidden><input type="password" inputmode="numeric" id="hujicc-tz9" name="tz9" autocomplete="username" minlength="9" maxlength="9"><input type="email" id="hujicc-sms-email" name="email" autocomplete="email"><button type="submit">Send</button></form>' +
    '<form id="hujicc-form-otp" method="post"><input type="password" inputmode="numeric" id="hujicc-otp-username" name="username" autocomplete="username" pattern="[0-9]{9}"><input type="password" inputmode="numeric" id="hujicc-otp-password" name="o_password" autocomplete="off" title="OTP code"><button type="submit">Enter</button></form>';
  const [tz9, email, otpId, otpCode] = [...document.querySelectorAll("input")];
  const [smsTab, otpTab] = [...document.querySelectorAll<HTMLElement>("a")];
  const stack = new DisposableStack();
  for (const element of [tz9!, email!, otpId!, otpCode!, smsTab!, otpTab!])
    stack.use(vi.spyOn(element, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList));
  stack.defer(() => {
    document.body.replaceChildren();
    happy.setURL(before);
  });
  using _page = stack;
  const chose = vi.fn(() => {
    tz9!.form!.hidden = true;
    otpId!.form!.hidden = false;
  });
  otpTab!.addEventListener("click", chose);
  smsTab!.addEventListener("click", () => {
    tz9!.form!.hidden = false;
    otpId!.form!.hidden = true;
  });
  using _detection = {
    [Symbol.dispose]: installLoginFormDetection(
      () => true,
      () => {},
    ),
  };
  expect(window.eval(loginFormReportScript)?.hujiStep).toBe("otp");
  // The person picks the texted code: Scient fills the ID and email there, and stays.
  smsTab!.click();
  expect(window.eval(loginFormReportScript)?.hujiStep).toBe("sms");
  const id = String(NodeCrypto.randomInt(100_000_000, 1_000_000_000));
  const address = `${NodeCrypto.randomBytes(6).toString("hex")}@mail.huji.ac.il`;
  const code = String(NodeCrypto.randomInt(10_000_000, 100_000_000));
  const sms = {
    documentId: loginDocumentState()!.documentId,
    automatic: true,
    hujiStep: "sms" as const,
  };
  expect(
    window.eval(
      loginFillScript({ hujiId: id, hujiEmail: address, hujiCode: code }, location.origin, sms),
    ),
  ).toBe(true);
  expect(chose).not.toHaveBeenCalled();
  expect([tz9!.value, email!.value, otpId!.value, otpCode!.value]).toEqual([id, address, "", ""]);
});

it("fills and keeps HUJI's password tab, where a service shows one, as any site's", () => {
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x");
  using f = fixture(
    '<form method="post"><input type="text" id="hujicc-username" name="username" autocomplete="username"><input type="password" id="hujicc-password-input" name="password" autocomplete="current-password"><button type="submit">Enter</button></form>',
  );
  using _url = { [Symbol.dispose]: () => happy.setURL(before) };
  const page = collectLoginFields(f.inputs);
  expect([page.username, page.password, page.hujiStep]).toEqual([0, 1, undefined]);
  // An ID fill for a code tab the page has left meanwhile puts nothing in this form.
  const id = String(NodeCrypto.randomInt(100_000_000, 1_000_000_000));
  for (const hujiStep of ["sms", "otp"] as const)
    expect(window.eval(loginFillScript({ hujiId: id }, location.origin, { hujiStep }))).toBe(false);
  expect(window.eval(loginFillScript({ hujiId: id }, location.origin))).toBe(false);
  expect(f.inputs.map((input) => input.value)).toEqual(["", ""]);
  const values = { username: "ada@mail.huji.ac.il", password: NodeCrypto.randomUUID() };
  expect(window.eval(loginFillScript(values, location.origin))).toBe(true);
  expect(f.inputs.map((input) => input.value)).toEqual([values.username, values.password]);
});

it("offers an empty registration field while leaving email-first sign-in and occupied controls alone", () => {
  using f = fixture(
    '<form autocomplete="off"><input type="email" aria-label="Invoice email" required><button>Register</button></form>',
  );
  const box = f.inputs[0]!;
  const happy = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const before = location.href;
  happy.setURL("https://conference.example/register");
  using _url = { [Symbol.dispose]: () => happy.setURL(before) };
  box.style.cssText = "opacity:1;visibility:visible";
  using _rect = vi
    .spyOn(box, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(10, 20, 200, 38));
  const prior = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => box });
  try {
    expect(detailField(box)).toMatchObject({
      kind: "email",
      label: "Invoice email",
      required: true,
    });
    box.value = "kept";
    expect(detailField(box)).toBeUndefined();
    box.value = "";
    box.form!.querySelector("button")!.textContent = "Next";
    expect(detailField(box)).toBeUndefined();
    box.form!.querySelector("button")!.textContent = "Register";
    box.autocomplete = "username";
    expect(detailField(box)).toBeUndefined();
    box.autocomplete = "email";
    box.form!.insertAdjacentHTML("beforeend", '<input type="password">');
    expect(detailField(box)).toBeUndefined();
  } finally {
    if (prior) Object.defineProperty(document, "elementFromPoint", prior);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});
