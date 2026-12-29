import { classifyDetail } from "@t3tools/shared/scientDetailField";
import type { DetailFocus } from "@t3tools/contracts/scient/desktopAccountsBridge";

type Box = HTMLInputElement | HTMLTextAreaElement;
type Hint = NonNullable<DetailFocus["field"]>;
const safeOrigin = () =>
  location.protocol === "https:" ||
  (location.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname));
function visible(box: Box) {
  const r = box.getBoundingClientRect();
  if (
    r.width < 10 ||
    r.height < 8 ||
    !box.isConnected ||
    box.readOnly ||
    box.matches(":disabled") ||
    box.closest("[inert],[aria-hidden=true]")
  )
    return false;
  const style = getComputedStyle(box);
  if (style.visibility !== "visible" || Number(style.opacity) < 0.1) return false;
  return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === box;
}
function labelOf(box: Box) {
  const labelled = box
    .getAttribute("aria-labelledby")
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");
  return (
    box.getAttribute("aria-label") ||
    labelled ||
    box.labels?.[0]?.innerText ||
    box.placeholder ||
    box.name ||
    box.id ||
    box.autocomplete
  )
    .trim()
    .slice(0, 240);
}
function sectionOf(box: Box) {
  return (
    box.closest("fieldset")?.querySelector("legend")?.innerText ||
    box.form?.getAttribute("aria-label") ||
    document.querySelector("h1")?.innerText ||
    document.title
  ).slice(0, 160);
}
function indistinguishable(box: Box, label: string, task: string) {
  // Never learn a preference by position. A form can reorder repeated people.
  const fields = document.querySelectorAll("input:not([type=hidden]),textarea");
  if (fields.length > 200) return true;
  for (const other of fields) {
    if (
      other === box ||
      !(other instanceof HTMLInputElement || other instanceof HTMLTextAreaElement)
    )
      continue;
    if (labelOf(other).toLowerCase() === label.toLowerCase() && sectionOf(other) === task)
      return true;
  }
  return false;
}
export function detailField(box: Box) {
  if (
    !safeOrigin() ||
    !visible(box) ||
    box.value ||
    box.autocomplete.split(/\s+/).includes("username") ||
    box.matches("#hujicc-tz9,#hujicc-otp-username,#hujicc-sms-email") ||
    box.form?.querySelector("input[type=password],input[autocomplete=one-time-code]")
  )
    return;
  const label = labelOf(box);
  const type = box.type;
  const autocomplete = box.autocomplete;
  const task = sectionOf(box);
  const signInContext = [
    task,
    document.title,
    location.pathname,
    box.form?.getAttribute("action"),
    box.form?.querySelector("button")?.textContent,
  ].join(" ");
  if (/\b(?:log[ -]?in|sign[ -]?in|authenticate)\b|כניסה|התחברות/i.test(signInContext)) return;
  // A lone email with Next or Continue is commonly the first step of a login.
  if (
    box.form &&
    (type === "email" || autocomplete === "email") &&
    box.form.querySelectorAll("input:not([type=hidden]):not([type=submit]),textarea,select")
      .length === 1 &&
    /^(next|continue|הבא|המשך)$/i.test(box.form.querySelector("button")?.textContent?.trim() ?? "")
  )
    return;
  const hint = { label, type, autocomplete, task };
  const kind = classifyDetail(hint);
  if (
    !kind ||
    (kind === "signature" &&
      box instanceof HTMLInputElement &&
      box.accept &&
      !/(image\/(png|\*)|\.png)(,|$)/i.test(box.accept.replaceAll(" ", "")))
  )
    return;
  return { ...hint, kind, required: box.required || box.getAttribute("aria-required") === "true" };
}
export const detailFilled = new WeakSet<Element>();

// This state is owned by the isolated preload. The page cannot supply a target selector.
export function installDetailFields(
  send: (message: Pick<DetailFocus, "event" | "field" | "token">) => void,
) {
  let current: { box: Box; token: string; fingerprint: string; until: number } | undefined;
  const edits = new WeakMap<Box, string>();
  const clear = () => {
    if (!current) return;
    send({ event: "dismiss", token: current.token });
    current = undefined;
  };
  const signature = (box: Box) =>
    JSON.stringify([
      location.href,
      box.form?.action,
      box.form?.method,
      box.getAttribute("pattern"),
      box.getAttribute("min"),
      box.getAttribute("max"),
      box.name,
      box.id,
      box.maxLength,
      box instanceof HTMLInputElement ? box.accept : "",
      detailField(box),
    ]);
  function focus(box: EventTarget | null) {
    if (
      !(box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) ||
      box !== document.activeElement
    ) {
      clear();
      return;
    }
    const field = detailField(box);
    if (!field) {
      clear();
      return;
    }
    const fingerprint = signature(box);
    if (
      current?.box === box &&
      current.fingerprint === fingerprint &&
      current.until - performance.now() > 59_700
    )
      return;
    clear();
    const token = crypto.getRandomValues(new Uint32Array(4)).join("-");
    current = { box, token, fingerprint, until: performance.now() + 60000 };
    const rect = box.getBoundingClientRect();
    const report: Hint = {
      ...field,
      ambiguous: indistinguishable(box, field.label, field.task),
      x: rect.left,
      y: rect.top,
      bottom: rect.bottom,
      width: innerWidth,
      height: innerHeight,
    };
    send({ event: "focus", field: report, token });
  }
  // Avoid offering personal data for a script-driven autofocus. A click can
  // re-open a dismissed offer on the same field. Tab still works for file inputs.
  let intentionalUntil = 0;
  const activate = (event: Event) => {
    if (!event.isTrusted) return;
    intentionalUntil = performance.now() + 350;
  };
  document.addEventListener("pointerdown", activate, true);
  document.addEventListener("keydown", activate, true);
  document.addEventListener(
    "focusin",
    (event) => {
      if (event.isTrusted && performance.now() < intentionalUntil) focus(event.target);
      else if (current && current.box !== event.target) clear();
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      if (event.isTrusted) focus(event.target);
    },
    true,
  );
  document.addEventListener(
    "input",
    (event) => {
      if (current?.box === event.target) clear();
      const box = event.target;
      if (!(box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement)) return;
      const token = edits.get(box);
      if (token && event.isTrusted) {
        edits.delete(box);
        send({ event: "edited", token });
      }
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" || event.key === "Tab") clear();
    },
    true,
  );
  window.addEventListener("pagehide", clear);
  window.addEventListener("hashchange", clear);
  window.addEventListener("popstate", clear);
  window.addEventListener("scroll", clear, true);
  window.addEventListener("resize", clear);
  const insert = async (token: string, value: string) => {
    const saved = current;
    if (!saved || saved.token !== token) return "stale";
    current = undefined;
    const { box } = saved;
    const field = detailField(box);
    if (
      !field ||
      box !== document.activeElement ||
      saved.until < performance.now() ||
      signature(box) !== saved.fingerprint
    )
      return "stale";
    if (field.kind === "signature" && box instanceof HTMLInputElement) {
      if (!value.startsWith("data:image/png;base64,")) return "invalid";
      const bytes = Uint8Array.from(atob(value.slice(22)), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "signature.png", { type: "image/png" }));
      box.files = data.files;
    } else {
      if (field.kind === "address" && box instanceof HTMLInputElement)
        value = value
          .split(/[\r\n]+/)
          .map((line) => line.trim())
          .filter(Boolean)
          .join(", ");
      if (box.maxLength >= 0 && value.length > box.maxLength) return "invalid";
      const clone = box.cloneNode(false) as Box;
      clone.value = value;
      if (clone.value !== value || !clone.validity.valid) return "invalid";
      const prototype =
        box instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(box, value);
    }
    if (field.kind === "id" || field.kind === "signature") detailFilled.add(box);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    if (
      !box.isConnected ||
      !(field.kind === "signature"
        ? box instanceof HTMLInputElement && box.files?.length === 1
        : box.value === value)
    )
      return "changed";
    edits.set(box, token);
    return "filled";
  };
  return insert;
}
