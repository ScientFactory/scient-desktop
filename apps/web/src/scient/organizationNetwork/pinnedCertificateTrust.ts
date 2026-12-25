import { PinnedCertificateTrust } from "@t3tools/client-runtime/scient-pinned-certificate";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

// A failed call is left alone: the connection then fails on the certificate and says so.
const notTrusted = () => false;

/** Only the desktop app can accept a certificate by its fingerprint; a browser cannot be told to. */
export const layerPinnedCertificateTrust = Layer.sync(PinnedCertificateTrust, () => {
  const trust =
    typeof window === "undefined" ? undefined : window.desktopBridge?.trustServerCertificate;
  return trust === undefined
    ? null
    : (certificate) =>
        Effect.promise(() => trust(certificate).catch(notTrusted)).pipe(Effect.asVoid);
});
