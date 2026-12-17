import { expect, it } from "vite-plus/test";
import { hasMacPermissionBundle } from "./MacPermissions.ts";

it("offers the signed candidate bundle without suggesting access for generic Electron", () => {
  const candidate = {
    platform: "darwin",
    isPackaged: false,
    safetyEnvelopeEnabled: true,
    appUserModelId: "com.scientfactory.scient.next.dev.example",
    resourcesPath: "/app/.electron-runtime/Scient (Dev) · example.app/Contents/Resources",
  } as const;
  expect(hasMacPermissionBundle(candidate)).toBe(true);
  expect(
    hasMacPermissionBundle({
      ...candidate,
      resourcesPath: "/dist/Electron.app/Contents/Resources",
    }),
  ).toBe(false);
  expect(
    hasMacPermissionBundle({ ...candidate, appUserModelId: "com.scientfactory.scient.next.dev" }),
  ).toBe(false);
});
