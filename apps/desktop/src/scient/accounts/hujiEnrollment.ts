// @effect-diagnostics nodeBuiltinImport:off -- Each enrollment has a unique in-memory browser partition.
import * as NodeCrypto from "node:crypto";
import { AccountId, AccountSetupPage } from "@t3tools/contracts";
import { readQr } from "@t3tools/shared/scientSetupQr";
import { setupImageScript } from "@t3tools/shared/scientSetupPage";
import { sealPageSecrets } from "@t3tools/shared/scientPageSeal";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { scanStep } from "./hujiScanStep.ts";
import { PRELOAD_WORLD_ID } from "./loginFields.ts";

const origin = "https://gauth.huji.ac.il";
export const Enrollment = Schema.Struct({
  accountId: AccountId,
  hebrew: Schema.optional(Schema.Literal(true)),
  updatedAt: Schema.String.check(Schema.isMaxLength(64)),
  id: Schema.String.check(Schema.isPattern(/^\d{9}$/)),
  email: Schema.String.check(Schema.isMaxLength(320)),
});
type Input = typeof Enrollment.Type;
const capture = Schema.decodeUnknownSync(
  Schema.Struct({
    setup: AccountSetupPage,
    pin: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{4}$/))),
  }),
);

const fillEnrollment = (input: Pick<Input, "id" | "email">) => `(()=>{
if(location.origin!=="https://gauth.huji.ac.il" || !["/","/index.php"].includes(location.pathname))return;
const form=document.querySelector("form#frm"), id=form?.querySelector("input#tz9[name=tz9]"), email=form?.querySelector("input#email[name=email]");
if(!id||!email||id.form!==form||email.form!==form||form.method!=="post"||form.action!=="https://gauth.huji.ac.il/index.php"||form.querySelector("[formaction]"))return;
if(!id.value)id.value=${JSON.stringify(input.id)};
if(!email.value)email.value=${JSON.stringify(input.email)};
id.scrollIntoView({block:"center",inline:"nearest"});
})()`;

// The guide and HUJI have separate web contents. The website cannot access the desktop bridge, other profiles or the person's conversations.
const guide = (
  hebrew: boolean,
) => `<!doctype html><html dir="${hebrew ? "rtl" : "ltr"}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>:root{color-scheme:light dark}body{margin:0;padding:12px 18px;font:14px/1.5 system-ui;display:flex;gap:24px;align-items:center}
div{flex:1}p{margin:4px 0;opacity:.82}a{align-self:flex-start;display:grid;place-items:center;width:32px;height:32px;color:inherit;border-radius:8px;text-decoration:none;font-size:22px}a[hidden]{display:none}#continue{font-size:14px;width:auto;padding-inline:10px;align-self:center;border:1px solid currentColor}a:hover{background:color-mix(in srgb,currentColor 9%,transparent)}</style>
<div><b>${hebrew ? "האוניברסיטה העברית" : "Hebrew University"} · gauth.huji.ac.il</b><p role="status">${hebrew ? "בדקו את הפרטים והשלימו את האימות במסרון." : "Check your details and verify by text message."}</p></div>
<a hidden id="continue" href="https://scient.invalid/continue">${hebrew ? "המשך" : "Continue"}</a>
<a href="https://scient.invalid/close" aria-label="${hebrew ? "סגירה" : "Close"}">×</a>`;

// Only these fixed labels can leave the enrollment window as diagnostics.
// Never trace the page, an exception, a URL, the capture or the person's input.
const waitingStages = [
  "id-editable",
  "id-no-heading",
  "id-pin-count",
  "multiple-images",
  "reveal-requested",
  "no-control",
  "pin-unclear",
  "manual-reveal",
] as const;
export type HujiStage =
  | (typeof waitingStages)[number]
  | "details"
  | "unrecognized"
  | "loading"
  | "outside-page"
  | "page-changed"
  | "page-error"
  | "page-stalled"
  | "guide-error"
  | "fill-error"
  | "image"
  | "missing-pin"
  | "capture-invalid"
  | "no-pixels"
  | "guide-stalled"
  | "unreadable"
  | "unsupported"
  | "seal-failed"
  | "manual-pin"
  | "trial";

type Result = { sealed: string; hasPin: boolean; needsSample: boolean; trialId?: string } | null;
// The desktop receives only a completion signal, scoped to the requesting app window.
// Neither the enrollment page nor another window can close a different trial.
const trials = new Map<string, { owner: number; finish: (success: boolean) => void }>();
export function finishHujiTrial(sender: number, result: { trialId: string; success: boolean }) {
  const trial = trials.get(result.trialId);
  if (trial?.owner === sender) trial.finish(result.success);
}

export async function enrollHuji(
  parent: Electron.BrowserWindow,
  input: Input,
  key: Buffer,
  now: () => number,
  record: (stage: HujiStage) => void,
): Promise<Result> {
  const partition = "huji-" + NodeCrypto.randomUUID();
  const prefs = {
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
  };
  const host = new Electron.BrowserWindow({
    parent,
    modal: true,
    show: false,
    width: 950,
    height: 780,
    minWidth: 680,
    minHeight: 560,
    title: input.hebrew ? "הגדרת קודי HUJI" : "Set up HUJI codes",
    autoHideMenuBar: true,
    webPreferences: prefs,
  });
  const view = new Electron.WebContentsView({ webPreferences: prefs });
  const page = view.webContents;
  const session = page.session;
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.on("will-download", (event) => event.preventDefault());
  session.webRequest.onBeforeRequest((details, reply) =>
    reply({
      cancel:
        details.resourceType === "mainFrame" &&
        details.webContentsId === page.id &&
        URL.parse(details.url)?.origin !== origin,
    }),
  );
  host.contentView.addChildView(view);
  const layout = () => {
    const { width, height } = host.getContentBounds();
    view.setBounds({ x: 0, y: 116, width, height: height - 116 });
  };
  layout();
  host.on("resize", layout);
  const run = (code: string): Promise<unknown> =>
    page.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code }]);
  const trusted = () => !page.isDestroyed() && URL.parse(page.getURL())?.origin === origin;
  const trialId = NodeCrypto.randomUUID();
  const { promise: ended, resolve: complete } = Promise.withResolvers<Result>();
  let waitingForTrial = false;
  let manualPin: Result = null;
  let writingGuide = false;
  const message = async (text: string) => {
    if (host.isDestroyed()) return;
    writingGuide = true;
    try {
      await host.webContents.executeJavaScript(
        `document.querySelector("p").textContent=${JSON.stringify(text)};
      document.querySelector("#continue").hidden=${!manualPin};`,
      );
    } finally {
      writingGuide = false;
    }
  };
  let reachedHuji = false;
  let checkingSince: number | undefined;
  let blockedSince: number | undefined;
  let warned = false;
  const blocked = async (reason: "unrecognized" | "page-error" | "page-stalled" | "loading") => {
    record(reason);
    blockedSince ??= checkingSince ?? now();
    if (warned || now() - blockedSince < graceMs) return;
    warned = true;
    if (reason === "unrecognized") {
      await message(
        input.hebrew
          ? "השלימו את האימות במסרון. אם קוד ה־QR כבר מוצג, Scient לא זיהתה אותו. שמרו אותו ואת הקוד האישי לפני הסגירה."
          : "Finish SMS verification. If a QR is already visible, Scient couldn’t recognize it. Keep it and your PIN before closing.",
      );
      return;
    }
    await message(
      input.hebrew
        ? "Scient לא מצליחה לקרוא את העמוד. אם קוד ה־QR מוצג, שמרו אותו ואת הקוד האישי לפני הסגירה ובחרו בשימוש בהגדרה קיימת."
        : "Scient can’t read this page. If you see a QR, keep it and your PIN before closing, then choose Use existing setup.",
    );
  };
  let firstSeen: number | undefined;
  let waitingSince: number | undefined;
  let guidance: "show" | "recover" | undefined;
  const graceMs = 9000;
  // The person authorizes one trial before opening HUJI. SMS can finish
  // without navigation. Check and capture the visible QR in the same page task.
  const updateGuide = async () => {
    if (waitingForTrial || host.isDestroyed()) return;
    if (!trusted()) {
      if (reachedHuji) record("outside-page");
      return;
    }
    reachedHuji = true;
    if (checkingSince !== undefined) {
      if (now() - checkingSince >= graceMs) {
        if (writingGuide) record("guide-stalled");
        else await blocked("page-stalled");
      }
      return;
    }
    if (page.isLoadingMainFrame()) return blocked("loading");
    checkingSince = now();
    let failure: HujiStage = "page-error";
    try {
      const frame = page.mainFrame;
      const raw = await run(`(()=>{
       const step=${scanStep}(true);
       if(!step || typeof step==="string")return step;
       return {setup:${setupImageScript}(step.qr),pin:step.pin};
     })()`).catch(() => "page-error");
      if (
        !trusted() ||
        page.mainFrame !== frame ||
        page.isLoadingMainFrame() ||
        host.isDestroyed()
      ) {
        record("page-changed");
        return;
      }
      if (raw === "page-error" || !raw) {
        await blocked("page-error");
        return;
      }
      failure = "guide-error";
      const waiting = waitingStages.find((stage) => stage === raw);
      if (typeof raw === "string" && !waiting && raw !== "details") {
        firstSeen = undefined;
        await blocked("unrecognized");
        return;
      }
      blockedSince = undefined;
      if (waiting) {
        record(waiting);
        firstSeen = undefined;
        waitingSince ??= now();
        const elapsed = now() - waitingSince;
        if (elapsed >= graceMs && guidance !== "recover") {
          await message(
            input.hebrew
              ? "אם קוד ה־QR מוסתר, בחרו בהצגת הקוד. אם הוא כבר מוצג, שמרו אותו ואת הקוד האישי ובחרו בשימוש בהגדרה קיימת."
              : "Choose Show QR if hidden. If the QR is already visible, keep it and your PIN, then close this window and choose Use existing setup.",
          );
          guidance = "recover";
        } else if (elapsed >= 1800 && !guidance) {
          await message(
            input.hebrew
              ? "אם קוד ה־QR מוסתר, בחרו בהצגת הקוד. אין צורך לסרוק בטלפון."
              : "If the QR is hidden, choose Show QR. No phone scan needed.",
          );
          guidance = "show";
        }
        return;
      }
      waitingSince = undefined;
      guidance = undefined;
      if (raw === "details") {
        firstSeen = undefined;
        record("details");
        if (warned)
          await message(
            input.hebrew
              ? "בדקו את הפרטים והשלימו את האימות במסרון."
              : "Check your details and verify by text message.",
          );
        warned = false;
        return;
      }
      record("image");
      firstSeen ??= now();
      failure = "capture-invalid";
      const data = capture(raw);
      if (!data.pin) record("missing-pin");
      // A late PIN can still arrive without another page load.
      if (!data.pin && now() - firstSeen < graceMs) return;
      const [image] = data.setup.images;
      failure = image ? "unreadable" : "no-pixels";
      const uri = image && readQr(image);
      if (!uri || !uri.startsWith("otpauth://totp/")) {
        if (uri) failure = "unsupported";
        throw Error();
      }
      failure = "seal-failed";
      const sealed = sealPageSecrets(
        key,
        {
          offer: "huji",
          origin,
          accountId: input.accountId,
          updatedAt: input.updatedAt,
          at: now(),
        },
        JSON.stringify({ ...data, id: input.id }),
      );
      if (!sealed) throw Error();
      failure = "guide-error";
      const result = { sealed, hasPin: data.pin !== undefined, needsSample: false };
      if (!result.hasPin) {
        clearInterval(timer);
        record("manual-pin");
        manualPin = result;
        await message(
          input.hebrew
            ? "רשמו את הקוד האישי שמופיע בעמוד. בחרו בהמשך כדי להזין אותו ב־Scient."
            : "Note the PIN on this page, then choose Continue to enter it in Scient.",
        );
        return;
      }
      // Keep the original page available for recovery until the test succeeds.
      await message(
        input.hebrew
          ? "הכניסה נבדקת. החלון ייסגר אוטומטית אם הבדיקה תצליח."
          : "Testing sign-in… This window will close automatically on success.",
      );
      if (host.isDestroyed()) return;
      record("trial");
      waitingForTrial = true;
      clearInterval(timer);
      const finish = (success: boolean) => {
        if (!trials.delete(trialId)) return;
        clearTimeout(timeout);
        if (host.isDestroyed()) return;
        if (success) host.destroy();
        else
          void message(
            input.hebrew
              ? "הכניסה לא אושרה. שמרו את הקוד האישי ואת קוד ה־QR לפני סגירת החלון."
              : "Sign-in wasn’t confirmed. Keep your PIN and QR before closing this window.",
          ).catch(() => undefined);
      };
      // @effect-diagnostics-next-line globalTimers:off -- Recover the native guide if the renderer disconnects during a trial.
      const timeout = setTimeout(() => finish(false), 75000);
      host.once("closed", () => clearTimeout(timeout));
      trials.set(trialId, { owner: parent.webContents.id, finish });
      complete({ ...result, trialId });
    } catch {
      if (host.isDestroyed()) return;
      if (failure === "page-error") return blocked("page-error");
      record(failure);
      if (failure === "guide-error") return;
      // A canvas may appear before its pixels. Never retry a sign-in or
      // keep prompting on an unreadable image.
      if (
        !trusted() ||
        page.isLoadingMainFrame() ||
        firstSeen === undefined ||
        now() - firstSeen < graceMs
      )
        return;
      clearInterval(timer);
      await message(
        input.hebrew
          ? "לא ניתן לקרוא את פרטי ההגדרה. שמרו את הקוד האישי ואת קוד ה־QR ובחרו באפשרות להשתמש בהגדרה קיימת."
          : "Couldn’t read the setup. Keep your PIN and QR, then close this window and choose Use existing setup.",
      );
    } finally {
      checkingSince = undefined;
    }
  };
  // @effect-diagnostics-next-line globalTimers:off -- The native window owns the timer until it closes, outside Effect.
  const timer = setInterval(() => void updateGuide().catch(() => record("guide-error")), 450);
  host.once("closed", () => {
    trials.delete(trialId);
    clearInterval(timer);
    if (!page.isDestroyed()) page.close();
    session.webRequest.onBeforeRequest(null);
    void session.clearStorageData().catch(() => undefined);
    complete(null);
  });
  for (const wc of [page, host.webContents]) {
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.key !== "Escape" || host.isDestroyed()) return;
      event.preventDefault();
      host.destroy();
    });
  }
  page.on("will-navigate", (event, url) => {
    if (URL.parse(url)?.origin !== origin) event.preventDefault();
  });
  page.on("dom-ready", () => {
    if (trusted()) void run(fillEnrollment(input)).catch(() => record("fill-error"));
  });
  host.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (host.isDestroyed()) return;
    if (url === "https://scient.invalid/continue" && manualPin) {
      complete(manualPin);
      host.destroy();
    } else if (url === "https://scient.invalid/close") host.destroy();
  });
  try {
    await host.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(guide(!!input.hebrew)));
    host.show();
    await page.loadURL(origin + (input.hebrew ? "/" : "/?lang=en"));
  } catch {
    if (!host.isDestroyed()) {
      host.destroy();
      throw new Error("Could not load HUJI enrollment.");
    }
  }
  return ended;
}
