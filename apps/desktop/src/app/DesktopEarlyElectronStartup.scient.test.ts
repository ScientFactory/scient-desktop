// oxlint-disable effecttsgo/node-builtin-import -- tests use POSIX path joining to match the Linux startup boundary.
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

import {
  resolveEarlyLinuxElectronOptions,
  resolveEarlyLinuxPasswordStorePreference,
} from "./DesktopEarlyElectronStartup.ts";

const joinPath = NodePath.posix.join;

describe("Scient early Electron startup state isolation", () => {
  // regression: 6f04a5cffb fix(desktop): Niri/Hyprland - Linux secret storage backend (#2916)
  it("resolves the early linux Electron switches", () => {
    const options = resolveEarlyLinuxElectronOptions({
      env: {
        SCIENT_NEXT_HOME: "/home/user/.scient-next-test",
        XDG_CURRENT_DESKTOP: "niri",
        VITE_DEV_SERVER_URL: "http://127.0.0.1:5173",
      },
      homeDirectory: "/home/user",
      joinPath,
      readFileString: (path) => {
        assert.equal(path, "/home/user/.scient-next-test/scient-next-dev/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "auto" });
      },
    });

    assert.deepEqual(options, {
      isDevelopment: true,
      linuxDesktopEntryName: "scient-next-dev.desktop",
      passwordStore: "gnome-libsecret",
    });
  });

  it("keeps implicit development state under the candidate development root", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: { VITE_DEV_SERVER_URL: "http://127.0.0.1:5173" },
      homeDirectory: "/home/user",
      joinPath,
      readFileString: (path) => {
        assert.equal(path, "/home/user/.scient-next/scient-next-dev/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "kwallet" });
      },
    });

    assert.equal(preference, "kwallet");
  });
});
