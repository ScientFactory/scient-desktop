// One connection per Visual window, independent of which document is mounted.
// A blocked or unsupported worker leaves Ink's live-window transfer available.
let worker: SharedWorker | null | undefined;
export function inkClipboardPort() {
  if (worker === undefined) {
    try {
      worker = new SharedWorker(new URL("./inkClipboard.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onerror = (event) => {
        event.preventDefault();
        worker = null;
      };
    } catch {
      worker = null;
    }
  }
  return worker?.port;
}
