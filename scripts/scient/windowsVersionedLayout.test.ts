// oxlint-disable effecttsgo/node-builtin-import -- Native Windows packaging uses PE byte offsets, NSIS, and the host build toolchain.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { renderWindowsConversationAssociationInclude } from "./conversationAssociation.ts";
import { renderWindowsInstallFolderMacros } from "./installFolderProtection.ts";
import { renderWindowsInstallTimingMacros } from "./installTiming.ts";
import { renderWindowsVersionedLayoutMacros } from "./windowsVersionedLayout.ts";

function findLocalMakensis(): {
  readonly bin: string;
  readonly nsisDir: string;
  readonly includeDir: string;
  readonly pluginsDir: string | null;
} | null {
  const roots = [
    NodePath.join(NodeOS.homedir(), "Library", "Caches", "electron-builder", "nsis"),
    NodePath.join(NodeOS.homedir(), "Library", "Caches", "electron-builder"),
  ];
  let pluginsDir: string | null = null;
  for (const root of roots) {
    if (!NodeFS.existsSync(root)) continue;
    for (const entry of NodeFS.readdirSync(root)) {
      if (!entry.startsWith("nsis-resources-")) continue;
      const base = NodePath.join(root, entry);
      for (const sub of NodeFS.readdirSync(base)) {
        const candidate = NodePath.join(base, sub, "plugins", "x86-unicode");
        if (NodeFS.existsSync(NodePath.join(candidate, "WinShell.dll"))) {
          pluginsDir = candidate;
          break;
        }
      }
      if (pluginsDir !== null) break;
    }
    if (pluginsDir !== null) break;
  }
  for (const root of roots) {
    if (!NodeFS.existsSync(root)) continue;
    for (const entry of NodeFS.readdirSync(root)) {
      if (!entry.startsWith("nsis-")) continue;
      if (entry.startsWith("nsis-resources-")) continue;
      const base = NodePath.join(root, entry);
      for (const sub of NodeFS.readdirSync(base)) {
        const nsisDir = NodePath.join(base, sub);
        const candidate = NodePath.join(nsisDir, "mac", "makensis");
        const includeDir = NodePath.join(nsisDir, "Include");
        if (NodeFS.existsSync(candidate) && NodeFS.existsSync(includeDir)) {
          return { bin: candidate, nsisDir, includeDir, pluginsDir };
        }
      }
    }
  }
  return null;
}

describe("renderWindowsVersionedLayoutMacros", () => {
  it("uses safe Win32 CopyFileW / MoveFileExW instead of Delete-before-Rename and records uninstall metadata", () => {
    const nsh = renderWindowsVersionedLayoutMacros();
    expect(nsh).toContain("!macro scientVersionedLayoutInstall");
    expect(nsh).toContain('CreateDirectory "$INSTDIR\\releases\\app-${VERSION}"');
    expect(nsh).toContain("kernel32::CopyFileW");
    expect(nsh).toContain("kernel32::MoveFileExW");
    expect(nsh).toContain(".scient-activated");
    expect(nsh).toContain('"uninstallRegistryKey":"${UNINSTALL_APP_KEY}"');
    expect(nsh).not.toContain("${UNINSTALL_REGISTRY_KEY}");
    expect(nsh).toContain("installScope");
    expect(nsh).toContain("!macro scientVersionedLayoutUninstall");
    expect(nsh).toContain('RMDir /r "$INSTDIR\\releases"');
    // Never use Delete before Rename to swap Scient.exe or current.json.
    expect(nsh).not.toContain('Rename "$INSTDIR\\current.json.tmp" "$INSTDIR\\current.json"');
    expect(nsh).not.toContain('Rename "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp"');
  });

  it("compiles the full assembled Scient NSIS include (installer + uninstaller) with zero macro collisions", () => {
    const makensis = findLocalMakensis();
    if (makensis === null) return;

    const repoRoot = NodePath.resolve(import.meta.dirname, "../..");
    const resourcesDir = NodePath.join(repoRoot, "apps", "desktop", "resources");
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-nsis-compile-"));
    try {
      const assembled =
        renderWindowsInstallFolderMacros() +
        renderWindowsVersionedLayoutMacros() +
        renderWindowsInstallTimingMacros() +
        renderWindowsConversationAssociationInclude("latest", false);
      const includePath = NodePath.join(tmpDir, "scient-conversation-association.nsh");
      NodeFS.writeFileSync(includePath, assembled, "utf8");

      // Stub getProcessInfo.nsh so we can compile with stock electron-builder NSIS headers.
      NodeFS.writeFileSync(NodePath.join(tmpDir, "getProcessInfo.nsh"), "; test stub\n", "utf8");

      const makeHarness = (uninstaller: boolean) =>
        [
          "Unicode true",
          `!addincludedir "${tmpDir}"`,
          `!addincludedir "${makensis.includeDir}"`,
          ...(makensis.pluginsDir ? [`!addplugindir /x86-unicode "${makensis.pluginsDir}"`] : []),
          '!include "LogicLib.nsh"',
          '!include "FileFunc.nsh"',
          `!define BUILD_RESOURCES_DIR "${resourcesDir}"`,
          '!define PRODUCT_NAME "Scient"',
          '!define VERSION "0.6.25"',
          '!define APP_EXECUTABLE_FILENAME "Scient.exe"',
          '!define APP_ID "com.scientfactory.scient"',
          '!define APP_DESCRIPTION "Scient"',
          '!define INSTALL_REGISTRY_KEY "Software\\Scient"',
          '!define UNINSTALL_FILENAME "Uninstall Scient.exe"',
          '!define UNINSTALL_APP_KEY "{12345678-1234-1234-1234-1234567890AB}"',
          "!define POWERSHELL_TIMEOUT_MS 5000",
          "!define SHELL_CONTEXT HKCU",
          '!define isUpdated `"" == "1"`',
          "!macro createMenuDirectory",
          "!macroend",
          ...(uninstaller ? ["!define BUILD_UNINSTALLER"] : []),
          "Var IsPowerShellAvailable",
          "Var PowerShellPath",
          "Var appRunningMessage",
          "Var appClosingMessage",
          "Var appCannotBeClosedMessage",
          "Var newStartMenuLink",
          "Var appExe",
          "Var installMode",
          "Var PerUserInstallationFolder",
          `OutFile "${NodePath.join(tmpDir, uninstaller ? "uninst.exe" : "inst.exe")}"`,
          `!include "${includePath}"`,
          ...(uninstaller
            ? [
                'Section "Main"',
                '  WriteUninstaller "$INSTDIR\\Uninstall.exe"',
                "SectionEnd",
                'Section "Uninstall"',
                "  !insertmacro customUnInstall",
                "SectionEnd",
              ]
            : [
                "!insertmacro customHeader",
                "Function .onInit",
                "  !insertmacro preInit",
                "  !insertmacro customInit",
                "FunctionEnd",
                'Section "Install"',
                "  !insertmacro customInstall",
                "SectionEnd",
              ]),
          "",
        ].join("\n");

      for (const uninstaller of [false, true]) {
        const harnessPath = NodePath.join(
          tmpDir,
          uninstaller ? "uninstaller.nsi" : "installer.nsi",
        );
        NodeFS.writeFileSync(harnessPath, makeHarness(uninstaller), "utf8");
        const res = NodeChildProcess.spawnSync(makensis.bin, ["-V2", harnessPath], {
          cwd: tmpDir,
          env: { ...process.env, NSISDIR: makensis.nsisDir },
          encoding: "utf8",
        });
        expect(
          res.status,
          `makensis (${uninstaller ? "uninstaller" : "installer"}) failed:\n${res.stdout}\n${res.stderr}`,
        ).toBe(0);
      }
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
