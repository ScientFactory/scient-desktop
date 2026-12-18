import { collectLoginFields, loginFieldsKit } from "@t3tools/shared/scientLoginFields";

/**
 * What a submit sent: the password step, or a username step before it (empty password). On HUJI's
 * ID tabs (`huji-id`), the ID typed (`hujiId`) and the email beside it (`username`), never a password.
 */
export interface CapturedStep {
  readonly url: string;
  readonly path: string;
  readonly step: "password" | "username" | "huji-id";
  readonly hujiId?: string;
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
      last.password === capture.password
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
  const accept = createCaptureDeduplicator();
  // A click or Enter on a form the browser won't send (a required box empty, a pattern unmet)
  // sends nothing; the form's own submit event comes only after that check.
  const capture = (form: HTMLFormElement | null, checked = false) => {
    if (!form || !allowed() || !/^https?:$/.test(location.protocol)) return;
    if (!checked && !form.noValidate && !form.checkValidity()) return;
    const inputs = Array.from(form.querySelectorAll("input"));
    const fields = collectLoginFields(inputs);
    // A national ID is never a username or password to keep, even for a later step's login: only
    // the HUJI login's own ID, by itself.
    if (fields.hujiStep) {
      const id = fields.inputs[fields.username]?.value.trim() ?? "";
      const email = fields.inputs[fields.other]?.value.trim() ?? "";
      if (!/^\d{9}$/.test(id)) return;
      const value: CapturedStep = {
        url: location.origin,
        path: location.pathname,
        step: "huji-id",
        username: fields.hujiStep === "sms" ? email : "",
        password: "",
        hujiId: id,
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
  document.addEventListener("submit", submit, true);
  document.addEventListener("click", click, true);
  document.addEventListener("keydown", key, true);
  return () => {
    document.removeEventListener("submit", submit, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("keydown", key, true);
  };
}
