// An Electron guest can accept fills while its viewport is still 0 x 0. A DOM mock
// cannot establish whether a real mouse press reaches a never-presented tab.
import * as NodeAssert from "node:assert/strict";
import * as NodeModule from "node:module";
import { relaunchUnderElectron, withTimeout } from "./electron-smoke-harness.mjs";

const stateEnv = "SCIENT_HIDDEN_PREVIEW_SMOKE_STATE";
if (!process.versions.electron) {
  relaunchUnderElectron({
    scriptUrl: import.meta.url,
    stateEnv,
    tempPrefix: "scient-hidden-preview-",
    timeoutMs: 60_000,
  });
}

const { app, BrowserWindow, webContents } = NodeModule.createRequire(import.meta.url)("electron");

async function run() {
  const state = process.env[stateEnv];
  NodeAssert.ok(state);
  app.setPath("userData", state);
  app.dock?.hide();
  await app.whenReady();
  const { updatePreviewSurface, disposePreviewSurface } =
    await import("../src/scient/multiWindow/nativePreview.ts");
  // On a slow computer the host can still be busy after its guest attaches, before it has sent
  // the guest a size. Keep it busy right after it starts the page, so every run covers that.
  app.on("web-contents-created", (_event, contents) => {
    const execute = contents.executeJavaScript.bind(contents);
    contents.executeJavaScript = (code) => {
      const result = execute(code);
      if (code.includes("page.src=")) {
        void execute("{ const t = performance.now(); while (performance.now() - t < 400); }");
      }
      return result;
    };
  });
  const host = new BrowserWindow({ show: false });
  const id = { lease: "fixture", tabId: "hidden" };
  try {
    await host.loadURL("about:blank");
    const layout = {
      visible: false,
      drawing: false,
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 360,
      height: 240,
      scale: 0.5,
      pageWidth: 720,
      pageHeight: 480,
    };
    const guestId = await updatePreviewSurface(host, {
      ...id,
      action: "mount",
      partition: "test-hidden",
      src: "about:blank",
      layout,
    });
    const guest = webContents.fromId(guestId);
    NodeAssert.ok(guest);
    await updatePreviewSurface(host, { ...id, action: "layout", layout });
    await guest.loadURL(
      "data:text/html," +
        encodeURIComponent(
          '<!doctype html><form><input><input type="password"><button>Enter</button></form>',
        ),
    );
    const point = await guest.executeJavaScript(`(() => {
      const form = document.querySelector("form");
      form.onsubmit = event => { event.preventDefault(); document.title += "sent"; };
      for (const input of form.querySelectorAll("input")) {
        input.focus();
        input.value = "fixture";
      }
      const button = form.querySelector("button");
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { width: innerWidth, height: innerHeight, hit: document.elementFromPoint(x, y) === button, x, y };
    })()`);
    const size = [point.width, point.height];
    if (size[0] !== layout.pageWidth) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const later = await guest.executeJavaScript("innerWidth + ' x ' + innerHeight");
      console.error(`Hidden preview was ${size.join(" x ")}, and ${later} two seconds later`);
    }
    NodeAssert.deepEqual(size, [layout.pageWidth, layout.pageHeight]);
    NodeAssert.ok(point.hit);
    guest.debugger.attach();
    for (const type of ["mousePressed", "mouseReleased"]) {
      await guest.debugger.sendCommand("Input.dispatchMouseEvent", {
        type,
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
      });
    }
    NodeAssert.equal(await guest.executeJavaScript("document.title"), "sent");
    await updatePreviewSurface(host, {
      ...id,
      action: "layout",
      layout: { ...layout, pageWidth: 900, pageHeight: 600 },
    });
    // The new size crosses two renderers, so wait for it rather than reading it once.
    await guest.executeJavaScript(`new Promise((resolve) => {
      const check = () => innerWidth === 900 && innerHeight === 600 ? resolve() : setTimeout(check, 10);
      check();
    })`);
    NodeAssert.equal(host.contentView.children[0].getVisible(), false);
    console.log("[scient-hidden-preview-smoke] passed");
  } finally {
    disposePreviewSurface(id.tabId);
    host.destroy();
  }
}

void withTimeout(run(), 30_000, () => "Hidden preview timed out").then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
