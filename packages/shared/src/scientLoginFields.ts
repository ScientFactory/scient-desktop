// Runs inside web pages through `loginFieldsKitSource`: page globals and each other only.

/** What the detector reads from one input; the optional parts only add evidence. */
export interface LoginField {
  readonly type: string;
  readonly autocomplete: string;
  readonly usable: boolean;
  /** In a form that signs up or subscribes: never a saved username's box. */
  readonly joins?: boolean | undefined;
  /** Name, id, placeholder and accessible label, where a code field says what it is. */
  readonly label?: string | undefined;
  /** What a person reads for the box: placeholder, labels and title, without name or id. */
  readonly text?: string | undefined;
  /** Name, else id. */
  readonly name?: string | undefined;
  readonly inputMode?: string | undefined;
  readonly maxLength?: number | undefined;
  readonly minLength?: number | undefined;
  readonly pattern?: string | undefined;
}

/** What a username box accepts, from its own type and constraints. */
export interface LoginBox {
  readonly email: boolean;
  readonly minLength: number;
  readonly maxLength: number;
  readonly pattern: string;
}

export interface LoginFieldRules {
  /** Two password fields or a new-password one mean sign-up or change-password: no username or password. */
  readonly refuseNewPasswordPage?: boolean | undefined;
  /**
   * Leave HUJI's ID, its email and PIN-and-code boxes out entirely. Scient's own sign-in reads those
   * forms by their ids (`hujiDetectionScript`), and must never send a text by itself.
   */
  readonly skipHujiIdBoxes?: boolean | undefined;
}

/** The parts of page elements the detector reads, so it needs no DOM types. */
interface PageElement {
  getClientRects(): { readonly length: number };
}

interface PageInput extends PageElement {
  readonly type: string;
  readonly autocomplete: string;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly name: string;
  readonly id: string;
  readonly placeholder: string;
  readonly inputMode: string;
  readonly minLength: number;
  readonly maxLength: number;
  readonly pattern: string;
  readonly title: string;
  readonly labels: ArrayLike<PageElement & { readonly textContent: string | null }> | null;
  getAttribute(name: string): string | null;
  closest(selectors: string): unknown;
}

interface PageCheckbox extends PageInput {
  readonly checked: boolean;
}

interface PageButton extends PageElement {
  readonly type: string;
  readonly textContent: string | null;
  readonly value: string;
  getAttribute(name: string): string | null;
}

interface PageForm {
  getAttribute(name: string): string | null;
  querySelectorAll(selectors: string): ArrayLike<PageButton>;
}

function loginElementVisible(element: PageElement) {
  const style = (
    globalThis as unknown as {
      getComputedStyle(element: PageElement): {
        readonly visibility: string;
        readonly display: string;
      };
    }
  ).getComputedStyle(element);
  return (
    element.getClientRects().length > 0 && style.visibility !== "hidden" && style.display !== "none"
  );
}

/**
 * Indexes of the username, password and one-time-code fields, or -1. `other` is a second box for
 * who the user is, beside the username: an ID box beside an email box, or the reverse.
 */
export function detectLoginFields(fields: ReadonlyArray<LoginField>, rules: LoginFieldRules = {}) {
  const tokens = fields.map((field) => field.autocomplete.split(/\s+/));
  // A box labelled as a code takes only a one-time code. A masked one needs explicit one-time
  // evidence and no word of a password, since "Access code" can be a password too.
  const isCode = (field: LoginField, index: number) => {
    const marks = tokens[index] ?? [];
    if (marks.includes("one-time-code")) return true;
    if (marks.includes("current-password") || marks.includes("new-password")) return false;
    if (field.type === "email" || /^(user(name)?|login)$/i.test(field.name ?? "")) return false;
    const label = field.label ?? "";
    if (field.type !== "password")
      return /otp|mfa|2fa|two.?factor|verification|one.?time|temporary|sms|\bcode\b|קוד/i.test(
        label,
      );
    return (
      /otp|mfa|2fa|two.?factor|one.?time|(temporary|sms|verification).?code|קוד זמני/i.test(
        label,
      ) && !/password|passwort|kennwort|mot de passe|contraseña|סיסמ/i.test(field.text ?? "")
    );
  };
  const first = (...tests: ReadonlyArray<(field: LoginField, index: number) => boolean>) => {
    for (const test of tests) {
      const found = fields.findIndex((field, index) => field.usable && test(field, index));
      if (found !== -1) return found;
    }
    return -1;
  };
  const passwords = fields.flatMap((field, index) =>
    field.usable && field.type === "password" && !isCode(field, index) ? [index] : [],
  );
  const isNew = (index: number) => tokens[index]?.includes("new-password") === true;
  const refused =
    rules.refuseNewPasswordPage === true && (passwords.length > 1 || passwords.some(isNew));
  const password = refused ? -1 : (passwords.find((index) => !isNew(index)) ?? -1);
  const otp = first(
    (_field, index) => tokens[index]?.includes("one-time-code") === true,
    isCode,
    (field) =>
      field.type !== "password" &&
      field.inputMode === "numeric" &&
      (field.maxLength ?? -1) >= 4 &&
      (field.maxLength ?? -1) <= 8,
  );
  const textual = (field: LoginField, index: number) =>
    index !== otp && !field.joins && ["text", "email", "tel"].includes(field.type);
  const named = first(
    (field, index) =>
      textual(field, index) &&
      (field.type === "email" ||
        tokens[index]?.some((token) => token === "username" || token === "email") === true),
    (field, index) =>
      textual(field, index) && /^(user(name)?|email|login)$/i.test(field.name ?? ""),
  );
  let fallback = -1;
  for (let index = 0; index < password; index++) {
    const field = fields[index];
    if (
      field?.usable &&
      !field.joins &&
      index !== otp &&
      (field.type === "text" || field.type === "tel")
    )
      fallback = index;
  }
  const username = refused ? -1 : named === -1 ? fallback : named;
  const isEmail = (field: LoginField | undefined, index: number) =>
    field?.type === "email" ||
    tokens[index]?.includes("email") === true ||
    /^e-?mail$/i.test(field?.name ?? "");
  const emailUsername = isEmail(fields[username], username);
  // A second box must say it identifies the person, or be shaped like an ID; never a name or phone.
  const identifies = (field: LoginField, index: number) => {
    const label = field.label ?? "";
    if (tokens[index]?.includes("username") || /user|login|(^|[^a-z\d])id($|[^a-z\d])/i.test(label))
      return true;
    const shaped =
      Boolean(field.pattern) ||
      ((field.minLength ?? -1) > 0 && field.minLength === field.maxLength);
    return shaped && field.type !== "tel" && !/name|phone|mobile|address|zip|postal/i.test(label);
  };
  // An ID box comes before the email box; either comes before the password.
  const other =
    username === -1
      ? -1
      : first(
          (field, index) =>
            index !== username &&
            textual(field, index) &&
            isEmail(field, index) !== emailUsername &&
            identifies(field, index) &&
            (!emailUsername || index < username) &&
            (password === -1 || index < password),
        );
  return { username, password, otp, other };
}

/**
 * A box's own type and constraints, as `loginValueFits` reads them. A plain text box the page
 * labels as an email box only, as a university's email tab does, is one too.
 */
function loginBox(input: {
  readonly type: string;
  readonly autocomplete: string;
  readonly name: string;
  readonly minLength: number;
  readonly maxLength: number;
  readonly pattern: string;
  readonly placeholder?: string;
  readonly labels?: ArrayLike<{ readonly textContent: string | null }> | null;
  readonly getAttribute?: (name: string) => string | null;
}): LoginBox {
  const label = [
    input.placeholder,
    input.getAttribute?.("aria-label"),
    ...Array.from(input.labels ?? [], (item) => item.textContent),
  ].join(" ");
  return {
    email:
      input.type === "email" ||
      input.autocomplete.toLowerCase().split(/\s+/).includes("email") ||
      /^e-?mail$/i.test(input.name) ||
      (/e-?mail|דוא["״]?ל|דואר אלקטרוני/i.test(label) &&
        !/user|login|(^|[^a-z])id([^a-z]|$)|name|phone|משתמש|זהות|ת\.?ז|טלפון/i.test(label)),
    minLength: input.minLength,
    maxLength: input.maxLength,
    pattern: input.pattern,
  };
}

/**
 * Whether a saved username fits a box, within its limits: never a non-email in an email box.
 * `exact` also keeps an email out of a box that isn't for one, for choosing the best box first.
 */
export function loginValueFits(box: LoginBox, value: string, exact = false) {
  const email = /^[^\s@]+@[^\s@]+$/.test(value);
  if (box.email ? !email : exact && email) return false;
  if (box.maxLength > 0 && value.length > box.maxLength) return false;
  if (box.minLength > 0 && value.length < box.minLength) return false;
  if (!box.pattern) return true;
  try {
    return new RegExp(`^(?:${box.pattern})$`, "v").test(value);
  } catch {
    return true;
  }
}

function saysSignUp(said: string) {
  return /sign[\s_-]*up|regist(er|ration)(?![a-z])|subscri(be|ption)(?![a-z])|newsletter|create[\s_-]*((an?|your|my|new|free)[\s_-]*)*account/i.test(
    said,
  );
}

function saysSignIn(said: string) {
  return /sign[\s_-]*in|log[\s_-]*in/i.test(said);
}

/**
 * What an address is for, without its host: "login.example.com/signup" signs up. The last part
 * that says what for decides, as in "/sessions/signup" and "/login-or-register/identifier".
 */
function addressPurpose(address: string) {
  return (
    address
      .replace(/^([a-z][a-z0-9+.-]*:)?\/\/[^/?#]*/i, "")
      .split(/[?#]/)[0]!
      .split("/")
      .findLast((part) => saysSignUp(part) || saysSignIn(part) || /session/i.test(part)) ?? ""
  );
}

/**
 * Whether a form with a password box may be signing up: one of its buttons, its name, its address
 * or its page says so. `buttons` are those the form owns, in page order, wherever they stand; one
 * that says neither is what its own address says.
 */
function formMaySignUp(form: PageForm, buttons: ReadonlyArray<PageButton>, pagePath: string) {
  const action = form.getAttribute("action") ?? "";
  const submits = (button: PageButton) => ["submit", "image"].includes(button.type);
  const says = (button: PageButton) => {
    const words = [
      button.textContent,
      button.value,
      button.getAttribute("aria-label"),
      button.getAttribute("alt"),
    ].join(" ");
    if (saysSignIn(words) || saysSignUp(words)) return words;
    return submits(button) ? addressPurpose(button.getAttribute("formaction") ?? action) : "";
  };
  // Enter presses the first submit button, so only that one can say the password signs in.
  // "Sign in with Google" is a way in without it.
  const first = buttons.find(submits);
  const main = first ? says(first) : "";
  const elsewhere = /\b(with|using|via)\b(?![\s\S]*(password|e-?mail|username))/i;
  if (saysSignIn(main) && !elsewhere.test(main)) return false;
  return [
    ...buttons.map(says),
    form.getAttribute("aria-label") ?? "",
    addressPurpose(action),
    addressPurpose(pagePath),
  ].some((said) => saysSignUp(said) && !saysSignIn(said));
}

/** The login fields among a page's or a form's inputs, as indexes into `inputs`. */
export function collectLoginFields<Input extends PageInput>(
  inputs: ReadonlyArray<Input>,
  rules: LoginFieldRules = {},
) {
  // HUJI masks the national ID like a password on its "With temporary code" and "With OTP" tabs.
  // It is never a password: it says who the person is, beside the email on the first tab and before
  // the PIN-and-code box on the other, which only Scient's own HUJI sign-in fills. The password tab,
  // where a service offers one, and every later step are read as any site's.
  const here = (globalThis as { location?: { origin: string; pathname: string } }).location;
  const huji =
    here?.origin === "https://idp.cc.huji.ac.il" &&
    here.pathname.startsWith("/simplesaml/module.php/hujicc/");
  const hujiId = (input: Input) =>
    huji && (input.id === "hujicc-tz9" || input.id === "hujicc-otp-username");
  const hujiOwn = (input: Input) =>
    huji &&
    (hujiId(input) ||
      input.id === "hujicc-otp-password" ||
      (rules.skipHujiIdBoxes === true && input.id === "hujicc-sms-email"));
  // A home page's "Enter your email" to sign up or subscribe asks for no saved login. A box marked
  // as a username does, and with a password box on show the form is read as before: some sites sign
  // in and up through one form.
  const joins = (input: Input) => {
    const form = input.closest("form") as PageForm | null;
    if (!form || input.autocomplete.toLowerCase().split(/\s+/).includes("username")) return false;
    const shown = (selectors: string) =>
      Array.from(form.querySelectorAll(selectors)).filter(loginElementVisible);
    if (shown('input[type="password"]').length > 0) return false;
    const step = addressPurpose(form.getAttribute("action") ?? "");
    const name = form.getAttribute("aria-label") ?? "";
    const submits = shown('button:not([type]), button[type="submit"], input[type="submit"]').map(
      (button) => [button.textContent, button.value, button.getAttribute("aria-label")].join(" "),
    );
    if ([step, name, ...submits].some(saysSignIn)) return false;
    // "Session" alone is a weak word: what the form calls itself comes first.
    return (
      saysSignUp(name) ||
      (submits.length > 0 && submits.every(saysSignUp)) ||
      (saysSignUp(step) && !/session/i.test(step))
    );
  };
  const open = (input: Input) =>
    !input.disabled &&
    !input.readOnly &&
    input.type !== "hidden" &&
    !input.closest("[hidden], [inert]") &&
    loginElementVisible(input);
  const fields = inputs.map((input) => {
    // What a person reads beside the box: placeholder, aria label, title, labels, labelledby.
    const text = [
      input.placeholder,
      input.getAttribute("aria-label"),
      input.title,
      ...Array.from(input.labels ?? [], (label) => label.textContent),
      ...(input.getAttribute("aria-labelledby") ?? "").split(/\s+/).map(
        (id) =>
          id &&
          (
            globalThis as unknown as {
              document: { getElementById(id: string): { textContent: string | null } | null };
            }
          ).document.getElementById(id)?.textContent,
      ),
    ].join(" ");
    return {
      type: input.type,
      autocomplete: input.autocomplete.toLowerCase(),
      usable: !hujiOwn(input) && open(input),
      joins: joins(input),
      label: [input.name, input.id, text].join(" "),
      text,
      name: input.name || input.id,
      inputMode: input.inputMode,
      maxLength: input.maxLength,
      minLength: input.minLength,
      pattern: input.pattern,
    };
  });
  const detected = detectLoginFields(fields, rules);
  const id = rules.skipHujiIdBoxes ? -1 : inputs.findIndex((input) => hujiId(input) && open(input));
  const idBox = inputs[id];
  if (!idBox) return { inputs, ...detected, hujiStep: undefined };
  // The ID goes first; on the texted-code tab, the email of the same form beside it.
  const email = inputs.findIndex(
    (input) =>
      input.id === "hujicc-sms-email" &&
      input.closest("form") === idBox.closest("form") &&
      open(input),
  );
  return {
    inputs,
    username: id,
    other: email,
    password: -1,
    otp: -1,
    hujiStep: idBox.id === "hujicc-tz9" ? ("sms" as const) : ("otp" as const),
  };
}

/**
 * An unticked "remember me" or "trust this device" box, never a shared-computer one. With
 * `visibleOnly`, a hidden box still counts when its label shows, as styled checkboxes do.
 */
function findRememberBox<Box extends PageCheckbox>(
  boxes: ReadonlyArray<Box>,
  remember: RegExp,
  forget: RegExp,
  visibleOnly: boolean,
) {
  return boxes.find((box) => {
    const labels = Array.from(box.labels ?? []);
    const label = [
      box.name,
      box.id,
      box.placeholder,
      box.getAttribute("aria-label"),
      ...labels.map((item) => item.textContent),
    ].join(" ");
    return (
      !box.checked &&
      !box.disabled &&
      (!visibleOnly ||
        loginElementVisible(box) ||
        labels.some((item) => loginElementVisible(item))) &&
      remember.test(label) &&
      !forget.test(label)
    );
  });
}

/**
 * The boxes of a sign-up or change-password form that take the new password, confirmation
 * included: those marked `new-password`, else every visible password box but a current one when
 * there are two or more. A single unmarked password box is a sign-in, so none.
 */
function findNewPasswordBoxes<Input extends PageInput>(inputs: ReadonlyArray<Input>) {
  const passwords = inputs.filter(
    (input) =>
      input.type === "password" && !input.disabled && !input.readOnly && loginElementVisible(input),
  );
  const tokens = (input: Input) => input.autocomplete.toLowerCase().split(/\s+/);
  const marked = passwords.filter((input) => tokens(input).includes("new-password"));
  if (marked.length > 0) return marked;
  if (passwords.length < 2) return [];
  return passwords.filter(
    (input) =>
      !tokens(input).includes("current-password") &&
      !/current|old|existing/i.test(
        [input.name, input.id, input.placeholder, input.getAttribute("aria-label")].join(" "),
      ),
  );
}

/**
 * What a new-password form's own words say, read in the page so its text never leaves it: the
 * lengths it states (-1 for none), the kinds of character it requires, whether it refuses
 * symbols, and whether it says a password was refused (wrong, too weak, already used).
 */
function readNewPasswordWords(text: string) {
  let minLength = -1;
  let maxLength = -1;
  const number = (pattern: RegExp) => {
    const found = pattern.exec(text);
    return found ? Number(found[found.length - 1]) : undefined;
  };
  const between = /(?:between|from)\s+(\d{1,3})\s+(?:and|to|-)\s+(\d{1,3})\s+char/i.exec(text);
  if (between) {
    minLength = Number(between[1]);
    maxLength = Number(between[2]);
  }
  for (const least of [
    number(/(?:at least|minimum(?: of)?|min\.?)\s+(\d{1,3})\s+char/i),
    number(/(\d{1,3})\s*(?:\+|or more)\s+char/i),
  ])
    if (least !== undefined) minLength = Math.max(minLength, least);
  const most = number(/(?:at most|maximum(?: of)?|max\.?|no more than|up to)\s+(\d{1,3})\s+char/i);
  if (most !== undefined) maxLength = maxLength === -1 ? most : Math.min(maxLength, most);
  const noSymbols =
    /(?:no|not|without|can(?:no|')t contain|must not contain)\s+(?:any\s+)?(?:special characters|symbols)|(?:letters and (?:numbers|digits) only|only letters and (?:numbers|digits))|alphanumeric/i.test(
      text,
    );
  const required = (
    [
      ["upper", /upper\s?case|capital/i],
      ["lower", /lower\s?case/i],
      ["digit", /\b(?:number|digit|numeral)s?\b/i],
      ["symbol", /symbol|special char|punctuation/i],
    ] as const
  ).flatMap(([kind, pattern]) =>
    pattern.test(text) && !(kind === "symbol" && noSymbols) ? [kind] : [],
  );
  const refusal =
    /incorrect|invalid|wrong|too (?:short|weak|common|simple)|(?:do|does)(?:n't| not) match|already (?:been )?used|not strong enough|error/i.test(
      text,
    );
  return { minLength, maxLength, required, noSymbols, refusal };
}

/** A text on the page: an element, or a text box whose value the page wrote codes into. */
interface PageText extends PageElement {
  readonly tagName: string;
  readonly textContent: string | null;
  readonly children: { readonly length: number };
  readonly value?: string;
}

/**
 * The backup codes a page lists, on a page that names them: 4 to 20 visible code-shaped texts
 * (letters and digits with at least one digit, maybe one dash or space), all of one length.
 * Anything else is not a list of codes, so none.
 */
function findRecoveryCodes() {
  const page = (
    globalThis as unknown as {
      document: {
        body: { readonly innerText: string } | null;
        querySelectorAll(selectors: string): ArrayLike<PageText>;
      };
    }
  ).document;
  if (!/(?:recovery|backup|emergency|one-time)\s+codes?/i.test(page.body?.innerText ?? ""))
    return [];
  const shape = /^(?=[A-Za-z0-9 -]*\d)[A-Za-z0-9]{3,8}(?:[- ][A-Za-z0-9]{3,8})?$/;
  const codes = new Set<string>();
  for (const element of Array.from(
    page.querySelectorAll("li, code, kbd, samp, td, span, div, p, pre, textarea"),
  )) {
    const text =
      element.tagName === "TEXTAREA"
        ? element.value
        : element.tagName === "PRE" || element.children.length === 0
          ? element.textContent
          : null;
    if (!text || !loginElementVisible(element)) continue;
    for (const line of text.split(/\n/)) if (shape.test(line.trim())) codes.add(line.trim());
  }
  const list = [...codes];
  const length = (code: string) => code.replace(/[- ]/g, "").length;
  return list.length >= 4 &&
    list.length <= 20 &&
    list.every((code) => length(code) === length(list[0]!))
    ? list
    : [];
}

export const loginFieldsKit = {
  visible: loginElementVisible,
  collect: collectLoginFields,
  maySignUp: formMaySignUp,
  rememberBox: findRememberBox,
  box: loginBox,
  fits: loginValueFits,
  newPasswordBoxes: findNewPasswordBoxes,
  newPasswordWords: readNewPasswordWords,
  recoveryCodes: findRecoveryCodes,
};
export type LoginFieldsKit = typeof loginFieldsKit;

/** `loginFieldsKit` as a page-script expression; `.name` keeps any bundler rename. */
export const loginFieldsKitSource = `(() => { ${loginElementVisible.toString()} ${detectLoginFields.toString()} ${saysSignUp.toString()} ${saysSignIn.toString()} ${addressPurpose.toString()} ${formMaySignUp.toString()} ${collectLoginFields.toString()} ${findRememberBox.toString()} ${loginBox.toString()} ${loginValueFits.toString()} ${findNewPasswordBoxes.toString()} ${readNewPasswordWords.toString()} ${findRecoveryCodes.toString()} return { visible: ${loginElementVisible.name}, collect: ${collectLoginFields.name}, maySignUp: ${formMaySignUp.name}, rememberBox: ${findRememberBox.name}, box: ${loginBox.name}, fits: ${loginValueFits.name}, newPasswordBoxes: ${findNewPasswordBoxes.name}, newPasswordWords: ${readNewPasswordWords.name}, recoveryCodes: ${findRecoveryCodes.name} }; })()`;
