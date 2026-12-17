import { expect, it, vi } from "vite-plus/test";

import { MAC_PERMISSION_HELPER_CHANNEL } from "../../ipc/channels.ts";
import { macGuideHtml } from "./macGuide.ts";

const ipc = vi.hoisted(() => ({ on: vi.fn(), send: vi.fn() }));
vi.mock("electron", () => ({ ipcRenderer: ipc }));

it.each(["accessibility", "full-disk-access", "screen-recording"] as const)(
  "offers a draggable app immediately for %s",
  (permission) => {
    const page = new DOMParser().parseFromString(macGuideHtml(permission, ""), "text/html");
    const app = page.querySelector<HTMLButtonElement>("#app")!;
    expect(app.getAttribute("draggable")).toBe("true");
    expect(app.closest("[hidden]")).toBeNull();
    expect(page.querySelector("header")?.textContent).toBe(
      permission === "screen-recording"
        ? "Drag Scient into the top list"
        : "Drag Scient into the list above",
    );
    expect(page.querySelector("footer")?.textContent).toContain(
      "Turn on the switch next to Scient",
    );
  },
);

it("plays twice on show, stops on interaction and only starts a native drag for the user", async () => {
  document.body.innerHTML = macGuideHtml("accessibility", "");
  const reduced = { matches: false, addEventListener: vi.fn() };
  vi.stubGlobal("matchMedia", () => reduced);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null as (() => void) | null }));
  const app = document.getElementById("app")!;
  const replay = document.getElementById("replay")!;
  Object.assign(document.getElementById("ghost")!, { animate });
  await import("../../mac-permission-preload.ts");
  window.dispatchEvent(new Event("DOMContentLoaded"));
  const notify = ipc.on.mock.calls.find(
    ([channel]) => channel === MAC_PERMISSION_HELPER_CHANNEL,
  )![1];
  expect(animate).not.toHaveBeenCalled();
  notify({}, "shown");
  expect(animate).toHaveBeenCalledTimes(1);
  animate.mock.results[0]!.value.onfinish();
  expect(animate).toHaveBeenCalledTimes(2);
  expect(animate.mock.results[1]!.value.onfinish).toBeNull();
  replay.click();
  animate.mock.results[2]!.value.onfinish();
  expect(animate).toHaveBeenCalledTimes(4);
  const replayMotion = animate.mock.results[3]!.value;
  app.dispatchEvent(new Event("pointerdown"));
  expect(replayMotion.cancel).toHaveBeenCalledOnce();
  expect(replayMotion.onfinish).toBeNull();
  expect(ipc.send).not.toHaveBeenCalled();
  app.dispatchEvent(new Event("dragstart"));
  expect(ipc.send).toHaveBeenCalledWith(MAC_PERMISSION_HELPER_CHANNEL, "drag");
  reduced.matches = true;
  replay.click();
  expect(animate).toHaveBeenCalledTimes(4);
  reduced.matches = false;
  replay.click();
  const pending = animate.mock.results[4]!.value;
  notify({}, "granted");
  expect(pending.cancel).toHaveBeenCalledOnce();
  expect(pending.onfinish).toBeNull();
  expect(document.getElementById("guide")!.hidden).toBe(true);
  expect(document.getElementById("success")!.hidden).toBe(false);
  vi.unstubAllGlobals();
});
