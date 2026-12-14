import { expect, it, vi } from "vite-plus/test";
import { chromeProfiles, openChromeSettings } from "./chromeProfiles.ts";

const relay = vi.hoisted(() => ({
  inventory: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
}));
vi.mock("@t3tools/shared/scientChromeRelay", () => ({
  queryChromeRelays: (
    _signal: AbortSignal,
    _directories: string[],
    query: (connection: { call: typeof relay.inventory }, port: number) => Promise<unknown[]>,
  ) => query({ call: relay.inventory }, 2345),
  ChromeConnection: class {
    call = relay.open;
    close = relay.close;
  },
}));

const id = "chrome-" + "a".repeat(32);
const other = "chrome-" + "b".repeat(32);
const signal = new AbortController().signal;

it("exposes only validated handles and a label, with a stable id only for shared profiles", async () => {
  relay.inventory.mockResolvedValueOnce({
    profiles: [
      { id: other, name: null, profileId: id },
      { id, name: "University", profileId: other, tabs: ["private"], grant: "secret" },
      { id, name: "University", profileId: other },
      { id: "malformed", name: "Other" },
      { id: "chrome-" + "c".repeat(32), name: "Other", profileId: "chrome-" + "A".repeat(32) },
      { id: "chrome-" + "b".repeat(32), name: "" },
    ],
  });
  expect(await chromeProfiles([], signal)).toEqual([
    { id, name: "University", profileId: other },
    { id: other, name: null },
  ]);
  expect(relay.inventory).toHaveBeenCalledWith("Scient.profiles");
});

it("rechecks a selection and never opens another profile in its place", async () => {
  relay.inventory.mockResolvedValueOnce({
    profiles: [{ id: other, profileId: id, name: "Lab" }],
  });
  expect(await openChromeSettings([], id, signal)).toBe(false);
  expect(relay.open).not.toHaveBeenCalled();
  relay.inventory.mockResolvedValueOnce({ profiles: [{ id, name: null }] });
  relay.open.mockResolvedValueOnce({ opened: true });
  expect(await openChromeSettings([], id, signal)).toBe(true);
  expect(relay.open).toHaveBeenCalledExactlyOnceWith("Scient.options", { id });
  expect(relay.close).toHaveBeenCalledOnce();
});
