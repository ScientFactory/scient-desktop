import { serveInkClipboard } from "@scientfactory/ink";

self.addEventListener("connect", (event) => {
  const port = (event as MessageEvent).ports[0];
  if (port) serveInkClipboard(port);
});
