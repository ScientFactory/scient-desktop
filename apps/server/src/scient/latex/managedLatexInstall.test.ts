// oxlint-disable effecttsgo/node-builtin-import -- Both path flavours are driven
// directly, so the containment rule is proven under Windows semantics whatever
// host runs the suite.
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { isManagedInstallRootContained } from "./managedLatexInstall.ts";

const WINDOWS_MANAGED_ROOT = "C:\\Users\\ada\\AppData\\Roaming\\Scient\\latex\\managed";
const POSIX_MANAGED_ROOT = "/home/ada/.scient/latex/managed";

describe("isManagedInstallRootContained", () => {
  it("refuses a root that walks back out of the managed directory", () => {
    // A tampered state file's escape: every segment is inside the managed root
    // as a string, and none of it is once the walk is resolved.
    expect(
      isManagedInstallRootContained({
        root: `${WINDOWS_MANAGED_ROOT}\\..\\..\\..`,
        managedRoot: WINDOWS_MANAGED_ROOT,
        resolve: NodePath.win32.resolve,
      }),
    ).toBe(false);
    expect(
      isManagedInstallRootContained({
        root: `${WINDOWS_MANAGED_ROOT}\\..\\..\\..\\Windows\\System32\\cmd.exe`,
        managedRoot: WINDOWS_MANAGED_ROOT,
        resolve: NodePath.win32.resolve,
      }),
    ).toBe(false);
    expect(
      isManagedInstallRootContained({
        root: `${POSIX_MANAGED_ROOT}/../../../usr/bin`,
        managedRoot: POSIX_MANAGED_ROOT,
        resolve: NodePath.posix.resolve,
      }),
    ).toBe(false);
  });

  it("refuses the managed root itself and a directory merely named like it", () => {
    expect(
      isManagedInstallRootContained({
        root: WINDOWS_MANAGED_ROOT,
        managedRoot: WINDOWS_MANAGED_ROOT,
        resolve: NodePath.win32.resolve,
      }),
    ).toBe(false);
    expect(
      isManagedInstallRootContained({
        root: `${WINDOWS_MANAGED_ROOT}-elsewhere\\tinytex-2026.08-0a1b2c3d`,
        managedRoot: WINDOWS_MANAGED_ROOT,
        resolve: NodePath.win32.resolve,
      }),
    ).toBe(false);
  });
});
