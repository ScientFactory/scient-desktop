import type { OrganizationNetworkStatus } from "@t3tools/contracts/scient/organizationNetwork";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { describe, expect, it } from "vite-plus/test";

import {
  pairingShareOptions,
  resolveAdvertisedEndpointPairingUrl,
  selectPairingEndpoint,
  selectPairingShareOption,
} from "./environmentAccess.ts";
import {
  isOrganizationNetworkEndpoint,
  organizationNetworkEndpoints,
  withOrganizationNetworkEndpoints,
} from "./scientOrganizationNetwork.ts";

const FINGERPRINT = "ab".repeat(32);
const HOSTED_APP = "https://app.example.com";
const listening: OrganizationNetworkStatus = {
  state: "listening",
  port: 3443,
  certificateFingerprint: FINGERPRINT,
  addresses: ["192.0.2.10", "10.8.0.4"],
};
const lan = createAdvertisedEndpoint({
  id: "lan:192.168.1.20",
  label: "Local network",
  provider: { id: "core", label: "core", kind: "core", isAddon: false },
  httpBaseUrl: "http://192.168.1.20:3773",
  reachability: "lan",
  source: "server",
});

describe("organizationNetworkEndpoints", () => {
  it("lists one address per interface while the listener is up", () => {
    const endpoints = organizationNetworkEndpoints(listening);

    expect(endpoints.map((endpoint) => endpoint.httpBaseUrl)).toEqual([
      "https://192.0.2.10:3443/",
      "https://10.8.0.4:3443/",
    ]);
    expect(endpoints.every(isOrganizationNetworkEndpoint)).toBe(true);
    expect(endpoints[0]).toMatchObject({
      label: "Organization network",
      certificateFingerprint: FINGERPRINT,
      wsBaseUrl: "wss://192.0.2.10:3443/",
    });
  });

  it("lists nothing for a listener that is not up", () => {
    expect(organizationNetworkEndpoints(null)).toEqual([]);
    expect(
      organizationNetworkEndpoints({ state: "off", port: 3443, addresses: ["192.0.2.10"] }),
    ).toEqual([]);
    expect(
      organizationNetworkEndpoints({
        state: "failed",
        port: 3443,
        addresses: ["192.0.2.10"],
        message: "Port 3443 is already in use on this computer.",
      }),
    ).toEqual([]);
  });
});

describe("pairing links for the organization network", () => {
  const [endpoint] = organizationNetworkEndpoints(listening);

  it("go to the address itself and name its certificate beside the code", () => {
    const url = new URL(resolveAdvertisedEndpointPairingUrl(endpoint!, "PAIRCODE", HOSTED_APP));

    expect(url.origin).toBe("https://192.0.2.10:3443");
    expect(url.pathname).toBe("/pair");
    // Both ride in the fragment, which no request carries.
    expect(url.search).toBe("");
    expect(new URLSearchParams(url.hash.slice(1))).toEqual(
      new URLSearchParams({ token: "PAIRCODE", cert: FINGERPRINT }),
    );
  });

  it("have no QR code, since only the desktop app can use them", () => {
    const [option] = pairingShareOptions({
      endpoints: [endpoint!],
      credential: "PAIRCODE",
      hostedAppUrl: HOSTED_APP,
    });

    expect(option).toMatchObject({
      label: "Organization network",
      qrShareable: false,
      detail: "192.0.2.10, for the Scient desktop app on your organization's network or VPN",
    });
  });
});

describe("withOrganizationNetworkEndpoints", () => {
  it("keeps the other addresses first, so they stay the default", () => {
    const endpoints = withOrganizationNetworkEndpoints([lan], listening);
    const options = pairingShareOptions({
      endpoints,
      credential: "PAIRCODE",
      hostedAppUrl: HOSTED_APP,
    });

    expect(endpoints).toHaveLength(3);
    expect(selectPairingEndpoint(endpoints)).toBe(lan);
    expect(selectPairingShareOption(options, null, null)?.id).toBe(lan.id);
  });

  it("is the default when it is the only way in", () => {
    const endpoints = withOrganizationNetworkEndpoints([], listening);

    expect(selectPairingEndpoint(endpoints)?.httpBaseUrl).toBe("https://192.0.2.10:3443/");
  });

  it("replaces a listed copy of its own address, which names no certificate", () => {
    const copy = { ...lan, id: "connected", httpBaseUrl: "https://192.0.2.10:3443/" };

    const endpoints = withOrganizationNetworkEndpoints([copy, lan], listening);

    expect(endpoints.map((endpoint) => endpoint.id)).toEqual([
      lan.id,
      "organization-network:192.0.2.10",
      "organization-network:10.8.0.4",
    ]);
  });

  it("changes nothing while the listener is not up", () => {
    const endpoints = [lan];

    expect(withOrganizationNetworkEndpoints(endpoints, null)).toBe(endpoints);
    expect(
      withOrganizationNetworkEndpoints([], null, undefined, "http://192.168.1.20:3773"),
    ).toEqual([]);
  });

  it("keeps the address a browser was served from as the first choice", () => {
    const endpoints = withOrganizationNetworkEndpoints(
      [],
      listening,
      undefined,
      "http://192.168.1.20:3773",
    );

    expect(endpoints).toHaveLength(3);
    expect(
      resolveAdvertisedEndpointPairingUrl(
        selectPairingEndpoint(endpoints)!,
        "PAIRCODE",
        HOSTED_APP,
      ),
    ).toBe("http://192.168.1.20:3773/pair#token=PAIRCODE");
  });

  it("does not offer an address that names the other device itself", () => {
    for (const servedFrom of ["http://localhost:3773", "http://127.0.0.1:3773", "t3code://app"]) {
      const endpoints = withOrganizationNetworkEndpoints([], listening, undefined, servedFrom);

      expect(endpoints.every(isOrganizationNetworkEndpoint)).toBe(true);
    }
  });
});
