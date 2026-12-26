import { getLocale, msg } from "gt-i18n";
import { m } from "../../i18n/messages.ts";
import {
  MAC_PERMISSION_SETUP_TITLES,
  type MacPermission,
} from "../../permissions/MacPermission.ts";

import { escapeHtml } from "./guideText.ts";

const reasons = {
  "screen-recording": msg("This lets Scient see windows on your screen."),
  accessibility: msg("This lets Scient read controls, click and type."),
  "full-disk-access": msg("This gives Scient broad access to files, including private app data."),
  camera: msg("This lets Scient use your camera."),
  microphone: msg("This lets Scient use your microphone."),
};

export function macGuideHtml(permission: MacPermission, icon: string) {
  const drag =
    permission === "screen-recording"
      ? msg("Drag Scient into the top list")
      : msg("Drag Scient into the list above");
  const image = `<img src="${escapeHtml(icon)}" alt="" draggable="false">`;
  return `<!doctype html><html lang="${escapeHtml(getLocale())}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(m(MAC_PERMISSION_SETUP_TITLES[permission]))}</title><style>
:root { color-scheme: light dark; --base:#fff; --row:#f2f3f6; --text:#191b20; --sub:#595e66; --line:#0002; --link:#0069da; --ok:#127944; }
@media (prefers-color-scheme:dark) { :root { --base:#26272b; --row:#383940; --text:#f7f8fb; --sub:#c4c6cc; --line:#fff3; --link:#79baff; --ok:#62d69b; } }
* { box-sizing:border-box }
[hidden] { display:none!important }
body { margin:0; color:var(--text); font:14px/1.35 -apple-system,BlinkMacSystemFont,sans-serif; user-select:none; overflow-wrap:anywhere; }
main { position:relative; margin:3px; padding:16px 16px 13px; border:1px solid var(--line); border-radius:19px; background:var(--base); box-shadow:0 1px 3px #0002; -webkit-app-region:drag; }
header { display:flex; align-items:center; gap:14px; padding-inline:14px 21px; font-size:17px; font-weight:650; line-height:1.22; letter-spacing:-.32px; }
header svg { flex:none; color:var(--link) }
button { display:flex; align-items:center; justify-content:center; gap:4px; color:var(--link); font:inherit; font-weight:500; border:0; background:none; border-radius:6px; padding:3px 0; cursor:pointer; -webkit-app-region:no-drag; }
button:hover { text-decoration:underline }
button:focus-visible { outline:1px solid currentColor; outline-offset:1px; }
#close { position:absolute; right:9px; top:9px; width:26px; height:26px; padding:0; color:var(--sub); }
#close:hover { background:var(--row) }
#app { position:relative; gap:10px; width:100%; margin:11px 0 9px; padding:7px 12px 7px 9px; background:var(--row); color:var(--text); border:1px solid var(--line); border-radius:11px; cursor:grab; font-size:16px; font-weight:550; letter-spacing:-.18px; text-decoration:none; }
#app:focus-visible { outline:none; border-color:currentColor }
#app:active { cursor:grabbing }
#app:after { content:""; width:14px; height:21px; margin-left:auto; opacity:.8; background:radial-gradient(circle,var(--sub) 1.3px,transparent 1.6px) 0 0 / 7px 7px; }
#app img,#ghost { display:block; width:36px; height:36px; pointer-events:none; }
#ghost { position:absolute; left:9px; top:7px; opacity:0; filter:drop-shadow(0 3px 4px #0003); }
#ghost svg { position:absolute; right:-5px; bottom:0; }
footer { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:0 2px; font-size:13.5px; color:var(--sub); }
#replay { flex:none; font-size:13px; padding-inline:8px; margin-inline-end:6px; }
#success { display:flex; align-items:center; gap:13px; padding-right:10px; min-height:70px; font-size:16px; font-weight:600 }
#success svg { color:var(--ok); flex:none; }
@media(prefers-reduced-motion:no-preference) {
  #success svg { animation:check .22s ease-out }
  @keyframes check { from { opacity:0; transform:scale(.7) } }
}
@media(prefers-reduced-motion:reduce) { #replay { display:none } }
@media(max-width:420px) {
  main { padding:13px 12px 12px }
  header { font-size:15px; gap:9px; padding-left:12px }
  footer { font-size:13px }
  #replay { margin-inline-end:0 }
}
</style></head><body><main id="panel">
<button id="close" aria-label="${escapeHtml(m(msg("Close permission helper")))}"><svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l10 10M3 13L13 3"/></svg></button>
<section id="guide">
<header><svg aria-hidden="true" width="28" height="30" viewBox="0 0 28 30" fill="none" stroke="currentColor" stroke-width="3.3" stroke-linecap="round" stroke-linejoin="round"><path d="M14 27V3M4 13L14 3L24 13"/></svg><span dir="auto">${escapeHtml(m(drag))}</span></header>
<button id="app" draggable="true" aria-description="${escapeHtml(m(reasons[permission]))}" aria-label="${escapeHtml(m(msg("Drag Scient to System Settings, or click to reveal in Finder")))}">${image}Scient<span id="ghost" aria-hidden="true">${image}<svg width="16" height="19" viewBox="0 0 16 19"><path fill="#15171b" stroke="white" stroke-width="1.5" d="M1 1L2 16L6 12L9 18L12 16L9 11L15 11Z"/></svg></span></button>
<footer><span dir="auto">${escapeHtml(m(msg("Already listed? Turn on the switch next to Scient.")))}</span>
<button id="replay" dir="auto"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v5h5M3.4 7.8a7 7 0 1 1 .35 5"/></svg>${escapeHtml(m(msg("Replay")))}</button></footer></section>
<section id="success" hidden role="status"><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="currentColor"/><path stroke="white" stroke-width="3" fill="none" d="M8 16l5 5 11-11"/></svg>${escapeHtml(m(msg("Access allowed")))}</section>
</main></body></html>`;
}
