import { PRIMARY_PASTE_DISABLED_ARGUMENT } from "./preview/GuestProtocol.ts";
import "./preview/PickPreload.ts";

// Electron hands webPreferences.additionalArguments to sandboxed preloads in process.argv.
if (process.argv.includes(PRIMARY_PASTE_DISABLED_ARGUMENT)) {
  // Same guard as the app preload: Blink pastes PRIMARY on an uncancelled middle mouseup.
  window.addEventListener(
    "mouseup",
    (event) => {
      if (event.button === 1) event.preventDefault();
    },
    true,
  );
}

// SCIENT-FORK:START — Scient Accounts: capture submitted sign-ins from preview guests.
import { ipcRenderer } from "electron";
import { installSignInCapture } from "./scient/accounts/capture.ts";
import { installLoginFormDetection } from "./scient/accounts/autofill.ts";
import { CAPTURE, CAPTURE_ALLOWED, LOGIN_FORM_REPORT } from "./scient/accounts/protocol.ts";
installSignInCapture(
  () => ipcRenderer.sendSync(CAPTURE_ALLOWED) === true,
  (capture) => ipcRenderer.send(CAPTURE, capture),
);
installLoginFormDetection(
  () => ipcRenderer.sendSync(CAPTURE_ALLOWED) === true,
  (form) => ipcRenderer.send(LOGIN_FORM_REPORT, form),
);
// SCIENT-FORK:END

// SCIENT-FORK:START — Scient Browser: a trackpad pinch zooms the preview tab.
import { PINCH_ZOOM_CHANNEL, reportPinchWheel } from "./scient/browser/pinchZoom.ts";
reportPinchWheel(window, (deltaY) => ipcRenderer.send(PINCH_ZOOM_CHANNEL, deltaY));
// SCIENT-FORK:END

// SCIENT-FORK:START — Only field descriptions leave the page. Suggestions stay in the host.
import { installDetailFields } from "./scient/accounts/detailFields.ts";
import { installCodeBoxWatch } from "./scient/accounts/codeBox.ts";
import {
  CODE_BOX,
  DETAIL_FOCUS,
  INSERT_DETAIL,
  DETAIL_RESULT,
  WATCH_CODE_BOX,
} from "./scient/accounts/protocol.ts";
if (window.top === window) {
  const insert = installDetailFields((message) => ipcRenderer.send(DETAIL_FOCUS, message));
  ipcRenderer.on(INSERT_DETAIL, (_event, token: string, value: string) => {
    const done = (status: string) => ipcRenderer.send(DETAIL_RESULT, token, status);
    void insert(token, value).then(done, () => done("unknown"));
  });
  const watchCodeBox = installCodeBoxWatch((box) => ipcRenderer.send(CODE_BOX, box));
  ipcRenderer.on(WATCH_CODE_BOX, (_event, watch: unknown) => watchCodeBox(watch === true));
}
// SCIENT-FORK:END
