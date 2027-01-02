// oxlint-disable effecttsgo/global-timers -- This CDP boundary owns and clears its evaluation deadline.
import { SessionCookie } from "@t3tools/contracts/scient/accounts";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import * as Schema from "effect/Schema";
import { inSignOutTarget } from "@t3tools/shared/scientSiteMatch";
import { cookieValueDigest } from "@t3tools/shared/scientCookieWriteBack";
import {
  deleteCookies,
  sessionCookieFromCdp,
  setCookies,
  type CdpCookie,
  type CdpSend,
} from "@t3tools/shared/scientSessionCookies";
import type { CDPSession, Page, Request } from "playwright-core";
import {
  DELIVERY_CHANNELS,
  VERIFY_NAME,
  signInDetectionScript,
  hujiDetectionScript,
  selectHujiOtpScript,
} from "../signIn/detection.ts";

const TypeInput = Schema.Struct({
  origin: Schema.String,
  selector: Schema.String,
  text: Schema.String,
  clear: Schema.Literal(true),
  /** Clearing only: leave the field alone unless it still holds what was typed. */
  expected: Schema.optional(Schema.String),
  /** A password or code: kept out of the tab's recorded traffic, and never typed while debugging. */
  secret: Schema.optional(Schema.Literal(true)),
  /** The field as inspected (`otpField`) in this page load (`document`): found by it, not the selector. */
  instance: Schema.optional(Schema.String),
  document: Schema.optional(Schema.Number),
  /** Its container as inspected (`otpContainer`): the field must still be in it when the code goes in. */
  container: Schema.optional(Schema.String),
  /**
   * The saved key's code by itself (`automatic`: on an authenticator's instructions; `generic`: the
   * page's one plain box, with no cue of a delivered code) or by the person's Use saved
   * (`explicit`: never past the veto), checked again after focus.
   */
  mode: Schema.optional(Schema.Literals(["automatic", "generic", "explicit"])),
  /** The run sent the password: a plain box after it is a code challenge without code words. */
  passwordSent: Schema.optional(Schema.Literal(true)),
  /** Focus and check only, nothing typed: the server reads the page again before the value goes in. */
  focusOnly: Schema.optional(Schema.Literal(true)),
  /**
   * Clearing past the code step: a field gone from the document counts as cleared, unless the
   * tab still shows the digits (`absent`, implied).
   */
  gone: Schema.optional(Schema.Literal(true)),
  /**
   * Clearing a code in the person's tab: cleared only once nothing in the tab shows its digits,
   * whatever happened to the field.
   */
  absent: Schema.optional(Schema.Literal(true)),
});
const WaitInput = Schema.Struct({
  settleMs: Schema.optional(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 5000 }))),
  /** At most this long for the load; then it goes on, loaded or not. */
  loadMs: Schema.optional(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 5000 }))),
});
const CookiesInput = Schema.Struct({
  urls: Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
});

const decodeType = Schema.decodeUnknownSync(TypeInput);
const encodeType = Schema.encodeSync(Schema.fromJsonString(TypeInput));
const WriteInput = Schema.Struct({
  url: Schema.String,
  name: Schema.String,
  path: Schema.String,
  /** The value's digest when Scient read it; the slot is written only while it still holds it. */
  expected: Schema.String,
  /** The slot's SameSite when Scient read it: tightened since, it is another cookie now. */
  sameSite: SessionCookie.fields.sameSite,
  /** The cookie to write in its place; absent deletes the slot. */
  cookie: Schema.optional(SessionCookie),
});
const decodeCookies = Schema.decodeUnknownSync(CookiesInput);
const decodeClear = Schema.decodeUnknownSync(
  Schema.Struct({ sites: Schema.optional(Schema.Array(Schema.String)) }),
);
const decodeWrite = Schema.decodeUnknownSync(WriteInput);
const decodeWait = Schema.decodeUnknownSync(WaitInput);

/** The secrets Scient typed into each page, so its recorded traffic never shows them. */
const typed = new WeakMap<Page, Set<string>>();
export const typedSecrets = (page: Page): ReadonlyArray<string> => [...(typed.get(page) ?? [])];

/** Playwright's log categories (`pw:` + one): its protocol, API and channel logs print scripts. */
const PLAYWRIGHT_LOGS = [
  "api",
  "protocol",
  "channel",
  "server",
  "server:channel",
  "server:metadata",
  "browser",
  "error",
  "recorder",
  "socks",
  "install",
  "download",
];

/**
 * Whether a `DEBUG` setting, read as the `debug` package reads it (names split at commas or
 * spaces, `*` any run of characters, a leading `-` excluding), turns on any Playwright log.
 */
function playwrightLogsOn(setting: string) {
  const patterns = setting.split(/[\s,]+/).filter(Boolean);
  const covers = (pattern: string, name: string) =>
    new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*?")}$`).test(
      name,
    );
  return PLAYWRIGHT_LOGS.some((category) => {
    const name = `pw:${category}`;
    return (
      patterns.some((pattern) => !pattern.startsWith("-") && covers(pattern, name)) &&
      !patterns.some((pattern) => pattern.startsWith("-") && covers(pattern.slice(1), name))
    );
  });
}

/** Playwright's logs carry every evaluated script, typed values included. */
const browserDebugging = () => playwrightLogsOn(globalThis.process?.env.DEBUG ?? "");

/**
 * One named isolated world per document, where Scient's element instances live: the page can't see
 * or reset them. Recreated when the frame loads another document.
 */
const ACCOUNTS_WORLD = "scient-accounts";
const worlds = new WeakMap<CDPSession, { frameId: string; loaderId: string; contextId: number }>();
const WORLD_SETUP = `globalThis.__scientInstances ??= { prefix: crypto.randomUUID().slice(0, 8), next: 1, ids: new WeakMap(), elements: new Map() }; true`;

const accountsWorld = async (cdp: CDPSession, fresh: boolean) => {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { id: frameId, loaderId } = frameTree.frame;
  const known = worlds.get(cdp);
  if (!fresh && known?.frameId === frameId && known.loaderId === loaderId) return known.contextId;
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId,
    worldName: ACCOUNTS_WORLD,
  });
  await cdp.send("Runtime.evaluate", { expression: WORLD_SETUP, contextId: executionContextId });
  worlds.set(cdp, { frameId, loaderId, contextId: executionContextId });
  return executionContextId;
};

/** Runs Scient's own script in the accounts world of the tab's current document. */
export async function evaluateInAccountsWorld(
  cdp: CDPSession,
  expression: string,
  timeoutMs: number,
  assertCurrent?: () => void,
) {
  /** The first try's failure once its script was sent: it may have run before its page went. */
  let ran: unknown;
  for (let attempt = 0; ; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sent = false;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void cdp.send("Runtime.terminateExecution").catch(() => undefined);
        reject(new Error("The page could not be read in time."));
      }, timeoutMs);
    });
    try {
      // A script dialog stalls the frame tree as well, so the deadline covers finding the world.
      const contextId = await Promise.race([accountsWorld(cdp, attempt > 0), expired]);
      // Focus and browser ownership can change while looking up the isolated world.
      try {
        assertCurrent?.();
      } catch (interrupted) {
        throw ran ?? interrupted;
      }
      sent = true;
      const result = await Promise.race([
        cdp.send("Runtime.evaluate", {
          expression,
          contextId,
          returnByValue: true,
          awaitPromise: true,
        }),
        expired,
      ]);
      if (result.exceptionDetails)
        throw new Error(
          result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
        );
      return "value" in result.result ? result.result.value : null;
    } catch (error) {
      // The document went between finding its world and running in it: once more, in the new one.
      if (attempt === 0 && /context/i.test(String(error))) {
        if (sent) ran = error;
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Only these exact, read-only sign-in inspections can settle a private handoff. */
export const isAccountsDetection = (input: unknown) => {
  const { expression, world } = (input ?? {}) as { expression?: unknown; world?: unknown };
  return (
    world === "accounts" &&
    (expression === signInDetectionScript || expression === hujiDetectionScript)
  );
};

/** Every script Accounts itself runs in its own world. */
const accountsRead = (input: unknown) => {
  const { expression, world } = (input ?? {}) as { expression?: unknown; world?: unknown };
  return isAccountsDetection(input) || (world === "accounts" && expression === selectHujiOtpScript);
};

/** The sign-in detection in the accounts world, asked for with `world: "accounts"`; else undefined. */
export const accountsWorldEvaluation = (cdp: CDPSession, input: unknown, timeoutMs: number) => {
  const { expression } = (input ?? {}) as { expression?: typeof signInDetectionScript };
  if (accountsRead(input) && expression === selectHujiOtpScript)
    return evaluateInAccountsWorld(cdp, expression, timeoutMs);
  return isAccountsDetection(input)
    ? evaluateInAccountsWorld(cdp, expression!, timeoutMs).then(async (read) => {
        if (typeof read !== "object" || read === null) return read;
        let seen: Record<string, unknown> = { ...read };
        if (!("codeCue" in seen) && (await namedCue(cdp))) seen = { ...seen, codeCue: true };
        // The one submitter Chromium names for delivery or a new code is none to press.
        if (typeof seen.otpField === "string" && seen.submitInstance !== undefined)
          if (await submitsForDelivery(cdp, seen.otpField)) {
            const { submitInstance: _gone, ...rest } = seen;
            seen = { ...rest, submit: null, otpNoSubmit: true };
          }
        return seen;
      })
    : undefined;
};

const CONTROL_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
]);
const CODE_WORD = /\b(code|codes|otp|pin|passcode|verification|2fa)\b/i;
const DELIVERY_WORD = new RegExp(
  `\\b(${DELIVERY_CHANNELS.join("|")}|e-?mail|resend|re-send)\\b`,
  "i",
);
const ASKS = /\b(send|resend|request|get|new|another|again)\b/i;
const asMatched = (value: unknown) =>
  String(value ?? "")
    .normalize("NFKC")
    .replace(/[\s\u200b]+/g, " ")
    .trim();

/**
 * Whether the code field's one sendable submitter is refused by Chromium's own name for it: one
 * that isn't a verify word (Verify, Continue…), or one for delivery or a new code. An ignored
 * node, an empty name, or one that can't be read, is refused too.
 */
async function submitsForDelivery(cdp: CDPSession, field: string) {
  try {
    const contextId = await accountsWorld(cdp, false);
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: `(() => { const table = globalThis.__scientInstances; const field = table?.elements.get(${JSON.stringify(field)})?.deref(); return (field && table.check?.(field)?.sendable) ?? null; })()`,
      contextId,
    });
    if (result.objectId === undefined) return false;
    const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
    void cdp.send("Runtime.releaseObject", { objectId: result.objectId }).catch(() => undefined);
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", {
      backendNodeId: node.backendNodeId,
      fetchRelatives: false,
    });
    const [own] = nodes;
    if (own === undefined || own.ignored) return true;
    const name = asMatched(own.name?.value);
    const said = `${name} ${asMatched(own.value?.value)}`;
    return (
      !VERIFY_NAME.test(name.toLowerCase()) ||
      DELIVERY_WORD.test(said) ||
      (CODE_WORD.test(said) && ASKS.test(said))
    );
  } catch {
    return true;
  }
}

/**
 * Whether a control Chromium itself names with a code (its computed name or value: ARIA, an image's
 * alt, a title, whatever it uses) is a cue on this page, as the detection's page-side test says.
 * A tree that can't be read counts as one.
 */
async function namedCue(cdp: CDPSession) {
  try {
    const contextId = await accountsWorld(cdp, false);
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    for (const node of nodes) {
      if (node.ignored || node.backendDOMNodeId === undefined) continue;
      if (!CONTROL_ROLES.has(String(node.role?.value))) continue;
      const name = `${asMatched(node.name?.value)} ${asMatched(node.value?.value)}`;
      if (!CODE_WORD.test(name)) continue;
      const { object } = await cdp.send("DOM.resolveNode", {
        backendNodeId: node.backendDOMNodeId,
        executionContextId: contextId,
      });
      if (object.objectId === undefined) continue;
      const { result } = await cdp.send("Runtime.callFunctionOn", {
        objectId: object.objectId,
        functionDeclaration:
          "function (asks) { return globalThis.__scientInstances?.counts?.(this, asks) === true; }",
        // Whether the name asks for one, which even the code's own submit may not.
        arguments: [{ value: ASKS.test(name) }],
        returnByValue: true,
      });
      void cdp.send("Runtime.releaseObject", { objectId: object.objectId }).catch(() => undefined);
      if (result.value === true) return true;
    }
    return false;
  } catch {
    return true;
  }
}

const DispatchInput = Schema.Struct({
  world: Schema.Literal("accounts"),
  origin: Schema.String,
  /** The code field, its container and the submit button as inspected, in this page load. */
  instance: Schema.String,
  document: Schema.Number,
  container: Schema.optional(Schema.String),
  submitInstance: Schema.optional(Schema.String),
  mode: Schema.Literals(["automatic", "generic", "explicit"]),
  passwordSent: Schema.optional(Schema.Literal(true)),
  /** How long the page has to send or show anything before it is taken as silent. */
  answerMs: Schema.optional(
    Schema.Number.check(Schema.isBetween({ minimum: 100, maximum: 10_000 })),
  ),
  /** How long a request the submission sent may take to be answered. */
  responseMs: Schema.optional(
    Schema.Number.check(Schema.isBetween({ minimum: 100, maximum: 30_000 })),
  ),
});
const decodeDispatch = Schema.decodeUnknownSync(DispatchInput);
const DISPATCH_ANSWER_MS = 3_000;
const DISPATCH_RESPONSE_MS = 30_000;
const ANSWER_LOOK_MS = 250;
const STATIC_REQUESTS = new Set([
  "image",
  "media",
  "font",
  "script",
  "stylesheet",
  "texttrack",
  "manifest",
  "prefetch",
]);
/**
 * What a key's send came to, when the site may still have it: a request it hadn't answered
 * (`in flight`), or nothing seen at all (`silent`), which a request no listener sees looks like.
 */
export interface KeyDispatch {
  readonly unanswered?: "in flight" | "silent";
  /** HUJI stopped before the click because the inspected form was no longer available. */
  readonly hujiStop?:
    | "document"
    | "button"
    | "form"
    | "challenge"
    | "empty"
    | "covered"
    | "moving"
    | "deadline";
}

/**
 * HUJI uses the inspected button below. Other keys are sent in the accounts world,
 * re-checked in the same task: only the very field,
 * container and button inspected, unfocused. A request it sent is waited for; a page that sends
 * and shows nothing may still have the code, so it is left as it is.
 */
export const accountsWorldDispatch = (
  page: Page,
  cdp: CDPSession,
  input: unknown,
  deadlineMs = performance.now() + 15_000,
  assertCurrent?: () => void,
) => {
  const { world, instance, mode } = (input ?? {}) as {
    world?: unknown;
    instance?: unknown;
    mode?: unknown;
  };
  if (world !== "accounts") return undefined;
  if (mode === "huji") return dispatchHuji(page, cdp, input, deadlineMs, assertCurrent);
  if (instance === undefined) return undefined;
  return dispatchKey(page, cdp, decodeDispatch(input), assertCurrent);
};

const decodeHujiSubmit = Schema.decodeUnknownSync(
  Schema.Struct({
    document: Schema.Number,
    instance: Schema.String,
    selector: Schema.String,
  }),
);

// Keep the site's normal mouse and submit handlers. A background tab can stall on
// locator.click's animation or navigation wait. Inspect the hit target again after
// hover, click once, then let the sign-in engine check the site's answer.
async function dispatchHuji(
  page: Page,
  cdp: CDPSession,
  input: unknown,
  deadlineMs: number,
  assertCurrent?: () => void,
): Promise<KeyDispatch> {
  const expected = decodeHujiSubmit(input);
  type Target = { x: number; y: number } | NonNullable<KeyDispatch["hujiStop"]>;
  const locate = async (scroll: boolean): Promise<Target> => {
    const remaining = deadlineMs - performance.now();
    if (remaining <= 0) return "deadline";
    return evaluateInAccountsWorld(
      cdp,
      `((input) => {
        if (performance.timeOrigin !== input.document) return "document";
        const button = globalThis.__scientInstances?.elements.get(input.instance)?.deref();
        if (!button?.isConnected) return "button";
        if (input.scroll) button.scrollIntoView({ block: "center", behavior: "instant" });
        const seen = ${hujiDetectionScript};
        if (seen.challenge || seen.limited) return "challenge";
        if (!seen.hujiForm || seen.submitInstance !== input.instance || seen.submit !== input.selector ||
            button.matches(":disabled") || button.closest('[inert],[aria-disabled="true"]')) return "form";
        if (!document.getElementById("hujicc-otp-username").value || !document.getElementById("hujicc-otp-password").value) return "empty";
        const rect = button.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return button.contains(document.elementFromPoint(x, y)) ? { x, y } : "covered";
      })(${JSON.stringify({ ...expected, scroll })})`,
      Math.min(remaining, 5_000),
    );
  };
  // The remembered tab can still be moving. Only retry positioning, never the click.
  // Every read must still find the original document, form and enabled button.
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt) await page.waitForTimeout(100);
    const point = await locate(true);
    if (point === "covered" && attempt < 5) continue;
    if (typeof point === "string") return { hujiStop: point };
    if (performance.now() >= deadlineMs) return { hujiStop: "deadline" };
    assertCurrent?.();
    await page.mouse.move(point.x, point.y);
    const current = await locate(false);
    if (typeof current === "string") return { hujiStop: current };
    if (current.x !== point.x || current.y !== point.y) continue;
    if (performance.now() >= deadlineMs) return { hujiStop: "deadline" };
    assertCurrent?.();
    await page.mouse.click(current.x, current.y);
    return {};
  }
  return { hujiStop: "moving" };
}

async function dispatchKey(
  page: Page,
  cdp: CDPSession,
  input: typeof DispatchInput.Type,
  assertCurrent?: () => void,
): Promise<KeyDispatch> {
  // Every request the page starts from just before the send, from any origin, its workers and
  // frames in other processes included, but the static files a page loads anyway: a stray one
  // only lengthens the bounded wait.
  const open = new Map<Request, boolean>();
  const sent = (request: Request) => {
    if (!STATIC_REQUESTS.has(request.resourceType())) open.set(request, true);
  };
  const ended = (request: Request) => {
    if (open.has(request)) open.set(request, false);
  };
  page.on("request", sent);
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  try {
    // A control named with a code since the last read, as Chromium names it, stops a plain box's send.
    if (input.mode === "generic" && (await namedCue(cdp)))
      throw new Error("The sign-in page changed before the code was sent, so Scient sent nothing.");
    // The button to press, as Chromium names it, still isn't one for delivery or a new code.
    if (await submitsForDelivery(cdp, input.instance))
      throw new Error("The sign-in page changed before the code was sent, so Scient sent nothing.");
    const outcome = await evaluateInAccountsWorld(
      cdp,
      `((input) => {
      if (location.origin !== input.origin || performance.timeOrigin !== input.document) return "changed";
      const seen = ${signInDetectionScript};
      const table = globalThis.__scientInstances;
      if (!table || seen.otpField !== input.instance) return "changed";
      if (input.container !== undefined && seen.otpContainer !== input.container) return "changed";
      if (seen.limited === true || seen.challenge === "captcha") return "stopped";
      if (seen.otpSent !== undefined || seen.otpDelivery === true || (input.mode === "automatic" && seen.otpApp !== true)) return "changed";
      const plain = seen.otpOnly === true && (seen.otpContext === true || input.passwordSent === true);
      if (input.mode === "generic" && ((seen.otpApp !== true && !plain) || seen.codeCue === true)) return "changed";
      if (input.submitInstance !== undefined && seen.submitInstance !== input.submitInstance) return "changed";
      const field = table.elements.get(input.instance)?.deref();
      if (!field || !field.isConnected) return "changed";
      const submitter = input.submitInstance === undefined ? undefined : table.elements.get(input.submitInstance)?.deref();
      if (input.submitInstance !== undefined && (!submitter || !submitter.isConnected)) return "changed";
      // Only as the person would send it: pressing an enabled native submitter the code field's own
      // form owns. No such button means no way to send it; a custom control's script could do
      // anything, and a form submitted without its button might go where the site never sends it.
      const owner = field.form;
      if (!owner || !owner.isConnected || !submitter) return "no-path";
      // Still the form's one usable native submitter, and not one for delivery, as it is pressed.
      const live = table.check?.(field);
      if (!live || live.sendable !== submitter || submitter.form !== owner || !live.usable) return "changed";
      table.sent = { field, value: field.value, form: owner, submitter, url: location.href };
      submitter.click();
      return "submitted";
    })(${JSON.stringify({ ...input, answerMs: undefined, responseMs: undefined })})`,
      10_000,
      assertCurrent,
    );
    if (outcome !== "submitted")
      throw new Error(
        outcome === "stopped"
          ? "The site asks for a check or is limiting sign-ins, so Scient sent nothing."
          : outcome === "no-path"
            ? "The code box has no button or form Scient can send it with, so it sent nothing."
            : "The sign-in page changed before the code was sent, so Scient sent nothing.",
      );
    // The page answers by sending a request, navigating, removing or disabling the form or field,
    // changing the value or marking itself busy. Silence may be a press it ignored or a request
    // nothing here sees: either way the site may have the code, so nothing is touched.
    let answered = false;
    const answerMs = input.answerMs ?? DISPATCH_ANSWER_MS;
    for (let waited = 0; waited < answerMs && open.size === 0; waited += ANSWER_LOOK_MS) {
      answered ||= await evaluateInAccountsWorld(
        cdp,
        `(() => {
        const sent = globalThis.__scientInstances?.sent;
        if (!sent) return true;
        return location.href !== sent.url || !sent.field.isConnected || (sent.form && !sent.form.isConnected) ||
          sent.field.value !== sent.value || sent.field.disabled || sent.field.readOnly ||
          (sent.submitter && (sent.submitter.disabled || !sent.submitter.isConnected)) ||
          [sent.form, sent.submitter].some((element) => element?.getAttribute("aria-busy") === "true");
      })()`,
        2_000,
      ).then(
        (value) => value === true,
        () => true,
      );
      await page.waitForTimeout(ANSWER_LOOK_MS);
    }
    if (open.size === 0) {
      return answered ? {} : { unanswered: "silent" };
    }
    // The site has the code: its answer is waited for, and the page is read after it.
    const responseMs = input.responseMs ?? DISPATCH_RESPONSE_MS;
    for (let waited = 0; waited < responseMs; waited += ANSWER_LOOK_MS) {
      if (![...open.values()].includes(true)) return {};
      await page.waitForTimeout(ANSWER_LOOK_MS);
    }
    return [...open.values()].includes(true) ? { unanswered: "in flight" } : {};
  } finally {
    page.off("request", sent);
    page.off("requestfinished", ended);
    page.off("requestfailed", ended);
  }
}

/** Elements whose text is program or style, matched as written: digits there are mostly numbers. */
const UNREAD_TEXT = /^(?:SCRIPT|STYLE)$/i;
/** What people print between a code's digits: spaces of any width, invisible marks, dashes, dots, slashes. */
const DIGIT_SEPARATORS =
  /(?<=\d)[\s\p{Cf}\p{Pd}.\u00b7\u2022\u2027\u2219\u22c5\u30fb\uff0e\uff65/\u2044\u2215\uff0f\u2212]+(?=\d)/gu;
const digitValues = new Map<number, number>();
/** Any decimal digit as its ASCII one: Unicode keeps each script's 0–9 as one run of ten. */
const asciiDigits = (text: string) =>
  text.replace(/(?![0-9])\p{Nd}/gu, (digit) => {
    const point = digit.codePointAt(0)!;
    let value = digitValues.get(point);
    if (value === undefined) {
      let start = point;
      while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
      value = (point - start) % 10;
      digitValues.set(point, value);
    }
    return String(value);
  });
/** As people read it: one case, ASCII digits, and nothing printed between them. */
const asRead = (text: string) => asciiDigits(text).toLowerCase().replace(DIGIT_SEPARATORS, "");

/**
 * What a document shows, for matching: its text in order, words read on their own (attributes,
 * field values, title, address), laid-out text (generated content included) and program text.
 */
interface Shown {
  readonly text: string[];
  readonly said: string[];
  readonly drawn: string[];
  readonly written: string[];
}
const nothingShown = (): Shown => ({ text: [], said: [], drawn: [], written: [] });

// Playwright doesn't export its protocol types; these name the replies used here.
const captureSnapshot = (session: CDPSession) =>
  session.send("DOMSnapshot.captureSnapshot", { computedStyles: [] });
const documentTree = (session: CDPSession) =>
  session.send("DOM.getDocument", { depth: -1, pierce: true });
type DomNode = Awaited<ReturnType<typeof documentTree>>["root"];

/**
 * Each document of a snapshot as shown, how many templates they hold (content not in it), and the
 * session's own frame.
 */
function snapshotShown({ documents, strings }: Awaited<ReturnType<typeof captureSnapshot>>) {
  const at = (index: number | undefined) =>
    index === undefined || index < 0 ? "" : (strings[index] ?? "");
  let templates = 0;
  const shown = documents.map(({ nodes, layout, title, documentURL }) => {
    const seen: Shown = { ...nothingShown(), said: [at(title), at(documentURL)] };
    const unread: boolean[] = [];
    const names = nodes.nodeName ?? [];
    for (let node = 0; node < names.length; node++) {
      if (at(names[node]).toUpperCase() === "TEMPLATE") templates++;
      const parent = nodes.parentIndex?.[node] ?? -1;
      unread[node] =
        parent >= 0 && (unread[parent] === true || UNREAD_TEXT.test(at(names[parent])));
      const type = nodes.nodeType?.[node];
      const value = at(nodes.nodeValue?.[node]);
      if (type === 3 || type === 4) (unread[node] ? seen.written : seen.text).push(value);
      else if (type === 8) seen.written.push(value);
      const attributes = nodes.attributes?.[node] ?? [];
      for (let value = 1; value < attributes.length; value += 2)
        seen.said.push(at(attributes[value]));
    }
    for (const values of [nodes.inputValue, nodes.textValue])
      for (const value of values?.value ?? []) seen.said.push(at(value));
    for (const text of layout.text) seen.drawn.push(at(text));
    return seen;
  });
  return { shown, templates, frame: at(documents[0]?.frameId) };
}

/** Form controls: what one holds lives in script state, which a template's content keeps. */
const FIELD = /^(?:INPUT|TEXTAREA)$/i;
/** Run on a `<template>`: what each field in its content, nested contents and open roots holds. */
const TEMPLATE_FIELDS = `function () {
  const values = [];
  const walk = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (element.localName === "input" || element.localName === "textarea") values.push(element.value);
      if (element.localName === "template") walk(element.content);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(this.content);
  return values;
}`;

/**
 * What each field in these templates' content holds, read in Scient's world: inert nodes can't be
 * resolved on their own, the live template that holds them can. Undefined: one can't be read.
 */
async function templateFields(
  session: CDPSession,
  templates: ReadonlyArray<{ readonly nodeId: number; readonly frame: string }>,
) {
  const worlds = new Map<string, number>();
  const values: string[] = [];
  try {
    for (const { nodeId, frame } of templates) {
      let world = worlds.get(frame);
      if (world === undefined) {
        ({ executionContextId: world } = await session.send("Page.createIsolatedWorld", {
          frameId: frame,
          worldName: ACCOUNTS_WORLD,
        }));
        worlds.set(frame, world);
      }
      const { object } = await session.send("DOM.resolveNode", {
        nodeId,
        executionContextId: world,
        objectGroup: ACCOUNTS_WORLD,
      });
      const { result } = await session.send("Runtime.callFunctionOn", {
        objectId: object.objectId!,
        functionDeclaration: TEMPLATE_FIELDS,
        returnByValue: true,
      });
      if (!Array.isArray(result.value)) return undefined;
      values.push(...result.value.map(String));
    }
    return values;
  } catch {
    return undefined;
  } finally {
    await session
      .send("Runtime.releaseObjectGroup", { objectGroup: ACCOUNTS_WORLD })
      .catch(() => undefined);
  }
}

/**
 * What the session's `templates` templates hold, nested ones included: inert content is in no
 * snapshot, and `DOM.getDocument` leaves it out, so each is asked for, and its fields' values read.
 * Undefined: some can't be read.
 */
async function templatesShown(session: CDPSession, templates: number, frame: string) {
  const shown = nothingShown();
  if (templates === 0) return shown;
  const given = new Map<number, DomNode[]>();
  const take = ({ parentId, nodes }: { parentId: number; nodes: DomNode[] }) =>
    void given.set(parentId, nodes);
  session.on("DOM.setChildNodes", take);
  try {
    const contents: DomNode[] = [];
    const live: Array<{ nodeId: number; frame: string }> = [];
    let fields = 0;
    let whole = true;
    const visit = (node: DomNode, inert: boolean, program: boolean, frame: string) => {
      if (node.templateContent) {
        contents.push(node.templateContent);
        if (!inert) live.push({ nodeId: node.nodeId, frame });
      }
      if (inert) {
        if (FIELD.test(node.nodeName)) fields++;
        if (node.nodeType === 3 || node.nodeType === 4)
          (program ? shown.written : shown.text).push(node.nodeValue);
        else if (node.nodeType === 8) shown.written.push(node.nodeValue);
        const attributes = node.attributes ?? [];
        for (let value = 1; value < attributes.length; value += 2)
          shown.said.push(attributes[value]!);
        if ((node.childNodeCount ?? 0) > (node.children?.length ?? 0)) whole = false;
      }
      const inProgram = program || UNREAD_TEXT.test(node.nodeName);
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])])
        visit(child, inert, inProgram, frame);
      // A document node names no frame; the element that holds it does.
      if (node.contentDocument)
        visit(node.contentDocument, inert, inProgram, node.frameId ?? frame);
    };
    visit((await documentTree(session)).root, false, false, frame);
    if (contents.length !== templates) return undefined;
    for (let content = contents.shift(); content; content = contents.shift()) {
      if (!content.childNodeCount) continue;
      // The nodes come as an event, sent before the command's reply.
      await session.send("DOM.requestChildNodes", {
        nodeId: content.nodeId,
        depth: -1,
        pierce: true,
      });
      const children = given.get(content.nodeId);
      if (children === undefined || children.length < content.childNodeCount) return undefined;
      for (const child of children) visit(child, true, false, frame);
      if (!whole) return undefined;
    }
    if (fields > 0) {
      // Fewer values than fields: some sit where script can't reach (a closed root).
      const values = await templateFields(session, live);
      if (values === undefined || values.length < fields) return undefined;
      shown.said.push(...values);
    }
    return shown;
  } finally {
    session.off("DOM.setChildNodes", take);
    await session.send("DOM.disable").catch(() => undefined);
  }
}

/** A session's documents as shown, with its templates' content; undefined if some can't be read. */
async function sessionShown(session: CDPSession) {
  const { shown, templates, frame } = snapshotShown(await captureSnapshot(session));
  const inert = await templatesShown(session, templates, frame);
  return inert === undefined ? undefined : { documents: shown.length, shown: [...shown, inert] };
}

/** What a browser dialog on the tab says, while one is open. */
export type DialogText = () =>
  | { readonly message: string; readonly defaultValue: string }
  | null
  | undefined;

/**
 * Whether the tab may still show `code`, in any frame: as text, generated content, a field's value,
 * an attribute, a template's content, the title or address, an open dialog, printed with separators
 * or in another script's digits. A frame or template that can't be read may show it.
 */
async function tabShows(page: Page, cdp: CDPSession, code: string, dialog: DialogText) {
  const sought = asRead(code);
  // Read before the page (a page under a script dialog can't be read) and after.
  const dialogShows = () => {
    const open = dialog();
    return open != null && asRead(`${open.message}\0${open.defaultValue}`).includes(sought);
  };
  if (dialogShows()) return true;
  // Chromium's own snapshot, not page script: closed shadow roots and live field values are in it.
  const sessions = [await sessionShown(cdp)];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    // Only an out-of-process frame has a session of its own; the rest are in their parent's snapshot.
    const own = await page
      .context()
      .newCDPSession(frame)
      .catch(() => undefined);
    if (own === undefined) continue;
    try {
      sessions.push(await sessionShown(own));
    } finally {
      await own.detach().catch(() => undefined);
    }
  }
  let read = 0;
  for (const session of sessions) {
    if (session === undefined) return true;
    read += session.documents;
  }
  if (read !== page.frames().length || dialogShows()) return true;
  return sessions.some((session) =>
    session!.shown.some(
      ({ text, said, drawn, written }) =>
        asRead(text.join("")).includes(sought) ||
        asRead(said.join("\0")).includes(sought) ||
        asRead(drawn.join("")).includes(sought) ||
        asciiDigits(written.join("\0")).toLowerCase().includes(sought),
    ),
  );
}

export async function typeAccountValue(
  page: Page,
  cdp: CDPSession,
  input: unknown,
  recording = false,
  dialog: DialogText = () => null,
  assertCurrent?: () => void,
) {
  const decoded = decodeType(input);
  if (decoded.secret && decoded.text && browserDebugging())
    throw new Error("Browser debugging is on, so Scient won't type a saved secret here.");
  if (decoded.secret && decoded.text)
    typed.set(page, (typed.get(page) ?? new Set<string>()).add(decoded.text));
  // A recording shows what a text field holds, so a code typed there would be in the video.
  const unmasked = decoded.secret === true && recording;
  let filled: unknown;
  // As at the send: a control Chromium names with a code stops a plain box's fill.
  if (decoded.mode === "generic" && decoded.text && (await namedCue(cdp)))
    throw new Error("The sign-in field changed after Scient read it, so it typed nothing there.");
  // Nor goes in where the button that would send it is, by Chromium's name, for delivery.
  if (
    decoded.mode !== undefined &&
    decoded.text &&
    decoded.instance !== undefined &&
    (await submitsForDelivery(cdp, decoded.instance))
  )
    throw new Error("The sign-in field changed after Scient read it, so it typed nothing there.");
  let stopped: unknown;
  const check = () => {
    try {
      assertCurrent?.();
    } catch (error) {
      stopped = error;
      throw error;
    }
  };
  try {
    const { secret: _secret, ...fill } = decoded;
    const run = (values: typeof fill) =>
      evaluateInAccountsWorld(
        cdp,
        `(async ({ origin, selector, text, expected, instance, document: load, container, mode, passwordSent, focusOnly, gone, absent }, unmasked) => {
      if (location.origin !== origin || location.protocol !== "https:") return expected !== undefined;
      // The very element inspected, in the same page load; a replacement since is refused.
      let field;
      if (instance !== undefined) {
        // Another page load took what was typed with it, unless the browser refilled the box as it
        // brought the page back from history (absent: found by its selector). In this one, a clear
        // finds the field by its instance, moved or not; a field gone or detached can't be shown
        // clear, so it fails, unless past the step the page dropped it (the tab is read after).
        if (performance.timeOrigin !== load) {
          if (expected === undefined) return "replaced";
          field = absent === true ? document.querySelector(selector) : null;
          if (!field) return true;
        } else {
          const entry = globalThis.__scientInstances?.elements.get(instance);
          field = entry?.deref();
          if (!field || !field.isConnected) {
            if (expected === undefined) return "replaced";
            return gone === true && entry !== undefined;
          }
        }
      } else {
        if (load !== undefined && performance.timeOrigin !== load) return expected !== undefined;
        field = document.querySelector(selector);
      }
      // Asked before focus and again at the setter, since focus may change any of it: a clear
      // leaves a value it didn't type; nothing goes into a field that can't take it, or into one
      // a recording would show unmasked.
      const guards = () => {
        if (expected !== undefined && (!(field instanceof HTMLInputElement) || field.value !== expected)) return true;
        if (!(field instanceof HTMLInputElement) || !field.isConnected || field.disabled || field.readOnly || !field.getClientRects().length) return false;
        if (unmasked && text && field.type !== "password") return "recorded";
        return undefined;
      };
      const before = guards();
      if (before !== undefined) return before;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!setter) return false;
      const formBefore = field.form;
      field.focus();
      // A page may redraw its challenge on focus: the live field, its container, its form and what
      // it asks for must still be what was inspected, or nothing goes in.
      if (instance !== undefined && text) {
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        const table = globalThis.__scientInstances;
        if (!field.isConnected || table?.elements.get(instance)?.deref() !== field) return "replaced";
        const live = table.check?.(field);
        if (!live || (container !== undefined && live.container !== container)) return "changed";
        // The field and the one button that would send it are still usable as the platform says.
        if (mode !== undefined && (!live.usable || !live.sendable)) return "changed";
        if (mode !== undefined && (!formBefore || field.form !== formBefore)) return "changed";
        if (mode !== undefined && (live.sent || live.delivery || (mode === "automatic" && !live.app))) return "changed";
        if (mode === "generic" && ((!live.app && !(live.only && (live.context || passwordSent === true))) || live.cue)) return "changed";
        if (focusOnly) return "focused";
      }
      const atSetter = guards();
      if (atSetter !== undefined) return atSetter;
      setter.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })(${encodeType(values)}, ${JSON.stringify(unmasked)})`,
        10_000,
        check,
      );
    // A plain box: focused first, then Chromium's names read again, the classifier run again with
    // them, and only then the value set: a control focus reveals stops it.
    if (fill.mode === "generic" && fill.text) {
      const focused = await run({ ...fill, focusOnly: true });
      filled =
        focused === "focused" ? ((await namedCue(cdp)) ? "changed" : await run(fill)) : focused;
    } else filled = await run(fill);
    // A clear is done only once the tab shows the digits nowhere: a page may copy them anywhere.
    if (
      filled === true &&
      fill.expected !== undefined &&
      !fill.text &&
      (fill.absent || fill.gone) &&
      (await tabShows(page, cdp, fill.expected, dialog))
    )
      filled = false;
  } catch (error) {
    // Only a check made before the value was sent says so: any later failure may have typed it.
    if (stopped !== undefined && error === stopped) throw error;
    filled = false;
  }
  if (filled === "replaced" || filled === "changed")
    throw new Error("The sign-in field changed after Scient read it, so it typed nothing there.");
  if (filled === "recorded")
    throw new Error("This tab is being recorded, so Scient won't type a code here.");
  if (!filled) throw new Error("The sign-in field could not be filled on the allowed origin.");
  return {};
}

export async function waitForAccountPage(page: Page, input: unknown, timeoutMs: number) {
  const { settleMs, loadMs } = decodeWait(input ?? {});
  const deadline = performance.now() + timeoutMs;
  // A zero Playwright timeout disables the timer. Here it means skip the optional wait.
  if (loadMs === undefined || loadMs >= timeoutMs) {
    await page.waitForLoadState("load", { timeout: timeoutMs });
  } else if (loadMs > 0) {
    try {
      await page.waitForLoadState("load", { timeout: loadMs });
    } catch (cause) {
      if (!(cause instanceof Error && cause.name === "TimeoutError")) throw cause;
    }
  }
  if (settleMs) {
    if (performance.now() + settleMs > deadline)
      throw new DOMException("The sign-in page needed more time to settle.", "TimeoutError");
    await page.waitForTimeout(settleMs);
  }
  return {};
}

const HistoryInput = Schema.Struct({
  /** Entries and documents a code Scient typed may show in: no agent operation runs there from now. */
  mark: Schema.optional(
    Schema.Struct({ entries: Schema.Array(Schema.Number), documents: Schema.Array(Schema.String) }),
  ),
  /** Where a code went is unknown: every document is private until shown clear. */
  everywhere: Schema.optional(Schema.Boolean),
  /** The entry and document a proof showed clear of every code: unmarked while the tab is on them. */
  clean: Schema.optional(
    Schema.Struct({ entry: Schema.NullOr(Schema.Number), document: Schema.NullOr(Schema.String) }),
  ),
});
const decodeHistory = Schema.decodeUnknownSync(HistoryInput);

/**
 * A page's private places: history entries (addresses, fragment dropped) and documents (CDP loader
 * ids). A document on a private entry, or loaded at its address, stays private through its own
 * history changes until shown clear; history names no document, so only that proof unmarks it.
 */
interface PrivatePlaces {
  entries: Map<number, string | undefined>;
  readonly documents: Set<string>;
  /** Where a code went is unknown (unreadable, or marks lost): all but these documents are private. */
  shownClear: Set<string> | null;
  /** The main frame, its document and that document's address now; null until known. */
  frame: string | null;
  document: string | null;
  url: string | null;
  visits: number;
}
const privatePlaces = new WeakMap<Page, PrivatePlaces>();

const navigationHistory = (cdp: CDPSession) =>
  cdp.send("Page.getNavigationHistory").catch(() => undefined);
type NavigationHistory = Awaited<ReturnType<typeof navigationHistory>>;
const currentEntry = (history: NavigationHistory) => history?.entries[history.currentIndex]?.id;
const address = (url: string) => url.split("#", 1)[0];
/** The entry now, if the history agrees it holds the document at `url`; mid-navigation it may not. */
const entryHolding = (history: NavigationHistory, url: string | null) => {
  const current = history?.entries[history.currentIndex];
  return current !== undefined && url !== null && address(current.url) === address(url)
    ? current.id
    : undefined;
};
const unproven = (places: PrivatePlaces, document: string) =>
  places.shownClear !== null && !places.shownClear.has(document);

/** Follows the page's main-frame document from its navigation events, set up once per page. */
async function placesOf(page: Page, cdp: CDPSession) {
  const known = privatePlaces.get(page);
  if (known !== undefined) return known;
  const places: PrivatePlaces = {
    entries: new Map(),
    documents: new Set(),
    shownClear: null,
    frame: null,
    document: null,
    url: null,
    visits: 0,
  };
  privatePlaces.set(page, places);
  const arrived = (url: string) => {
    places.url = url;
    const document = places.document;
    if (document === null) return;
    if ([...places.entries.values()].includes(address(url))) places.documents.add(document);
    if (places.documents.has(document) || unproven(places, document)) places.visits++;
  };
  // Back's cache restores a document under its old loader id, with whatever its pageshow pushed
  // already in its address; a reload or refill gets a new id at the entry's own address.
  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (frame.parentId) return;
    places.frame = frame.id;
    places.document = frame.loaderId;
    arrived(frame.url);
  });
  cdp.on("Page.navigatedWithinDocument", ({ frameId, url }) => {
    if (frameId === places.frame) arrived(url);
  });
  await cdp.send("Page.enable").catch(() => undefined);
  // A script dialog stalls the frame tree; the next navigation names the document then.
  const { promise: stalled, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, 2_000);
  await Promise.race([
    cdp.send("Page.getFrameTree").then(
      ({ frameTree }) => {
        if (places.document !== null) return;
        places.frame = frameTree.frame.id;
        places.document = frameTree.frame.loaderId;
        places.url = frameTree.frame.url;
      },
      () => undefined,
    ),
    stalled,
  ]);
  clearTimeout(timer);
  return places;
}

/**
 * Whether the page is in a private place, by its history read now; unreadable history or an
 * unknown document is. Its document goes private while on a private entry, noted only when the
 * history and the document agree.
 */
const inPrivatePlace = (places: PrivatePlaces, history: NavigationHistory) => {
  const entry = currentEntry(history);
  const document = places.document;
  if (entry === undefined || document === null) return true;
  if (places.entries.has(entry) && entryHolding(history, places.url) === entry)
    places.documents.add(document);
  return places.entries.has(entry) || places.documents.has(document) || unproven(places, document);
};

const marks = (places: PrivatePlaces) =>
  places.entries.size > 0 || places.documents.size > 0 || places.shownClear !== null;

/**
 * The browser's marks on a tab where Scient typed codes: `mark` and `everywhere` add places,
 * `clean` takes off those a proof showed clear; entries gone from the history go. Answers the tab's
 * entry and main-frame document now (null: unreadable), whether it is in a private place, and
 * whether any is left.
 */
export async function accountHistory(page: Page, cdp: CDPSession, input: unknown) {
  const { mark, everywhere, clean } = decodeHistory(input ?? {});
  const places = await placesOf(page, cdp);
  const history = await navigationHistory(cdp);
  for (const id of mark?.entries ?? [])
    if (!places.entries.has(id)) places.entries.set(id, undefined);
  if (history !== undefined)
    places.entries = new Map(
      history.entries.flatMap(({ id, url }) =>
        places.entries.has(id) ? [[id, address(url)] as const] : [],
      ),
    );
  for (const document of mark?.documents ?? []) places.documents.add(document);
  if (everywhere === true) places.shownClear ??= new Set();
  const entry = currentEntry(history);
  if (entry !== undefined && clean?.entry === entry) places.entries.delete(entry);
  if (places.document !== null && clean?.document === places.document) {
    places.documents.delete(places.document);
    places.shownClear?.add(places.document);
  }
  return {
    entry: entry ?? null,
    document: places.document,
    private: inPrivatePlace(places, history),
    marked: marks(places),
  };
}

/** A page's private places, when it has any. */
const markedPlaces = (page: Page) => {
  const places = privatePlaces.get(page);
  return places !== undefined && marks(places) ? places : undefined;
};

/** A tab as the privacy checks see it; `closing` once it is being closed. */
export interface PrivacyTab {
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly closing?: boolean;
  /** A claimed sign-in stays private even when its viewer reconnects. */
  readonly privateSignIn?: () => boolean;
}

/**
 * Watches a tab around a read: `now`, whether it is in a private place; `since()`, whether it was
 * in one at any point from then on. A tab closed since shows nothing more.
 */
const privateWatch = async (tab: PrivacyTab) => {
  const privateSignIn = tab.privateSignIn;
  const before = markedPlaces(tab.page);
  const visits = privatePlaces.get(tab.page)?.visits ?? 0;
  const now =
    privateSignIn?.() === true ||
    (before !== undefined && inPrivatePlace(before, await navigationHistory(tab.cdp)));
  return {
    now,
    since: async () => {
      if (now || privateSignIn !== tab.privateSignIn || tab.privateSignIn?.()) return true;
      const places = markedPlaces(tab.page);
      if (places === undefined) return false;
      if (places.visits !== visits) return true;
      if (tab.closing === true || tab.page.isClosed()) return false;
      return inPrivatePlace(places, await navigationHistory(tab.cdp));
    },
  };
};

const PRIVATE_TAB = "The user is signing in on this tab. Wait for scient_account_sign_in.";

/**
 * Runs an agent's operation on a tab only outside its private places: refused while the tab is in
 * one, and its answer or its error withheld when the tab went to one meanwhile.
 */
export async function outsidePrivateHistory<A>(tab: PrivacyTab, operation: () => Promise<A>) {
  const watch = await privateWatch(tab);
  if (watch.now) throw new Error(PRIVATE_TAB);
  const outcome = await operation().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  // An error can carry what the page shows (an evaluation's exception): refused the same way.
  if (await watch.since()) throw new Error(PRIVATE_TAB);
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}

/**
 * Reads the browser's status with no address, title, load error or dialog text from a tab that was
 * in a private place at any point of the read. Its row stays, so the tab still shows open, and so
 * does its dialog's kind, so an agent knows why it waits.
 */
export async function statusOffPrivateHistory(
  tabs: ReadonlyArray<PrivacyTab & { readonly tabId: string }>,
  read: () => Promise<PreviewAutomationStatus>,
): Promise<PreviewAutomationStatus> {
  const watches = await Promise.all(tabs.map(privateWatch));
  const status = await read();
  const seen = await Promise.all(watches.map((watch) => watch.since()));
  const withheld = new Set(tabs.filter((_, index) => seen[index]).map(({ tabId }) => tabId));
  if (withheld.size === 0) return status;
  let shown = status;
  if (status.tabId !== null && withheld.has(status.tabId)) {
    const { loadError: _withheld, dialog, ...rest } = status;
    shown = {
      ...rest,
      url: null,
      title: null,
      ...(status.downloads === undefined ? {} : { downloads: [] }),
      ...(dialog === undefined
        ? {}
        : { dialog: dialog && { ...dialog, message: "", defaultValue: "" } }),
    };
  }
  return status.tabs === undefined
    ? shown
    : {
        ...shown,
        tabs: status.tabs.map((row) => {
          if (!withheld.has(row.tabId)) return row;
          const { title: _privateTitle, ...rest } = row;
          return { ...rest, url: null };
        }),
      };
}

/** The provider session of the person's own runs in Scient: a code answered in their tab, its hand-off. */
export const personRunSession = (threadId: string) => `user-run:${threadId}`;
/** Run by Scient, not an agent. The broker keys a caller as environment, session, thread. */
export const personRun = (agentSessionId: string | undefined) =>
  agentSessionId?.split("\u0000")[1]?.startsWith(personRunSession("")) === true;

/**
 * Work no agent will look at the page for: what Scient runs itself, papers and checks included,
 * and the end of a sign-in. A sign-in's other steps read the page again first.
 */
export const scientOwnWork = (request: {
  readonly operation: string;
  readonly agentSessionId?: string | undefined;
  readonly scientSignIn?: true | undefined;
}) =>
  request.scientSignIn
    ? request.operation === "close" || request.operation === "accountClearCookies"
    : personRun(request.agentSessionId);

/**
 * Scient's own work on a tab, not an agent's: account operations, its sign-in reading, its keys,
 * and the person's own runs.
 */
export const accountsOwnRequest = (request: {
  readonly operation: string;
  readonly input: unknown;
  readonly agentSessionId?: string | undefined;
}) => {
  const { operation, input, agentSessionId } = request;
  if (operation.startsWith("account")) return true;
  if (personRun(agentSessionId)) return true;
  const { world, instance } = (input ?? {}) as {
    world?: unknown;
    instance?: unknown;
  };
  return operation === "evaluate"
    ? accountsRead(input)
    : world === "accounts" &&
        (operation === "click" || operation === "press") &&
        instance !== undefined;
};

const sessionUrls = (input: unknown) => {
  const { urls } = decodeCookies(input);
  if (
    urls.some(
      (value) =>
        !URL.canParse(value) ||
        new URL(value).protocol !== "https:" ||
        new URL(value).username ||
        new URL(value).password,
    )
  )
    throw new Error();
  return urls;
};

/**
 * Ends the sessions a tab's jar holds for these pages, and for these Sign out targets on any of
 * their hosts (`inSignOutTarget`): what a sign-in that came too late made.
 */
export async function clearAccountCookies(cdp: CDPSession, input: unknown) {
  try {
    const { cookies } = await cdp.send("Network.getCookies", { urls: [...sessionUrls(input)] });
    const { sites } = decodeClear(input);
    const onSites = sites?.length
      ? (await cdp.send("Network.getAllCookies")).cookies.filter((cookie) =>
          sites.some((site) => inSignOutTarget(cookie.domain, site)),
        )
      : [];
    const ending = [...cookies, ...onSites];
    for (const cookie of ending)
      await cdp.send("Network.deleteCookies", {
        name: cookie.name,
        domain: cookie.domain,
        path: cookie.path,
        ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
      });
    return { cleared: ending.length };
  } catch {
    throw new Error("The browser session could not be cleared.");
  }
}

export async function readAccountCookies(cdp: CDPSession, input: unknown) {
  try {
    const urls = sessionUrls(input);
    const result = await cdp.send("Network.getCookies", { urls: [...urls] });
    // Every attribute travels; a cookie whose partition can't be carried exactly is left out.
    return result.cookies.flatMap((cookie) => {
      const converted = sessionCookieFromCdp(cookie);
      return "unsupported" in converted ? [] : [converted];
    });
  } catch {
    throw new Error("The browser session could not be read.");
  }
}

/**
 * Rotates or deletes one host-only cookie slot, only while it holds the value Scient last read:
 * a slot the page or another writer changed since is newer, and stays. Read back after writing.
 */
export async function writeAccountCookie(cdp: CDPSession, input: unknown) {
  const { url, name, path, expected, sameSite, cookie } = decodeWrite(input);
  const [checked] = sessionUrls({ urls: [url] });
  const host = new URL(checked!).hostname;
  const send: CdpSend = (method, params) =>
    cdp.send(method as Parameters<CDPSession["send"]>[0], params as never);
  const slotOf = async () => {
    const result = await cdp.send("Network.getCookies", { urls: [checked!] });
    return result.cookies.find(
      (found) =>
        found.name === name && found.domain === host && found.path === path && !found.partitionKey,
    );
  };
  // The slot as Scient read it: still Secure, HttpOnly and its SameSite, or it is another cookie now.
  const sameSlot = (found: CdpCookie) => {
    const read = sessionCookieFromCdp(found);
    return found.secure && found.httpOnly && "sameSite" in read && read.sameSite === sameSite;
  };

  try {
    const current = await slotOf();
    if (current === undefined) return { outcome: "gone" as const };
    if (!sameSlot(current) || cookieValueDigest(current.value) !== expected)
      return { outcome: "changed" as const };
    if (cookie === undefined) await deleteCookies(send, [{ name, domain: host, path }]);
    else await setCookies(send, [cookie]);
    const after = await slotOf();
    const landed = cookie === undefined ? after === undefined : after?.value === cookie.value;
    return { outcome: landed ? ("written" as const) : ("lost" as const) };
  } catch {
    throw new Error("The browser session could not be updated.");
  }
}
