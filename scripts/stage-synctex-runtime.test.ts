import { describe, expect, it } from "@effect/vitest";

import {
  assertPinnedSyncTexSource,
  assertStaticLinuxProgramHeaders,
  adaptSyncTexConfigForWindows,
  adaptSyncTexInverseOutput,
  adaptSyncTexMainForWindows,
  adaptSyncTexUtilsHeaderForWindows,
} from "./stage-synctex-runtime.ts";

describe("SyncTeX runtime staging", () => {
  it("prints the filename of each inverse result and fails if the pinned output loop changes", () => {
    const loop = `                do {
                    printf( "Output:%s\\n"
                        "Input:%s\\n"`;
    const patched = adaptSyncTexInverseOutput(loop);
    expect(patched).toContain(
      "do {\n                    input = synctex_scanner_get_name(g_scanner, synctex_node_tag(node));",
    );
    expect(patched).toContain("return -1;");
    expect(() => adaptSyncTexInverseOutput(loop + "\n" + loop)).toThrow(/inverse result output/u);
  });

  it("disables only the unsupported interactive CLI loop on Windows", () => {
    const main = adaptSyncTexMainForWindows(
      [
        "before",
        "#   include <poll.h>",
        "#   include <unistd.h>",
        "middle",
        "    if (!status && g_interactive) {",
        "        interactive();",
        "    }",
        "    synctex_scanner_free(g_scanner);",
        "    g_scanner = NULL;",
        "    return status;",
        "}",
        "",
        "static void synctex_usage",
        "after",
      ].join("\n"),
    );

    expect(main).toContain("#       include <direct.h>");
    expect(main).toContain("#       define getcwd _getcwd");
    expect(main).toContain("interactive mode is unavailable on Windows");
    expect(main).toContain("#else\n    if (!status && g_interactive)");
    expect(main).toContain("#endif\n    synctex_scanner_free(g_scanner);");
    expect(main).toContain("#       include <poll.h>");
    expect(main).toContain("#       include <unistd.h>");
    expect(
      adaptSyncTexConfigForWindows("license\n#define HAVE_STRLCAT\n#define HAVE_STRLCPY\n"),
    ).toBe("license\n");
    expect(
      adaptSyncTexUtilsHeaderForWindows(
        "#\t\tdefine SYNCTEX_ATTRIBUTE_FORMAT_PRINTF(STRING_INDEX, FIRST_TO_CHECK) ATTRIBUTE_FORMAT_PRINTF(STRING_INDEX, FIRST_TO_CHECK)\n",
      ),
    ).toBe("#\t\tdefine SYNCTEX_ATTRIBUTE_FORMAT_PRINTF(STRING_INDEX, FIRST_TO_CHECK)\n");
  });

  it("rejects a source tree whose official interface versions drift", () => {
    expect(() =>
      assertPinnedSyncTexSource(
        '#define SYNCTEX_CLI_VERSION_STRING "1.7"\n#define SYNCTEX_VERSION_STRING "1.31"',
        "#if defined(SYNCTEX_STANDALONE)",
      ),
    ).not.toThrow();
    expect(() =>
      assertPinnedSyncTexSource(
        '#define SYNCTEX_CLI_VERSION_STRING "2.0"\n#define SYNCTEX_VERSION_STRING "1.31"',
        "#if defined(SYNCTEX_STANDALONE)",
      ),
    ).toThrow(/expected version/u);
  });

  it("rejects Linux output that still names a dynamic interpreter", () => {
    expect(() => assertStaticLinuxProgramHeaders("LOAD 0x0\nGNU_STACK 0x0")).not.toThrow();
    expect(() =>
      assertStaticLinuxProgramHeaders("INTERP 0x318 Requesting program interpreter"),
    ).toThrow(/dynamically linked/u);
  });
});
