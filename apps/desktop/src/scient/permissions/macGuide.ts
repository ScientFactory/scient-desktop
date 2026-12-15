import { msg } from "gt-i18n";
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
  const screen = permission === "screen-recording";
  const turnOn = screen
    ? msg("Turn on Scient in the top list")
    : msg("Turn on the switch next to Scient");
  const drag = screen
    ? msg("Drag Scient into the top list")
    : msg("Drag Scient into the list above");
  const image = `<img src="${escapeHtml(icon)}" alt="" draggable="false">`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(m(MAC_PERMISSION_SETUP_TITLES[permission]))}</title><style>
:root { color-scheme: light dark; --base:#fff; --row:#f2f3f6; --text:#191b20; --sub:#595e66; --line:#0002; --link:#0065d6; --ok:#127944; }
@media (prefers-color-scheme:dark) { :root { --base:#26272b; --row:#383940; --text:#f7f8fb; --sub:#c4c6cc; --line:#fff3; --link:#79baff; --ok:#62d69b; } }
* { box-sizing:border-box }
[hidden] { display:none!important }
body { margin:0; color:var(--text); font:14px/1.35 -apple-system,BlinkMacSystemFont,sans-serif; user-select:none; overflow-wrap:anywhere; }
main { position:relative; margin:3px; padding:14px 16px; border:1px solid var(--line); border-radius:19px; background:var(--base); box-shadow:0 1px 3px #0002; -webkit-app-region:drag; }
header { font-size:16px; font-weight:650; letter-spacing:-.2px; padding-inline-end:20px; }
button { color:var(--link); font:inherit; font-weight:500; border:0; background:none; border-radius:6px; padding:3px 0; cursor:pointer; -webkit-app-region:no-drag; }
button:hover { text-decoration:underline }
button:focus-visible { outline:1px solid currentColor; outline-offset:1px; }
#close { position:absolute; right:7px; top:6px; width:26px; height:26px; padding:0; font-size:20px; color:var(--sub); }
#close:hover { background:var(--row); text-decoration:none }
#quiet,#success { display:flex; align-items:center; gap:13px; padding-right:10px; }
#quiet img { width:48px; height:48px; }
p { margin:3px 0; color:var(--sub) }
#guide { position:relative; }
#guide header { margin-left:54px; min-height:32px; display:flex; align-items:center; }
#up { position:absolute; left:12px; top:0; color:var(--link); }
#app { position:relative; display:flex; align-items:center; gap:10px; width:100%; margin:9px 0; padding:6px 10px; background:var(--row); color:var(--text); border:1px solid var(--line); border-radius:11px; cursor:grab; font-size:16px; font-weight:550; text-decoration:none; }
#app:active { cursor:grabbing }
#app:after { content:""; width:14px; height:21px; margin-left:auto; background:radial-gradient(circle,var(--sub) 1.4px,transparent 1.6px) 0 0 / 7px 7px; }
#app img,#ghost { width:34px; height:34px; pointer-events:none; }
#ghost { position:absolute; left:10px; top:6px; opacity:0; filter:drop-shadow(0 3px 4px #0003); }
#ghost svg { position:absolute; right:-3px; bottom:-1px; }
footer { display:flex; flex-wrap:wrap; align-items:center; gap:4px 16px; font-size:13px; color:var(--sub); }
footer span { flex:1 0 170px; }
#success { min-height:70px; font-size:16px; font-weight:600 }
#success svg { color:var(--ok); flex:none; }
@media(prefers-reduced-motion:no-preference) {
  #success svg { animation:check .22s ease-out }
  @keyframes check { from { opacity:0; transform:scale(.7) } }
}
@media(prefers-reduced-motion:reduce) { #replay { display:none } }
@media(max-width:375px){main{padding:12px}#quiet{gap:9px}#quiet img{width:34px;height:34px}header{font-size:15px}p{font-size:13px}}
</style></head><body><main id="panel">
<button id="close" aria-label="${escapeHtml(m(msg("Close permission helper")))}">×</button>
<section id="quiet">${image}<div><header dir="auto">${escapeHtml(m(turnOn))}</header>
<p dir="auto">${escapeHtml(m(reasons[permission]))}</p>
<button id="missing" dir="auto" aria-controls="guide">${escapeHtml(m(msg("Can’t find Scient?")))}</button></div></section>
<section id="guide" hidden>
<svg id="up" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 28V4M6 14L16 4L26 14"/></svg>
<header dir="auto">${escapeHtml(m(drag))}</header>
<button id="app" draggable="true" aria-label="${escapeHtml(m(msg("Drag Scient to System Settings, or click to reveal in Finder")))}">${image}Scient<span id="ghost" aria-hidden="true">${image}<svg width="16" height="19" viewBox="0 0 16 19"><path fill="#15171b" stroke="white" stroke-width="1.5" d="M1 1L2 16L6 12L9 18L12 16L9 11L15 11Z"/></svg></span></button>
<footer><span dir="auto">${escapeHtml(m(msg("Or click + in Settings and choose Scient.")))}</span>
<button id="replay" dir="auto">${escapeHtml(m(msg("Replay")))}</button>
<button id="back" dir="auto">${escapeHtml(m(msg("Back")))}</button></footer></section>
<section id="success" hidden role="status"><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="currentColor"/><path stroke="white" stroke-width="3" fill="none" d="M8 16l5 5 11-11"/></svg>${escapeHtml(m(msg("Access allowed")))}</section>
</main></body></html>`;
}
