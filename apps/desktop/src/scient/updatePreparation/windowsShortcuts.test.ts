import { expect, it } from "vite-plus/test";

import { pointShortcutsAtLauncher } from "./windowsShortcuts.ts";

it("moves only shortcuts into this install's releases back to the launcher", () => {
  const programs = "C:\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Scient.lnk";
  const pin =
    "C:\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar\\Scient.lnk";
  const after = (links: Record<string, string>) => {
    const targets = new Map(Object.entries(links));
    pointShortcutsAtLauncher({
      installDir: "C:\\Apps\\Scient",
      appDataDirectory: "C:\\Roaming",
      appName: "Scient",
      shell: {
        readShortcutLink: (path) => {
          const target = targets.get(path);
          if (target === undefined) throw new Error("Failed to read shortcut link");
          return { target };
        },
        writeShortcutLink: (path, _operation, options) => {
          targets.set(path, (options as { target: string }).target);
          return true;
        },
      },
    });
    return Object.fromEntries(targets);
  };

  const launcher = "C:\\Apps\\Scient\\Scient.exe";
  // A missing Start Menu shortcut does not keep the pin from being moved.
  expect(after({ [pin]: "c:\\apps\\scient\\releases\\app-1.0.0\\Scient.exe" })).toEqual({
    [pin]: launcher,
  });
  const others = { [programs]: "C:\\Other\\releases\\app-1.0.0\\Scient.exe", [pin]: launcher };
  expect(after(others)).toEqual(others);
});
