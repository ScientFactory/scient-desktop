// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Native settings launch and a bounded check while the guide is open.
import * as NodeChildProcess from "node:child_process";
import * as Electron from "electron";
import { msg } from "gt-i18n";
import { m } from "../../i18n/messages.ts";
import { MAC_PERMISSION_SETTINGS_URLS } from "../../permissions/MacPermission.ts";

import { escapeHtml } from "./guideText.ts";

export type MediaDevice = "microphone" | "camera";

export function mediaAccess(platform: NodeJS.Platform, device: MediaDevice) {
  if (platform !== "darwin" && platform !== "win32") return "unknown";
  try {
    return Electron.systemPreferences.getMediaAccessStatus(device);
  } catch {
    return "unknown";
  }
}

export function linuxSettingsCommand(desktop: string, device: MediaDevice) {
  const names = desktop.toLowerCase().split(":");
  if (names.includes("gnome"))
    return ["gnome-control-center", device === "microphone" ? "sound" : "privacy"] as const;
  if (names.includes("kde"))
    return device === "microphone"
      ? (["systemsettings", "kcm_pulseaudio"] as const)
      : (["systemsettings"] as const);
  return device === "microphone" ? (["pavucontrol"] as const) : null;
}

async function launch(platform: NodeJS.Platform, device: MediaDevice, desktop: string) {
  if (platform === "linux") {
    const command = linuxSettingsCommand(desktop, device);
    if (!command) return false;
    const [file, ...args] = command;
    return new Promise<boolean>((resolve) => {
      const child = NodeChildProcess.spawn(file, args, { stdio: "ignore", detached: true });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    });
  }
  const uri =
    platform === "darwin"
      ? MAC_PERMISSION_SETTINGS_URLS[device]
      : device === "camera"
        ? "ms-settings:privacy-webcam"
        : "ms-settings:privacy-microphone";
  await Electron.shell.openExternal(uri);
  return true;
}

function mediaInstructions(platform: NodeJS.Platform, device: MediaDevice, desktop: string) {
  const camera = device === "camera";
  if (platform === "win32")
    return {
      title: camera
        ? msg("Allow camera access for desktop apps")
        : msg("Allow microphone access for desktop apps"),
      why: msg("Windows applies this setting to all desktop apps."),
      steps: camera
        ? [
            msg("Turn on “Camera access”."),
            msg("Turn on “Let apps access your camera”."),
            msg("Turn on “Let desktop apps access your camera”."),
          ]
        : [
            msg("Turn on “Microphone access”."),
            msg("Turn on “Let apps access your microphone”."),
            msg("Turn on “Let desktop apps access your microphone”."),
          ],
      help: msg(
        "Scroll down to find the desktop apps switch. If the controls are locked, ask your administrator. Return to Scient and try again.",
      ),
    };
  if (platform === "darwin")
    return {
      title: camera ? msg("Turn on Scient in Camera") : msg("Turn on Scient in Microphone"),
      why: camera
        ? msg("This lets sites you approve use the camera.")
        : msg("This lets Scient use the microphone for dictation, recordings and calls."),
      steps: [],
      help: msg(
        "Try using the feature in Scient first, then return to Privacy & Security. Restart Scient if macOS asks.",
      ),
    };
  const launcher = linuxSettingsCommand(desktop, device)?.[0];
  return {
    title: camera
      ? msg("Check camera access")
      : launcher === "pavucontrol"
        ? msg("Open Input Devices")
        : msg("Choose your microphone in Sound"),
    why: camera
      ? launcher === "gnome-control-center"
        ? msg("In Privacy, check camera access. Make sure the camera’s privacy shutter is open.")
        : msg("Check the camera’s privacy switch and any camera controls on your desktop.")
      : msg("Select the input you want and unmute it. Speak to check the input level."),
    steps: [],
    help: msg(
      "Check your desktop’s privacy controls and any permissions for the app package. Return to Scient and try again. Your desktop may ask for access.",
    ),
  };
}

function guideHtml(platform: NodeJS.Platform, device: MediaDevice, desktop: string) {
  const { title, why, steps, help } = mediaInstructions(platform, device, desktop);
  const items = steps.map((step) => `<li dir="auto">${escapeHtml(m(step))}</li>`).join("");
  const symbol =
    device === "camera"
      ? '<rect x="2" y="6" width="14" height="12" rx="3"/><path d="m16 10 6-3v10l-6-3"/>'
      : '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>';
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
:root{color-scheme:light dark;font:14px/1.4 system-ui,sans-serif;--link:#0665ce;--sub:#555e69;--wash:#e8f2ff}
@media(prefers-color-scheme:dark){:root{--link:#86beff;--sub:#c3c8cf;--wash:#243951}}
body{margin:16px 18px;overflow-wrap:anywhere;background:Canvas;color:CanvasText}
header{display:flex;gap:12px;align-items:flex-start}
svg{border-radius:12px;padding:9px;background:var(--wash);color:var(--link);flex:none}
h1{font-size:16px;line-height:1.25;letter-spacing:-.2px;font-weight:650;margin:0}
p{margin:5px 0 0;color:var(--sub);font-size:13px}
ol{margin:14px 0 0;padding-inline-start:1.5em}
li{padding-inline-start:3px;margin-top:6px}
li::marker{font-weight:600;color:var(--link)}
li:last-child{font-weight:600}
details{margin-top:12px}
summary{font-weight:550;font-size:13px;cursor:pointer;color:var(--link)}
summary:focus-visible{outline:1px solid currentColor;outline-offset:3px}
</style>
<header><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${symbol}</svg>
<div><h1 dir="auto">${escapeHtml(m(title))}</h1><p dir="auto">${escapeHtml(m(why))}</p></div></header>
${items ? `<ol dir="auto">${items}</ol>` : ""}
<details><summary dir="auto">${escapeHtml(m(platform === "darwin" ? msg("Can’t find Scient?") : msg("Still having trouble?")))}</summary><p dir="auto">${escapeHtml(m(help))}</p></details>`;
}

// A regular, movable window with the OS close button. It never requests a media stream.
let current: Electron.BrowserWindow | undefined;
async function guide(
  platform: NodeJS.Platform,
  device: MediaDevice,
  owner: Electron.BrowserWindow | null,
  alreadyGranted: boolean,
  desktop: string,
) {
  current?.destroy();
  if (owner?.isDestroyed() || (platform === "darwin" && alreadyGranted)) return;
  const area = (
    owner
      ? Electron.screen.getDisplayMatching(owner.getBounds())
      : Electron.screen.getPrimaryDisplay()
  ).workArea;
  const width = Math.min(area.width, 428);
  const height = Math.min(area.height, platform === "win32" ? 236 : 144);
  const panel = new Electron.BrowserWindow({
    title:
      device === "camera" ? m(msg("Scient · Camera access")) : m(msg("Scient · Microphone access")),
    width,
    height,
    useContentSize: true,
    x: area.x + Math.max(0, area.width - width - 16),
    y: area.y + Math.max(0, area.height - height - 64),
    show: false,
    alwaysOnTop: true,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    webPreferences: {
      enablePreferredSizeMode: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  current = panel;
  panel.setMenu(null);
  panel.webContents.on("preferred-size-changed", (_, size) => {
    if (panel.isDestroyed()) return;
    const bounds = panel.getBounds();
    const frame = bounds.height - panel.getContentBounds().height;
    const display = Electron.screen.getDisplayMatching(bounds).workArea;
    const next = Math.min(display.height, Math.max(118, size.height) + frame);
    if (next === bounds.height) return;
    const y = Math.max(display.y, bounds.y + bounds.height - next);
    panel.setBounds({ ...bounds, y, height: next });
  });
  panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  panel.webContents.on("will-navigate", (event) => event.preventDefault());
  panel.webContents.on("before-input-event", (_event, input) => {
    if (input.key === "Escape") panel.close();
  });
  const close = () => {
    if (!panel.isDestroyed()) panel.destroy();
  };
  // A Windows device grant alone cannot confirm the separate desktop-app switch.
  // Keep all steps visible until the person closes the guide or returns to Scient.
  const timer =
    platform !== "darwin"
      ? undefined
      : setInterval(() => {
          if (mediaAccess(platform, device) === "granted") close();
        }, 1200);
  const expiry = setInterval(() => {
    if (!panel.isVisible()) close();
  }, 180_000);
  owner?.once("closed", close);
  owner?.once("focus", close);
  panel.once("closed", () => {
    clearInterval(timer);
    clearInterval(expiry);
    owner?.removeListener("closed", close);
    owner?.removeListener("focus", close);
    if (current === panel) current = undefined;
  });
  await panel
    .loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(guideHtml(platform, device, desktop))}`,
    )
    .catch(close);
  if (!panel.isDestroyed()) panel.showInactive();
}

export async function openMediaSettings(
  platform: NodeJS.Platform,
  device: MediaDevice,
  owner: Electron.BrowserWindow | null,
  desktop = "",
) {
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return false;
  const initial = mediaAccess(platform, device);
  // macOS only lists an app after its first request. Only a user action reaches this path.
  if (platform === "darwin" && initial === "not-determined") {
    const granted = await Electron.systemPreferences.askForMediaAccess(device).catch(() => false);
    if (granted) return true;
    if (owner?.isDestroyed()) return false;
  }
  const opened = await launch(platform, device, desktop).catch(() => false);
  if (opened)
    await guide(platform, device, owner, initial === "granted", desktop).catch(() => undefined);
  return opened;
}
