import { expect, it } from "vite-plus/test";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { CLIENT_NAMES } from "./captureService.js";

it("authorizes exactly Scient's production and development capture clients", () => {
  expect(CLIENT_NAMES).toEqual([
    SCIENT_DESKTOP_IDENTITY.linuxDesktopEntryName.replace(/\.desktop$/, ".SnapShot"),
    SCIENT_DESKTOP_IDENTITY.linuxDevelopmentDesktopEntryName.replace(/\.desktop$/, ".SnapShot"),
  ]);
});
