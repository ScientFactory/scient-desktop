import { expect, it, vi } from "vite-plus/test";
import { linuxSettingsCommand, mediaAccess, openMediaSettings } from "./mediaSettings.ts";

const mocks = vi.hoisted(() => ({
  open: vi.fn(async (_uri: string) => undefined),
  read: vi.fn(() => "granted"),
  ask: vi.fn(async (_device: string) => true),
}));
vi.mock("electron", () => ({
  shell: { openExternal: mocks.open },
  systemPreferences: { getMediaAccessStatus: mocks.read, askForMediaAccess: mocks.ask },
}));

it("opens only the requested Windows device page and never treats unavailable status as permission", async () => {
  await openMediaSettings("win32", "camera", null);
  await openMediaSettings("win32", "microphone", null);
  expect(mocks.open.mock.calls).toEqual([
    ["ms-settings:privacy-webcam"],
    ["ms-settings:privacy-microphone"],
  ]);
  mocks.read.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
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
