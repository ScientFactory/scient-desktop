// @effect-diagnostics nodeBuiltinImport:off -- Each enrollment has a unique in-memory browser partition.
import * as NodeCrypto from "node:crypto";
import { AccountId, AccountSetupPage } from "@t3tools/contracts";
import { hasAuthenticatorPeriod } from "@t3tools/shared/scientAuthenticatorExport";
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
})()`;

// The guide and HUJI have separate web contents. The website cannot invoke the guide's
// import button or access the desktop bridge, other profiles or the person's conversations.
const guide = (
  hebrew: boolean,
) => `<!doctype html><html dir="${hebrew ? "rtl" : "ltr"}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>:root{color-scheme:light dark}body{margin:0;padding:12px 18px;font:14px/1.5 system-ui;display:flex;gap:24px;align-items:center}
div{flex:1}a{white-space:nowrap}p{margin:4px 0;opacity:.82}a{color:light-dark(white,#121212);background:light-dark(#135b46,#9ae5c5);padding:9px 14px;border-radius:9px;text-decoration:none;font-weight:550}a:focus-visible{outline-offset:3px}</style>
<div id="wait"><b>${hebrew ? "האוניברסיטה העברית" : "Hebrew University"} · gauth.huji.ac.il</b><p>${hebrew ? "בדקו את הפרטים והשלימו את האימות במסרון." : "Check your details and verify by text message."}</p></div>
<div id="scan" hidden><b>${hebrew ? "הגדרת כניסה אוטומטית" : "Automatic HUJI sign-in"}</b><p>${hebrew ? "שמרו את הקוד האישי. לגיבוי אפשר לסרוק כעת בטלפון. Scient תבדוק את הכניסה לפני השמירה." : "Keep your PIN. Scan now for a phone backup if you like. Scient will test one sign-in before saving."}</p></div>
<a hidden href="https://scient.invalid/import">${hebrew ? "הגדרה ב־Scient" : "Set up in Scient"}</a>`;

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
  let scanPrompted = false;
  const message = async (text: string, button?: string) => {
    if (host.isDestroyed()) return;
    await host.webContents.executeJavaScript(`document.querySelector("#wait").hidden=true;
      document.querySelector("#scan").hidden=false;
      document.querySelector("#scan p").textContent=${JSON.stringify(text)};
      document.querySelector("a").hidden=${!button};
      document.querySelector("a").textContent=${JSON.stringify(button ?? "")};`);
  };
  let importing = false;
  let checking = false;
  let ready = false;
  // HUJI can reveal the QR in place after an SMS, without another navigation.
  // Only a boolean crosses into the guide. Recheck on the actual import too.
  const updateGuide = async () => {
    if (checking || importing || waitingForTrial || !trusted() || page.isLoadingMainFrame()) return;
    checking = true;
    try {
      const visible = (await run(`!!${scanStep}(true)`)) === true;
      if (host.isDestroyed() || visible === ready) return;
      await host.webContents.executeJavaScript(`document.querySelector("#wait").hidden=${visible};
        document.querySelector("#scan").hidden=document.querySelector("a").hidden=${!visible};`);
      ready = visible;
    } finally {
      checking = false;
    }
  };
  // @effect-diagnostics-next-line globalTimers:off -- The native window owns the timer until it closes, outside Effect.
  const timer = setInterval(() => void updateGuide().catch(() => undefined), 450);
  host.once("closed", () => {
    trials.delete(trialId);
    clearInterval(timer);
    if (!page.isDestroyed()) page.close();
    session.webRequest.onBeforeRequest(null);
    void session.clearStorageData().catch(() => undefined);
    complete(null);
  });
  for (const wc of [page, host.webContents]) wc.setWindowOpenHandler(() => ({ action: "deny" }));
  page.on("will-navigate", (event, url) => {
    if (URL.parse(url)?.origin !== origin) event.preventDefault();
  });
  page.on("dom-ready", () => {
    if (trusted()) void run(fillEnrollment(input)).catch(() => undefined);
  });
  const take = async () => {
    if (importing || waitingForTrial || !trusted()) return;
    importing = true;
    try {
      const frame = page.mainFrame;
      const raw = await run(`(()=>{
       const qr=${scanStep}(false);
       if(!qr)return;
       const text=document.body.innerText;
       const pins=Array.from(text.matchAll(/(?:\\bPIN(?: code)?|קוד קבוע|קוד אישי)\\s*[:–-]?\\s*(\\d{4})(?!\\d)/gi),m=>m[1]);
       return {setup:${setupImageScript}(qr),...(pins.length===1?{pin:pins[0]}:{})};
     })()`);
      if (!trusted() || page.mainFrame !== frame || host.isDestroyed()) return;
      const data = capture(raw);
      const [image] = data.setup.images;
      const uri = image && readQr(image);
      if (!uri || !uri.startsWith("otpauth://totp/")) throw Error();
      const needsSample = !hasAuthenticatorPeriod(uri);
      if (needsSample && !scanPrompted) {
        await message(
          input.hebrew
            ? "חסר מידע על תזמון הקוד. סרקו כעת באפליקציית אימות ושמרו את הקוד האישי."
            : "This QR omits the timing. Scan it in your authenticator now and keep your PIN.",
          input.hebrew ? "סרקתי, המשך" : "I’ve scanned it",
        );
        scanPrompted = true;
        return;
      }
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
      const result = { sealed, hasPin: data.pin !== undefined, needsSample };
      if (needsSample || !result.hasPin) {
        complete(result);
        host.destroy();
        return;
      }
      // Let the renderer start the private test while the original page remains
      // available for an optional backup. Never extend HUJI's own expiry.
      await message(
        input.hebrew
          ? "הכניסה נבדקת. עדיין אפשר לסרוק את הקוד לגיבוי."
          : "Testing sign-in… You can still scan the QR for a backup.",
      );
      if (host.isDestroyed()) return;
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
              ? "הכניסה לא אושרה. סרקו לגיבוי לפני סגירת החלון וחזרו ל־Scient."
              : "Sign-in wasn’t confirmed. Scan for a backup if the QR is still visible, then close this window to return to Scient.",
          ).catch(() => undefined);
      };
      // @effect-diagnostics-next-line globalTimers:off -- Recover the native guide if the renderer disconnects during a trial.
      const timeout = setTimeout(() => finish(false), 75000);
      host.once("closed", () => clearTimeout(timeout));
      trials.set(trialId, { owner: parent.webContents.id, finish });
      complete({ ...result, trialId });
    } catch {
      if (!host.isDestroyed())
        await Electron.dialog.showMessageBox(host, {
          message: input.hebrew ? "לא ניתן לקרוא את קוד ה־QR" : "Scient couldn’t read this QR code",
          detail: input.hebrew
            ? "שמרו את הקוד האישי ונסו לייבא תמונה של קוד ה־QR בלבד."
            : "Keep your PIN. Close this window and choose Use existing setup to import a clear image of just the QR.",
        });
    } finally {
      importing = false;
    }
  };
  host.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url === "https://scient.invalid/import") void take().catch(() => undefined);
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
