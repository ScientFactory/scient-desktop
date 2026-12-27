// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- One request of Electron's, outside Effect.
import * as Electron from "electron";
import type * as NodeStream from "node:stream";

import type { Download } from "./store.ts";

/** More than the store's own one or two. */
const MAX_REDIRECTS = 5;

/**
 * Asks without the person's cookies, within `ms` in all. `net.fetch` follows every redirect and
 * doesn't say where it ended; here each is asked about before it is followed.
 */
export const downloadWithin =
  (ms: number): Download =>
  (url, follows) =>
    new Promise((resolve, reject) => {
      const request = Electron.net.request({ url, redirect: "manual", credentials: "omit" });
      let body: NodeStream.Readable | undefined;
      const stop = (cause: Error) => {
        clearTimeout(timer);
        request.abort();
        body?.destroy(cause);
        reject(cause);
      };
      const timer = setTimeout(() => stop(new Error("The Chrome Web Store took too long")), ms);
      let redirects = 0;
      request.on("redirect", (_status, _method, to) => {
        if (++redirects <= MAX_REDIRECTS && follows(to)) request.followRedirect();
        else stop(new Error("The Chrome Web Store sent the request elsewhere"));
      });
      request.on("response", (response) => {
        // Electron's type leaves out that it is a stream.
        body = response as unknown as NodeStream.Readable;
        // Read to its end, or left early: either way nothing more is wanted of the request.
        body.once("close", () => {
          clearTimeout(timer);
          request.abort();
        });
        const { statusCode: status } = response;
        if (status >= 200 && status <= 299) return resolve({ status, body });
        // Its text is not read.
        body.destroy();
        resolve({ status, body: [] });
      });
      request.on("error", stop);
      request.end();
    });
