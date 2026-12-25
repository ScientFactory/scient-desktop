import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { session, type Certificate, type WebContents } from "electron";

import * as ElectronApp from "../../electron/ElectronApp.ts";
import { TRUST_SERVER_CERTIFICATE_CHANNEL } from "../../ipc/channels.ts";
import { makeIpcMethod } from "../../ipc/DesktopIpc.ts";
import {
  makePinnedCertificateStore,
  type PinnedCertificateStore,
} from "./pinnedCertificateStore.ts";

/** Accepts the certificates app windows registered for their organization network routes. */
export class DesktopPinnedCertificates extends Context.Service<
  DesktopPinnedCertificates,
  Pick<PinnedCertificateStore, "trust">
>()("@t3tools/desktop/scient/pinnedCertificates/DesktopPinnedCertificates") {}

export const layer = Layer.effect(
  DesktopPinnedCertificates,
  Effect.gen(function* () {
    const electronApp = yield* ElectronApp.ElectronApp;
    const store = makePinnedCertificateStore();
    yield* electronApp.on(
      "certificate-error",
      (
        event: Electron.Event,
        contents: WebContents,
        url: string,
        _error: string,
        certificate: Certificate,
        callback: (trusted: boolean) => void,
      ) => {
        // App windows share the default session; the built-in browser's sessions ask the person.
        if (contents.isDestroyed() || contents.session !== session.defaultSession) return;
        // The fingerprint is the whole of the trust, so the reason Chromium refused is not asked.
        if (!store.accepts(url, certificate.fingerprint)) return;
        event.preventDefault();
        callback(true);
      },
    );
    return DesktopPinnedCertificates.of({ trust: store.trust });
  }),
);

export const trustServerCertificate = makeIpcMethod({
  channel: TRUST_SERVER_CERTIFICATE_CHANNEL,
  payload: Schema.Struct({ httpBaseUrl: Schema.String, fingerprint: Schema.String }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.pinnedCertificates.trust")(function* (input) {
    return (yield* DesktopPinnedCertificates).trust(input);
  }),
});
