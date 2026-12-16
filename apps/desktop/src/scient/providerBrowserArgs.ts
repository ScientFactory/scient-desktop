import { parseChromiumProfileMetadata } from "./accounts/profileMetadata.ts";

export function isDefaultChrome(name: string) {
  return /^(?:(?:Google )?Chrome(?:\.app)?|google-chrome(?:-stable)?\.desktop)$/i.test(name);
}

export function signInProfiles(raw: string) {
  return parseChromiumProfileMetadata(raw)
    .filter(({ directory }) => /^(?:Default|Profile [0-9]+)$/.test(directory))
    .map(({ directory, name }) => ({ directory, name }));
}

export function signInChromeArgs(
  url: string,
  directory: string | null,
  profiles: ReturnType<typeof signInProfiles>,
  bounds: { x: number; y: number; width: number; height: number },
) {
  if (directory !== null && !profiles.some((p) => p.directory === directory)) return null;
  const target = URL.parse(url);
  if (!target || target.protocol !== "https:" || target.username || target.password) return null;
  const width = Math.max(360, Math.min(520, bounds.width - 64));
  const height = Math.max(480, Math.min(680, bounds.height - 64));
  const x = Math.round(bounds.x + (bounds.width - width) / 2);
  const y = Math.round(bounds.y + (bounds.height - height) / 2);
  return [
    ...(directory === null ? [] : ["--profile-directory=" + directory]),
    "--new-window",
    "--window-size=" + width + "," + height,
    "--window-position=" + x + "," + y,
    target.href,
  ];
}

// Chrome may hand the URL to a running process with a different PID. Only raise
// an unambiguous Chrome instance while the initiating app is still frontmost.
// AppKit receives no sign-in URL, browser profile, or browser automation commands.
const activateChrome = `
ObjC.import("AppKit");
ObjC.import("unistd");
function run() {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.google.Chrome");
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  if (apps.count === 1 && !front.isNil() && front.processIdentifier === $.getppid()) {
    apps.objectAtIndex(0).activateWithOptions(2);
  }
}`;

export function raiseSignInChrome(platform: string, run: (script: string) => void) {
  if (platform !== "darwin") return;
  try {
    run(activateChrome);
  } catch {
    // The sign-in page is already open. A focus failure must never open a second one.
  }
}
