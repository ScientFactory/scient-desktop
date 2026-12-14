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

it("only exposes the profile handle and sharing label to Accounts", async () => {
  relay.inventory.mockResolvedValueOnce({
    profiles: [
      { id: other, name: null },
      { id, name: "University", tabs: ["private"], grant: "secret" },
      { id, name: "University" },
      { id: "malformed", name: "Other" },
      { id: "chrome-" + "b".repeat(32), name: "" },
    ],
  });
  expect(await chromeProfiles([], signal)).toEqual([
    { id, name: "University" },
    { id: other, name: null },
  ]);
  expect(relay.inventory).toHaveBeenCalledWith("Scient.profiles");
});

it("rechecks a selection and never opens another profile in its place", async () => {
  relay.inventory.mockResolvedValueOnce({
    profiles: [{ id: "chrome-" + "b".repeat(32), name: null }],
  });
  expect(await openChromeSettings([], id, signal)).toBe(false);
  expect(relay.open).not.toHaveBeenCalled();
  relay.inventory.mockResolvedValueOnce({ profiles: [{ id, name: null }] });
  relay.open.mockResolvedValueOnce({ opened: true });
  expect(await openChromeSettings([], id, signal)).toBe(true);
  expect(relay.open).toHaveBeenCalledExactlyOnceWith("Scient.options", { id });
  expect(relay.close).toHaveBeenCalledOnce();
});
