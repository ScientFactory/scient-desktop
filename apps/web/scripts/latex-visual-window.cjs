// A hidden, sandboxed renderer for the local Visual benchmark. The driver
// provides a new user-data directory and navigates only to its loopback page.
const { app, BrowserWindow } = require("electron");
let window;
app.whenReady().then(() => {
  window = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: 1300,
    height: 950,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  // A hidden on-screen window can receive just one frame per second on
  // Windows, even with background throttling disabled.
  window.webContents.setFrameRate(60);
  window.webContents.on("paint", () => {});
  void window.loadURL("about:blank");
});
