import * as NodeEvents from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { linuxSettingsCommand, mediaAccess, openMediaSettings } from "./mediaSettings.ts";

class Panel extends NodeEvents.EventEmitter {
  webContents = Object.assign(new NodeEvents.EventEmitter(), { setWindowOpenHandler: vi.fn() });
  setMenu = vi.fn();
  loadURL = vi.fn(async (_url: string) => undefined);
  visible = false;
  destroyed = false;
  isVisible = () => this.visible;
  isDestroyed = () => this.destroyed;
  showInactive = () => {
    this.visible = true;
  };
  destroy = () => {
    this.destroyed = true;
    this.emit("closed");
  };
  close = this.destroy;
}

const mocks = vi.hoisted(() => ({
  panels: [] as Panel[],
  open: vi.fn(async (_uri: string) => undefined),
  read: vi.fn(() => "granted"),
  ask: vi.fn(async (_device: string) => true),
}));
vi.mock("electron", () => ({
  BrowserWindow: function BrowserWindow() {
    const panel = new Panel();
    mocks.panels.push(panel);
    return panel;
  },
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }),
  },
  shell: { openExternal: mocks.open },
  systemPreferences: { getMediaAccessStatus: mocks.read, askForMediaAccess: mocks.ask },
}));

afterEach(() => {
  for (const panel of mocks.panels.splice(0)) if (!panel.destroyed) panel.destroy();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("opens only the requested Windows device page and never treats unavailable status as permission", async () => {
  vi.useFakeTimers();
  await openMediaSettings("win32", "camera", null);
  const camera = mocks.panels[0]!;
  expect(camera.visible).toBe(true);
  const html = decodeURIComponent(camera.loadURL.mock.calls[0]![0]);
  expect(html).toContain("Let desktop apps access your camera");
  expect(html).not.toContain("Let apps access your camera");
  vi.advanceTimersByTime(181_000);
  expect(camera.destroyed).toBe(false);
  await openMediaSettings("win32", "microphone", null);
  expect(mocks.open.mock.calls).toEqual([
    ["ms-settings:privacy-webcam"],
    ["ms-settings:privacy-microphone"],
  ]);
  expect(camera.destroyed).toBe(true);
  const microphone = mocks.panels[1]!;
  expect(microphone.visible).toBe(true);
  microphone.webContents.emit("before-input-event", {}, { key: "Escape" });
  expect(microphone.destroyed).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.read.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
  expect(mediaAccess("darwin", "camera")).toBe("unknown");
  expect(mediaAccess("win32", "camera")).toBe("unknown");
  expect(mediaAccess("linux", "camera")).toBe("unknown");
});

it("requests a new Mac device only on setup and skips Settings after native approval", async () => {
  mocks.open.mockClear();
  mocks.read.mockReturnValueOnce("not-determined");
  expect(await openMediaSettings("darwin", "camera", null)).toBe(true);
  expect(mocks.ask.mock.calls).toEqual([["camera"]]);
  expect(mocks.open).not.toHaveBeenCalled();
  mocks.read.mockReturnValueOnce("denied");
  await openMediaSettings("darwin", "microphone", null);
  expect(mocks.ask).toHaveBeenCalledTimes(1);
  expect(mocks.open).toHaveBeenCalledWith(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  );
});

it("selects a fixed Linux launcher and never runs a desktop name as a command", () => {
  expect(linuxSettingsCommand("ubuntu:GNOME", "microphone")).toEqual([
    "gnome-control-center",
    "sound",
  ]);
  expect(linuxSettingsCommand("KDE", "microphone")).toEqual(["systemsettings", "kcm_pulseaudio"]);
  expect(linuxSettingsCommand("other", "microphone")).toEqual(["pavucontrol"]);
  expect(linuxSettingsCommand("other", "camera")).toBeNull();
});

it("keeps Mac help through prompt focus changes until access is confirmed", async () => {
  vi.useFakeTimers();
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    getBounds: () => ({}),
  });
  mocks.read.mockReturnValueOnce("not-determined").mockReturnValueOnce("denied");
  mocks.ask.mockResolvedValueOnce(false);
  await openMediaSettings("darwin", "camera", owner as unknown as BrowserWindow);
  const panel = mocks.panels[0]!;
  owner.emit("focus");
  vi.advanceTimersByTime(1200);
  expect(panel.visible).toBe(true);
  expect(panel.destroyed).toBe(false);
  vi.advanceTimersByTime(1200);
  expect(panel.destroyed).toBe(true);
  expect(owner.listenerCount("closed")).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
