import { collectLoginFields, loginFieldsKit } from "@t3tools/shared/scientLoginFields";

import { detailFilled } from "./detailFields.ts";
import { loginDocumentState } from "./loginFields.ts";

/**
 * What a submit sent: the password step, or a username step before it (empty password). HUJI's ID
 * tabs send `huji-id`, never a password: a typed ID (`hujiId`) with its email, or nothing to keep.
 * Each HUJI page says whether HUJI asked for its texted code (`huji-confirmed`) or not (`huji-page`).
 * Both name the document they come from (`page`); a page restored from history names none.
 */
export interface CapturedStep {
  readonly url: string;
  readonly path: string;
  readonly step: "password" | "username" | "huji-id" | "huji-confirmed" | "huji-page";
  readonly hujiId?: string;
  readonly page?: string;
  readonly username: string;
  readonly password: string;
  /** A sign-up or change form's new password, where it has one. */
  readonly newPassword?: string;
}

function createCaptureDeduplicator() {
  let last: CapturedStep | undefined;
  let lastAt = -Infinity;
  return (capture: CapturedStep, now: number) => {
    if (
      last &&
      now - lastAt < 5_000 &&
      last.url === capture.url &&
      last.step === capture.step &&
      last.username === capture.username &&
      last.password === capture.password &&
      last.hujiId === capture.hujiId
    )
      return false;
    last = capture;
    lastAt = now;
    return true;
  };
}

/**
 * Sends what a real form submits: by the form, or by a trusted click on a submit button or Enter in
 * a field. Script-only buttons and logins with no form aren't seen.
 */
export function installSignInCapture(
  allowed: () => boolean,
  send: (capture: CapturedStep) => void,
) {
  let accept = createCaptureDeduplicator();
  const page = crypto.getRandomValues(new Uint32Array(4)).join("-");
  // A click or Enter on a form the browser won't send (a required box empty, a pattern unmet)
  // sends nothing; the form's own submit event comes only after that check.
  const capture = (form: HTMLFormElement | null, checked = false) => {
    if (!form || !allowed() || !/^https?:$/.test(location.protocol)) return;
    if (!checked && !form.noValidate && !form.checkValidity()) return;
    const inputs = Array.from(form.querySelectorAll("input"));
    const fields = collectLoginFields(inputs);
    if (
      [fields.username, fields.other, fields.password].some(
        (i) => fields.inputs[i] && detailFilled.has(fields.inputs[i]!),
      )
    )
      return;
    // A national ID is never a username or password to keep, even for a later step's login: only
    // the ID the person typed beside an email, never Scient's own fill, and never "With OTP". Any
    // other submission here still goes, without an ID, so an earlier one is never confirmed by it.
    if (fields.hujiStep) {
      const idBox = fields.inputs[fields.username];
      const id = idBox?.value.trim() ?? "";
      const email = fields.inputs[fields.other]?.value.trim() ?? "";
      const state = loginDocumentState();
      const typed =
        fields.hujiStep === "sms" &&
        /^\d{9}$/.test(id) &&
        !!email &&
        !!idBox &&
        !(state?.filled.has(idBox) && !state.edited.has(idBox));
      const value: CapturedStep = {
        url: location.origin,
        path: location.pathname,
        step: "huji-id",
        username: typed ? email : "",
        password: "",
        page,
        ...(typed ? { hujiId: id } : {}),
      };
      if (accept(value, performance.now())) send(value);
      return;
    }
    const password = fields.inputs[fields.password]?.value ?? "";
    const username = fields.inputs[fields.username]?.value ?? "";
    const newPassword = loginFieldsKit.newPasswordBoxes(inputs)[0]?.value ?? "";
    if (!password && !username && !newPassword) return;
    const value: CapturedStep = {
      url: location.origin,
      path: location.pathname,
      step: password ? "password" : "username",
      username,
      password,
      ...(newPassword ? { newPassword } : {}),
    };
    if (accept(value, performance.now())) send(value);
  };
  const submit = (event: SubmitEvent) => {
    if (event.isTrusted && event.target instanceof HTMLFormElement) capture(event.target, true);
  };
  const click = (event: MouseEvent) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const control = event.target.closest("button, input");
    if (
      (control instanceof HTMLButtonElement || control instanceof HTMLInputElement) &&
      control.type === "submit"
    )
      capture(control.form);
  };
  const key = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.key !== "Enter") return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLButtonElement)
      capture(target.form);
  };
  // The HUJI page after a submission: asking for the code it texted means it matched the ID and
  // email just sent from this tab; any other page means it didn't, or something else was sent.
  // A page back from history or reloaded, cached or rebuilt, answers no submission.
  const confirmed = (restored = false) => {
    if (!allowed() || location.origin !== "https://idp.cc.huji.ac.il") return;
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    send({
      url: location.origin,
      path: location.pathname,
      step:
        !restored &&
        (entry?.type ?? "navigate") === "navigate" &&
        document.getElementById("hujicc-form-sms-verify")
          ? "huji-confirmed"
          : "huji-page",
      username: "",
      password: "",
      ...(restored ? {} : { page }),
    });
  };
  const loaded = () => confirmed();
  // A restored page starts afresh: a resend of the same ID is a new submission.
  const shown = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    accept = createCaptureDeduplicator();
    confirmed(true);
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", loaded, { once: true });
  else loaded();
  window.addEventListener("pageshow", shown);
  document.addEventListener("submit", submit, true);
  document.addEventListener("click", click, true);
  document.addEventListener("keydown", key, true);
  return () => {
    document.removeEventListener("DOMContentLoaded", loaded);
    window.removeEventListener("pageshow", shown);
    document.removeEventListener("submit", submit, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("keydown", key, true);
  };
}
