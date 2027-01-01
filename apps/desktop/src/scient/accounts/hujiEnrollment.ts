// oxlint-disable effecttsgo/node-builtin-import -- Each enrollment has a unique in-memory browser partition.
import * as NodeCrypto from "node:crypto";
import {
  AccountId,
  AccountSetupPage,
  type HujiTrialStop,
} from "@t3tools/contracts/scient/accounts";
import type { HujiClosedAt } from "@t3tools/contracts/scient/desktopAccountsBridge";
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
  reportClose: Schema.optional(Schema.Literal(true)),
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

const guideHeight = 116;
// Only fixed, localized copy belongs in the guide. Never interpolate HUJI page data.
const guideCopy = (hebrew: boolean) =>
  hebrew
    ? ({
        details: ["הזדהו באתר האוניברסיטה", "לחצו על ״שליחת קוד אימות״."],
        verification: [
          "הזינו את קוד האימות",
          "הזינו את הקוד שקיבלתם מהאוניברסיטה בטלפון או במייל.",
        ],
        unknown: [
          "פעלו לפי ההנחיות באתר האוניברסיטה",
          "אם נדרש קוד אימות, חפשו אותו בהודעות בטלפון או במייל.",
        ],
        blocked: [
          "לא ניתן לקרוא את העמוד",
          "אם מופיע קוד QR, שמרו אותו ואת הקוד האישי ובחרו בשימוש בהגדרה קיימת.",
        ],
        reading: ["מאתרים את קוד ה־QR", "השאירו את החלון פתוח."],
        show: ["גללו למטה ובחרו בהצגת קוד ה־QR", "Scient יקרא את הקוד. אין צורך לסרוק בטלפון."],
        recover: [
          "קוד ה־QR לא זוהה",
          "גללו למטה ובחרו בהצגת קוד ה־QR. אם הוא כבר גלוי, בחרו בשימוש בהגדרה קיימת.",
        ],
        pin: ["רשמו את הקוד האישי", "בחרו בהמשך כדי להזין אותו ב־Scient."],
        delayed: [
          "עדיין ממתינים לאישור",
          "לפני הסגירה, שמרו את הקוד האישי ואת קוד ה־QR במקום בטוח.",
        ],
        testing: ["הכניסה נבדקת…", "אין צורך לסרוק. החלון ייסגר אם הבדיקה תצליח."],
        form: ["טופס הכניסה של האוניברסיטה לא זוהה", "לא נשלח קוד. סגרו את החלון והיכנסו ידנית."],
        interaction: [
          "נדרש שלב נוסף באתר האוניברסיטה",
          "לא נשלח קוד. סגרו את החלון והיכנסו ידנית.",
        ],
        keep: ["הבדיקה לא התחילה", "לא נשלח קוד. שמרו את קוד ה־QR ואת הקוד האישי לפני הסגירה."],
        preparing: ["הדפדפן עדיין לא מוכן", "לא נשלח קוד. אפשר לנסות שוב בעוד רגע."],
        unsupported: ["הדפדפן אינו נתמך כאן", "לא נשלח קוד. שמרו את הקוד ואת ה־PIN לפני הסגירה."],
        loading: ["עמוד הכניסה לא נטען", "לא נשלח קוד. אפשר לנסות שוב בלי להתחיל מחדש."],
        redirect: ["האוניברסיטה הפנתה לאתר אחר", "לא נשלח קוד. סגרו את החלון והיכנסו ידנית."],
        limited: ["האוניברסיטה מגבילה כניסות כרגע", "לא נשלח קוד. נסו שוב מאוחר יותר."],
        failed: [
          "הכניסה לא אושרה",
          "שמרו את הקוד האישי ואת קוד ה־QR במקום בטוח וסגרו את החלון לפרטים.",
        ],
        unreadable: [
          "לא ניתן לקרוא את פרטי ההגדרה",
          "שמרו את הקוד האישי ואת קוד ה־QR, סגרו את החלון ובחרו בשימוש בהגדרה קיימת.",
        ],
      } as const)
    : ({
        details: ["Verify your identity with HUJI", "Click “Send verification code” below."],
        verification: [
          "Enter your verification code",
          "Use the code HUJI sent to your phone or email.",
        ],
        unknown: [
          "Follow HUJI’s instructions below",
          "If HUJI asks for a code, check your phone or email.",
        ],
        blocked: [
          "Scient can’t read this page",
          "If you see a QR, keep it and your PIN, then close and choose Use existing setup.",
        ],
        reading: ["Looking for the QR code", "Keep this window open."],
        show: ["Scroll down and click “Show QR”", "Scient will read it. No phone scan needed."],
        recover: [
          "Scient hasn’t found the QR yet",
          "Scroll down and click “Show QR”. If it’s already visible, choose Use existing setup in Scient.",
        ],
        pin: ["Note the PIN on this page", "Choose Continue to enter it in Scient."],
        delayed: ["Still waiting for confirmation", "Keep your PIN and QR secure before closing."],
        testing: ["Testing sign-in…", "No phone scan needed. This window closes on success."],
        form: [
          "Scient couldn’t identify HUJI’s “With OTP” form",
          "No code was sent. Close this window and sign in manually.",
        ],
        interaction: [
          "HUJI needs another sign-in step",
          "No code was sent. Close this window and sign in manually.",
        ],
        keep: ["The test couldn’t start", "No code was sent. Keep the QR and PIN before closing."],
        preparing: ["The browser isn’t ready yet", "No code was sent. Try again in a moment."],
        unsupported: [
          "This system can’t run the browser",
          "No code was sent. Keep the QR and PIN before closing.",
        ],
        loading: ["HUJI’s sign-in page didn’t load", "No code was sent. You can retry this setup."],
        redirect: [
          "HUJI redirected to another site",
          "No code was sent. Close this window and sign in manually.",
        ],
        limited: ["HUJI is limiting sign-ins", "No code was sent. Try again later."],
        failed: [
          "Sign-in wasn’t confirmed",
          "Keep your PIN and QR secure. Close this window for details.",
        ],
        unreadable: [
          "Couldn’t read the setup",
          "Keep your PIN and QR, then close this window and choose Use existing setup.",
        ],
      } as const);

// The guide and HUJI have separate web contents. The website cannot access the desktop bridge, other profiles or the person's conversations.
const guide = (hebrew: boolean, [title, detail]: readonly [string, string]) => `<!doctype html>
<html lang="${hebrew ? "he" : "en"}" dir="${hebrew ? "rtl" : "ltr"}">
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>
:root{color-scheme:light dark;--line:light-dark(#dedee2,#414144);--muted:light-dark(#525257,#c6c6cb)}
body{margin:0;font:15px/20px system-ui;background:light-dark(#f7f7f8,#171719);color:light-dark(#18181b,#fafafa)}
header{height:${guideHeight}px;display:grid;place-items:center;padding-inline:52px}
section{box-sizing:border-box;width:100%;max-width:650px;padding:8px 14px;display:flex;align-items:center;gap:12px;border-radius:14px;border:1px solid var(--line);background:light-dark(white,#242426);box-shadow:0 1px 3px #00000009}
div{flex:1;text-align:center;text-wrap:balance}
small{display:block;color:var(--muted);font-size:12px;line-height:16px}
h1{margin:2px 0;font-size:19px;line-height:24px;font-weight:620;letter-spacing:-.02em}
p{margin:0;color:var(--muted)}
a{color:inherit;text-decoration:none;border-radius:8px;display:grid;place-items:center;min-height:32px}
a:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
#close{position:absolute;inset-inline-end:10px;top:10px;width:32px;font-size:22px}
#continue,#retry{white-space:nowrap;border:1px solid var(--line);padding-inline:12px;font-weight:550}
section:has(#messages:not([hidden])){flex-direction:column;gap:3px;padding-block:5px}
#messages{display:flex;gap:5px;min-height:28px;padding-inline:9px;font-size:13px;font-weight:500;color:light-dark(#075cbe,#8ac0ff)}
#messages:hover{background:light-dark(#eeeef0,#39393d)}
#messages svg{width:14px;height:14px}
[dir=rtl] #messages svg{transform:scaleX(-1)}
[hidden],#messages[hidden]{display:none}
</style>
<header>
<section>
<div><small>${hebrew ? "האוניברסיטה העברית" : "Hebrew University"} · <bdi dir="ltr">gauth.huji.ac.il</bdi></small>
<div role="status" aria-atomic="true"><h1>${title}</h1><p>${detail}</p></div></div>
<a hidden id="messages" href="https://scient.invalid/messages">${hebrew ? "פתיחת הודעות" : "Open Messages"}<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3h7v7M21 3 10 14M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg></a>
<a hidden id="retry" href="https://scient.invalid/retry">${hebrew ? "ניסיון חוזר" : "Try again"}</a>
<a hidden id="continue" href="https://scient.invalid/continue">${hebrew ? "המשך" : "Continue"}</a>
</section>
<a id="close" href="https://scient.invalid/close" aria-label="${hebrew ? "סגירה" : "Close"}">×</a>
</header>`;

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
  "multiple-controls",
  "submit-control",
  "link-control",
  "manual-reveal",
] as const;
export type HujiStage =
  | (typeof waitingStages)[number]
  | "details"
  | "verification"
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

export function hujiClosedAt(stage: HujiStage | undefined): HujiClosedAt {
  switch (stage) {
    case undefined:
      return "starting";
    case "details":
    case "verification":
      return stage;
    case "loading":
    case "page-changed":
      return "loading";
    case "guide-error":
    case "guide-stalled":
    case "fill-error":
      return "internal";
    case "manual-pin":
      return "manual_pin";
    case "image":
    case "missing-pin":
    case "capture-invalid":
    case "no-pixels":
    case "unreadable":
    case "unsupported":
    case "seal-failed":
      return "capture";
    default:
      return waitingStages.some((item) => item === stage) ? "reveal" : "page_issue";
  }
}

type Reveal = "requested" | "prompted" | "visible";
type Result = {
  reveal: Reveal;
  sealed: string;
  hasPin: boolean;
  needsSample: boolean;
  trialId?: string;
} | null;
// The desktop receives only a completion signal, scoped to the requesting app window.
// Neither the enrollment page nor another window can close a different trial.
const trials = new Map<
  string,
  {
    owner: number;
    finish: (success: boolean, stop?: HujiTrialStop) => Promise<"retry" | undefined> | undefined;
  }
>();
export function finishHujiTrial(
  sender: number,
  result: { trialId: string; success: boolean; stop?: HujiTrialStop },
) {
  const trial = trials.get(result.trialId);
  if (trial?.owner === sender) return trial.finish(result.success, result.stop);
}

export async function enrollHuji(
  parent: Electron.BrowserWindow,
  input: Input,
  key: Buffer,
  now: () => number,
  record: (stage: HujiStage) => void,
  platform: NodeJS.Platform,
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
    view.setBounds({ x: 0, y: guideHeight, width, height: height - guideHeight });
  };
  layout();
  host.on("resize", layout);
  const run = (code: string): Promise<unknown> =>
    page.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code }]);
  const trusted = () => !page.isDestroyed() && URL.parse(page.getURL())?.origin === origin;
  const trialId = NodeCrypto.randomUUID();
  const { promise: ended, resolve: complete } = Promise.withResolvers<Result>();
  let waitingForTrial = false;
  let retry: ((choice: "retry" | undefined) => void) | undefined;
  // Record what the guide did. A click alone cannot prove what revealed the QR.
  let reveal: Reveal = "visible";
  let manualPin: Result = null;
  const copy = guideCopy(!!input.hebrew);
  let displayed: keyof typeof copy = "details";
  let returningFromMessages = false;
  let writingGuide = false;
  const message = async (step: keyof typeof copy) => {
    const [title, detail] = copy[step];
    if (host.isDestroyed()) return;
    if (step !== "verification") returningFromMessages = false;
    writingGuide = true;
    try {
      await host.webContents.executeJavaScript(
        `document.querySelector("h1").textContent=${JSON.stringify(title)};
      document.querySelector("p").textContent=${JSON.stringify(detail)};
      document.querySelector("#messages").hidden=${step !== "verification" || platform !== "darwin"};
      document.querySelector("#retry").hidden=${!retry || (step !== "loading" && step !== "preparing")};
      document.querySelector("#continue").hidden=${!manualPin};`,
      );
      displayed = step;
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
      await message("unknown");
      return;
    }
    await message("blocked");
  };
  let firstSeen: number | undefined;
  let waitingSince: number | undefined;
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
      if (typeof raw === "string" && !waiting && raw !== "details" && raw !== "verification") {
        firstSeen = undefined;
        await blocked("unrecognized");
        return;
      }
      blockedSince = undefined;
      if (waiting) {
        record(waiting);
        if (waiting === "reveal-requested") reveal = "requested";
        firstSeen = undefined;
        waitingSince ??= now();
        const elapsed = now() - waitingSince;
        warned = false;
        const manual =
          waiting === "manual-reveal" ||
          waiting === "multiple-controls" ||
          waiting === "submit-control" ||
          waiting === "link-control";
        if (!manual && elapsed < 1800 && displayed === "verification") await message("reading");
        if (manual || elapsed >= 1800) {
          const next = !manual && elapsed >= graceMs ? "recover" : "show";
          if (displayed !== next) await message(next);
          if (displayed === "show" && reveal === "visible") reveal = "prompted";
        }
        return;
      }
      waitingSince = undefined;
      if (raw === "details" || raw === "verification") {
        firstSeen = undefined;
        record(raw);
        if (displayed !== raw) await message(raw);
        warned = false;
        return;
      }
      record("image");
      firstSeen ??= now();
      failure = "capture-invalid";
      const data = capture(raw);
      if (!data.pin) record("missing-pin");
      // A late PIN can still arrive without another page load.
      if (!data.pin && now() - firstSeen < graceMs) {
        if (displayed === "verification") await message("reading");
        return;
      }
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
      const result = { reveal, sealed, hasPin: data.pin !== undefined, needsSample: false };
      if (!result.hasPin) {
        clearInterval(timer);
        record("manual-pin");
        manualPin = result;
        await message("pin");
        return;
      }
      // Keep the original page available for recovery until the test succeeds.
      await message("testing");
      if (host.isDestroyed()) return;
      record("trial");
      waitingForTrial = true;
      clearInterval(timer);
      let retried = false;
      let timeout: ReturnType<typeof setTimeout>;
      const finish = (
        success: boolean,
        stop?: HujiTrialStop,
      ): Promise<"retry" | undefined> | undefined => {
        if (!trials.delete(trialId)) return;
        clearTimeout(timeout);
        if (host.isDestroyed()) return;
        if (!success && !retried && (stop === "loading" || stop === "preparing")) {
          const choice = Promise.withResolvers<"retry" | undefined>();
          retry = (action) => {
            if (!action || host.isDestroyed()) return choice.resolve(undefined);
            retried = true;
            arm();
            void message("testing").catch(() => record("guide-error"));
            choice.resolve(action);
          };
          void message(stop).catch(() => {
            // Losing the guide must not discard the only copy of the new setup.
            retry = undefined;
            choice.resolve(undefined);
            if (host.isDestroyed()) return;
            record("guide-error");
            void message("keep").catch(() => undefined);
          });
          return choice.promise;
        }
        if (success) host.destroy();
        else
          void message(
            stop === "loading" || stop === "preparing" ? "keep" : (stop ?? "failed"),
          ).catch(() => undefined);
      };
      // A slow save may still succeed. Keep the owner callback until a result or window close.
      function arm() {
        // oxlint-disable-next-line effecttsgo/global-timers -- Offer recovery if the renderer disconnects during a trial.
        timeout = setTimeout(() => void message("delayed").catch(() => undefined), 75_000);
        trials.set(trialId, { owner: parent.webContents.id, finish });
      }
      host.once("closed", () => clearTimeout(timeout));
      arm();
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
      await message("unreadable");
    } finally {
      checkingSince = undefined;
    }
  };
  // oxlint-disable-next-line effecttsgo/global-timers -- The native window owns the timer until it closes, outside Effect.
  const timer = setInterval(() => void updateGuide().catch(() => record("guide-error")), 450);
  host.once("closed", () => {
    retry?.(undefined);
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
  const canOpenMessages = () =>
    platform === "darwin" &&
    displayed === "verification" &&
    !writingGuide &&
    !waitingForTrial &&
    !host.isDestroyed() &&
    host.isFocused() &&
    trusted() &&
    !page.isLoadingMainFrame();
  // Open Messages takes focus in the guide. Wait for the window to regain
  // focus before returning the keyboard to HUJI, without touching the field.
  host.on("focus", () => {
    if (!returningFromMessages) return;
    returningFromMessages = false;
    if (displayed !== "verification" || waitingForTrial || !trusted()) return;
    page.focus();
  });
  host.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (host.isDestroyed()) return;
    if (url === "https://scient.invalid/messages" && canOpenMessages()) {
      // Only the local guide can open the system app. No recipient or content.
      returningFromMessages = true;
      const unavailable = () => {
        returningFromMessages = false;
        if (!canOpenMessages()) return;
        const hint = input.hebrew
          ? "לא ניתן לפתוח את ״הודעות״. הקלידו את הקוד מהטלפון או מהמייל."
          : "Can’t open Messages. Type the code from your phone or email.";
        void host.webContents
          .executeJavaScript(`document.querySelector("p").textContent=${JSON.stringify(hint)}`)
          .catch(() => record("guide-error"));
      };
      void Electron.shell.openPath("/System/Applications/Messages.app").then((error) => {
        if (error) unavailable();
      }, unavailable);
      return;
    }
    if (
      url === "https://scient.invalid/retry" &&
      retry &&
      (displayed === "loading" || displayed === "preparing")
    ) {
      const resolve = retry;
      retry = undefined;
      resolve("retry");
      return;
    }
    if (url === "https://scient.invalid/continue" && manualPin) {
      complete(manualPin);
      host.destroy();
    } else if (url === "https://scient.invalid/close") host.destroy();
  });
  try {
    await host.loadURL(
      "data:text/html;charset=utf-8," + encodeURIComponent(guide(!!input.hebrew, copy.details)),
    );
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
