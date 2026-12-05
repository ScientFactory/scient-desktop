import { assert, describe, it } from "@effect/vitest";

import * as DesktopLinuxUrlHandler from "./DesktopLinuxUrlHandler.ts";

const APP_IMAGE = "/home/alice/Applications/Scient.AppImage";

describe("DesktopLinuxUrlHandler application menu entry", () => {
  it("lists the entry in application menus only when asked", () => {
    const render = (listed: boolean) =>
      DesktopLinuxUrlHandler.renderUrlHandlerDesktopEntry({
        displayName: "Scient",
        execTarget: APP_IMAGE,
        scheme: "scient",
        listed,
      }).split("\n");

    assert.include(render(true), "Categories=Science;Education;Office;");
    assert.notInclude(render(true), "NoDisplay=true");
    assert.include(render(false), "NoDisplay=true");
    assert.notInclude(render(false).join("\n"), "Categories=");
  });

  it("recognizes an integrator's entry by the AppImage it launches", () => {
    assert.isTrue(
      DesktopLinuxUrlHandler.isIntegratedAppImageEntry(
        `[Desktop Entry]\nName=Scient\nExec="${APP_IMAGE}" %U\nX-AppImage-Version=0.6.36`,
        APP_IMAGE,
      ),
    );
    assert.isFalse(
      DesktopLinuxUrlHandler.isIntegratedAppImageEntry(
        `[Desktop Entry]\nName=Other\nExec=/usr/bin/other %U\nComment=${APP_IMAGE}`,
        APP_IMAGE,
      ),
    );
    // Unquoted, with arguments.
    assert.isTrue(
      DesktopLinuxUrlHandler.isIntegratedAppImageEntry(
        `[Desktop Entry]\nExec=${APP_IMAGE} --no-sandbox %U`,
        APP_IMAGE,
      ),
    );
    // Another AppImage whose path merely starts with this one's.
    assert.isFalse(
      DesktopLinuxUrlHandler.isIntegratedAppImageEntry(
        `[Desktop Entry]\nExec="${APP_IMAGE}.old" %U`,
        APP_IMAGE,
      ),
    );
  });

  it("keeps a listed entry listed when a later launch rewrites it", () => {
    const listed = DesktopLinuxUrlHandler.renderUrlHandlerDesktopEntry({
      displayName: "Scient",
      execTarget: APP_IMAGE,
      scheme: "scient",
      listed: true,
    });
    const hidden = DesktopLinuxUrlHandler.renderUrlHandlerDesktopEntry({
      displayName: "Scient",
      execTarget: APP_IMAGE,
      scheme: "scient",
    });
    assert.isTrue(DesktopLinuxUrlHandler.isListedDesktopEntry(listed));
    assert.isFalse(DesktopLinuxUrlHandler.isListedDesktopEntry(hidden));
  });
});
