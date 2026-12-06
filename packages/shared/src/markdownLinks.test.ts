import { describe, expect, it } from "vite-plus/test";
import { serializeComposerFileLink } from "./composerTrigger.ts";
import { collapseAbsoluteFilePath, workspaceRelativeFilePath } from "./path.ts";
import {
  extractInlineCodeSpans,
  extractMarkdownLinkHrefs,
  resolveMarkdownFileLinkTarget,
} from "./markdownLinks.ts";

import {
  inlineCodeFilePathCandidate,
  isMarkdownFileLinkLabel,
  parseMarkdownFileLink,
} from "./markdownLinks.ts";

describe("isMarkdownFileLinkLabel", () => {
  // regression: #15509 descriptive labels are not mistaken for the linked file name
  it.each([
    ["validates the input", "/repo/src/example.ts:12", false],
    ["example.ts:12", "/repo/src/example.ts:12", true],
  ])("classifies %s for %s", (label, href, expected) => {
    expect(isMarkdownFileLinkLabel(label, href)).toBe(expected);
  });
});

describe("inlineCodeFilePathCandidate", () => {
  // regression: #13909 model ids in inline code do not become file chips
  it.each([
    ["src\\main.ts", "src/main.ts"],
    // SCIENT-FORK:START
    ["C:\\Users\\demo\\image.png", "C:\\Users\\demo\\image.png"],
    ["\\\\server\\share\\image.png", "\\\\server\\share\\image.png"],
    ["conf.d/nginx.conf", "conf.d/nginx.conf"],
    ["script.pl:10", "script.pl:10"],
    ["node.meta", null],
    ["src/**/*.ts", null],
    ["docs/Report(draft).md", null],
    ["docs/סיכום.md", null],
    ["Recorded evidence here: /tmp/image.png", null],
    // SCIENT-FORK:END
    ["allocator.cc:217", "allocator.cc:217"],
    ["src/http.ts:42-64", "src/http.ts:42-64"],
    ["origin/main", null],
    ["z-ai/glm-5.3", null],
    ["docker/Dockerfile", "docker/Dockerfile"],
    // regression: #30757 an agent's shortened path is not a file
    ["/tmp/claude-1000/...", null],
    // SCIENT-FORK:START — relative inline code stays to ASCII path characters, as docs/סיכום.md
    // above; upstream reads these two as files.
    ["src/資料.備份:12", null],
    ["src/foo.c++:12", null],
    // SCIENT-FORK:END

    // regression: #37740 absolute paths with spaces are files, commands are not
    ["/Users/me/Path Test/notes with spaces.md", "/Users/me/Path Test/notes with spaces.md"],
    ["cd /tmp && ls", null],
  ])("distinguishes file paths from code and hostnames in %s", (source, candidate) => {
    expect(inlineCodeFilePathCandidate(source)).toBe(candidate);
  });
});

describe("parseMarkdownFileLink", () => {
  it.each([
    // SCIENT-FORK:START
    ["/Users/julius/project/AGENTS.md", "/Users/julius/project/AGENTS.md"],
    ["/home/me/notes.md", "/home/me/notes.md"],
    ["/usr/local/bin/tool", "/usr/local/bin/tool"],
    ["/workspace/Makefile", "/workspace/Makefile"],
    ["/tmp/favicons/", "/tmp/favicons/"],
    ["C:\\Users\\mike\\project\\src\\main.ts", "C:\\Users\\mike\\project\\src\\main.ts"],
    [
      "C:/Users/Sacha/OneDrive/Bureau/REPOs/רפואה שנה א/dashboard.html",
      "C:/Users/Sacha/OneDrive/Bureau/REPOs/רפואה שנה א/dashboard.html",
    ],
    // SCIENT-FORK:END
    ["C:%5Crepo%5Cimage.png", "C:\\repo\\image.png"],
    ["app/routes/posts.$postId.tsx", "app/routes/posts.$postId.tsx"],
    ["app/(marketing)/page.tsx:12", "app/(marketing)/page.tsx"],
    ["pages/posts/%5Bid%5D.tsx", "pages/posts/[id].tsx"],
    // SCIENT-FORK:START
    ["apps/mobile/src/index.ts:10", "apps/mobile/src/index.ts"],
    ["docs/My%20Folder/checklist.xml", "docs/My Folder/checklist.xml"],
    ["Updated%20cutover%20checklist.md", "Updated cutover checklist.md"],
    ["LTC - Cystic Fibrosis - new (readable).md", "LTC - Cystic Fibrosis - new (readable).md"],
    ["Report%20%28readable%29.md", "Report (readable).md"],
    ["סיכום.md", "סיכום.md"],
    ["Résumé & results.md", "Résumé & results.md"],
    ["🧪 Study [final].md", "🧪 Study [final].md"],
    ["Folder (draft)/סיכום [final].md:12:3", "Folder (draft)/סיכום [final].md"],
    ["Report%23one%3Ftwo.md#L12", "Report#one?two.md"],
    ["Report%2528draft%2529.md", "Report%28draft%29.md"],
    ["./scripts/deploy", "./scripts/deploy"],
    ["~/notes/today.md", "~/notes/today.md"],
    ["AGENTS.md", "AGENTS.md"],
    ["script.ts:10", "script.ts"],
    ["/tmp/clip%23one.mp4#t=2", "/tmp/clip#one.mp4"],
    // SCIENT-FORK:END
  ])("recognizes %s as a file", (href, path) => {
    expect(parseMarkdownFileLink(href)?.path).toBe(path);
  });

  it.each(["pages/posts/[id].tsx", "docs/My File (draft).md"])(
    "reads back the composer's link to %s",
    (path) => {
      const destination = /\]\((.*)\)$/.exec(serializeComposerFileLink(path))?.[1];
      expect(parseMarkdownFileLink(destination ?? "")?.path).toBe(path);
    },
  );

  // regression: #41223 names the parser rejects bare; the composer adds `./` to them
  it.each(["C#/Program.cs"])("resolves the composer's link to %s", (path) => {
    const destination = /\]\((.*)\)$/.exec(serializeComposerFileLink(path))?.[1];
    expect(resolveMarkdownFileLinkTarget(destination ?? "", "/workspace/project")).toBe(
      `/workspace/project/${path}`,
    );
  });

  it.each([
    "https://example.com/docs",
    "TODO:12",
    "me@example.com",
    // SCIENT-FORK:START
    "",
    "#anchor",
    "//cdn.example.com/clip.mp4",
    "mailto:someone@example.com",
    "javascript:alert(1)",
    "scient://app/סיכום.md",
    "Report%00.md",
    "Report%09draft.md",
    "Folder/Report%0Adraft.md",
    "/chat/settings",
    "/app#L1",
    "readme",
    // SCIENT-FORK:END
    "sandbox://server/share/notes.txt",
    "sandbox:/%2Fserver/share/notes.txt",
    "sandbox:/%5Cserver/share/notes.txt",
  ])("does not treat %s as a file", (href) => {
    expect(parseMarkdownFileLink(href)).toBeNull();
  });

  it("resolves a sandbox link as an absolute host path, even outside the workspace", () => {
    // SCIENT-FORK: this legacy fixture now exercises the supported absolute-path case.
    expect(parseMarkdownFileLink("sandbox:/mnt/data/Report%20(readable).md")).toEqual({
      path: "/mnt/data/Report (readable).md",
    });
    const href = "Sandbox:/Users/me/agent-output/example/brief%20%23final.txt#L3C2";
    expect(parseMarkdownFileLink(href)).toEqual({
      path: "/Users/me/agent-output/example/brief #final.txt",
      line: 3,
      column: 2,
    });
    expect(resolveMarkdownFileLinkTarget(href, "/Users/me/repo")).toBe(
      "/Users/me/agent-output/example/brief #final.txt:3:2",
    );
  });

  // regression: #16096 relative links with non-ASCII names open as files
  it("recognizes relative paths with non-ASCII names", () => {
    expect(parseMarkdownFileLink("pastexam/線性代數/exam_易志偉.pdf")?.path).toBe(
      "pastexam/線性代數/exam_易志偉.pdf",
    );
    expect(parseMarkdownFileLink("Résumé%20final.pdf")?.path).toBe("Résumé final.pdf");
    expect(parseMarkdownFileLink("資料.備份")?.path).toBe("資料.備份");
  });

  it("reads line ranges and opens them at their first line", () => {
    expect(parseMarkdownFileLink("/repo/src/http.ts:42-64")).toEqual({
      path: "/repo/src/http.ts",
      line: 42,
      endLine: 64,
    });
    expect(parseMarkdownFileLink("/repo/src/http.ts#L42-L64")).toEqual({
      path: "/repo/src/http.ts",
      line: 42,
      endLine: 64,
    });
  });
});

describe("workspaceRelativeFilePath", () => {
  // regression: #12449 workspace root links resolve to "."
  it.each([
    ["/repo/project", "/repo/project", "."],
    ["C:/", "c:/", "."],
    ["/repo/project/a.ts", undefined, null],
    // SCIENT-FORK:START
    // Dot segments are resolved before deciding containment.
    ["/repo/project/../notes.md", "/repo/project", null],
    ["/repo/project/../project-two/a.ts", "/repo/project", null],
    ["/repo/project/docs/../src/./a.ts", "/repo/project", "src/a.ts"],
    ["/repo/other/../project/a.ts", "/repo/project", "a.ts"],
    ["C:\\repo\\..\\other\\a.ts", "C:\\repo", null],
    // On POSIX a backslash is part of the file name and survives.
    ["/tmp/repo/a\\b.md", "/tmp/repo", "a\\b.md"],
    // A path that resolves to the root itself is the workspace, written `.`.
    ["/repo/project/docs/..", "/repo/project", "."],
    // SCIENT-FORK:END
  ])("relates %s to %s", (path, workspaceRoot, relativePath) => {
    expect(workspaceRelativeFilePath(path, workspaceRoot)).toBe(relativePath);
  });
});

// SCIENT-FORK:START
describe("collapseAbsoluteFilePath", () => {
  it.each([
    ["/Users/me/project/../reviews/notes.md", "/Users/me/reviews/notes.md"],
    ["/a/./b//c/", "/a/b/c"],
    ["/../../etc/hosts", "/etc/hosts"],
    ["/", "/"],
    ["C:\\repo\\..\\other\\a.ts", "C:\\other\\a.ts"],
    ["C:/repo/../other/a.ts", "C:/other/a.ts"],
    ["/C:/repo/../a.ts", "C:/a.ts"],
    ["C:\\..\\a.ts", "C:\\a.ts"],
    ["\\\\server\\share\\docs\\..\\a.ts", "\\\\server\\share\\a.ts"],
    ["\\\\server\\share\\..\\..\\a.ts", "\\\\server\\share\\a.ts"],
    // On POSIX a backslash is part of a file name, never a separator.
    ["/tmp/reports/a\\b.md", "/tmp/reports/a\\b.md"],
    ["/tmp/reports/x/../a\\..\\b.md", "/tmp/reports/a\\..\\b.md"],
    // `//` could be POSIX or a forward-slash UNC share; it is left as written.
    ["//server/share/docs/../a.ts", "//server/share/docs/../a.ts"],
    ["///tmp/a/../b.md", "/tmp/b.md"],
    // Relative paths are left alone: only the host knows their base.
    ["../reviews/notes.md", "../reviews/notes.md"],
    ["docs/./a.md", "docs/./a.md"],
  ])("collapses %s to %s", (path, collapsed) => {
    expect(collapseAbsoluteFilePath(path)).toBe(collapsed);
  });
});

// SCIENT-FORK:END
describe("extractInlineCodeSpans", () => {
  it.each([["``./a/shared.ts`` and `./b/shared.ts`", ["./a/shared.ts", "./b/shared.ts"]]])(
    "matches complete backtick delimiter runs in %s",
    (markdown, spans) => {
      expect(extractInlineCodeSpans(markdown)).toEqual(spans);
    },
  );

  it.each([
    ["~~~\n`./a/shared.ts`\n~~~\n`./b/shared.ts`", ["./b/shared.ts"]],
    ["[^`src/a/index.ts`]: ***\n`src/b/index.ts`", ["src/b/index.ts"]],
  ])("skips code spans inside code blocks in %j", (markdown, spans) => {
    expect(extractInlineCodeSpans(markdown)).toEqual(spans);
  });
});

describe("extractMarkdownLinkHrefs", () => {
  it.each([
    ["[a\n***\nb](src/a.ts) [a.ts](lib/a.ts)", ["lib/a.ts"]],
    ["[a [b](x) [c \\[d](y) [e\\]](z)", ["x", "y", "z"]],
    ["[literal](\n\n./old/a.ts)\n\n[actual](./new/a.ts)", ["./new/a.ts"]],
    ["[a]( \n \n<./old/a.ts>) [b](\n./new/a.ts)", ["./new/a.ts"]],
    [`See ${serializeComposerFileLink("pages/posts/[id].tsx")} now`, ["pages/posts/%5Bid%5D.tsx"]],
    ["[a](</tmp/one/a.ts >) [b]( /tmp/two/b.ts )", ["/tmp/one/a.ts ", "/tmp/two/b.ts"]],
  ])("extracts links from incomplete and nested text", (markdown, hrefs) => {
    expect(extractMarkdownLinkHrefs(markdown)).toEqual(hrefs);
  });

  it.each([
    ["```md\n- [Setup](./a/README.md)\n```\n\nSee [README.md](./b/README.md)", ["./b/README.md"]],
    ["Write `[Setup](./a/README.md)` as [README.md](./b/README.md)", ["./b/README.md"]],
  ])("skips links inside code in %s", (markdown, hrefs) => {
    expect(extractMarkdownLinkHrefs(markdown)).toEqual(hrefs);
  });

  it.each([
    [
      "[a](/x/app/(a)/page.tsx) [b](/x/app/(b)/page.tsx)",
      ["/x/app/(a)/page.tsx", "/x/app/(b)/page.tsx"],
    ],
  ])("keeps balanced parentheses in a destination like the parser: %s", (markdown, hrefs) => {
    expect(extractMarkdownLinkHrefs(markdown)).toEqual(hrefs);
  });
});

describe("resolveMarkdownFileLinkTarget", () => {
  // regression: #33625 backslash-separated relative links open the workspace file
  it.each([
    ["src/Example.cs", "C:\\repo\\src\\Example.cs"],
    ["src\\Example.cs", "C:\\repo\\src\\Example.cs"],
  ])("resolves the relative link %s against a windows cwd", (href, target) => {
    expect(resolveMarkdownFileLinkTarget(href, "C:\\repo")).toBe(target);
  });

  it("collapses ../ in a relative link against the markdown file's folder", () => {
    expect(
      resolveMarkdownFileLinkTarget("../operations/a.md:12", "/repo", "/repo/docs/internals"),
    ).toBe("/repo/docs/operations/a.md:12");
  });

  it("keeps an absolute link's ../ for the filesystem to resolve", () => {
    expect(
      resolveMarkdownFileLinkTarget("/tmp/artifacts/link/../only.txt", "/repo", "/repo/docs"),
    ).toBe("/tmp/artifacts/link/../only.txt");
  });

  it("does not treat filename line references as external schemes", () => {
    expect(resolveMarkdownFileLinkTarget("script.ts:10", "/Users/julius/project")).toBe(
      "/Users/julius/project/script.ts:10",
    );
  });

  it("maps #L line anchors to editor line suffixes", () => {
    expect(resolveMarkdownFileLinkTarget("/Users/julius/project/src/main.ts#L42C7")).toBe(
      "/Users/julius/project/src/main.ts:42:7",
    );
  });

  it("links a network path only inside the project's share", () => {
    const cwd = "\\\\server\\share";
    expect(resolveMarkdownFileLinkTarget("file://server/share/workspace-image.svg", cwd)).toBe(
      "\\\\server\\share\\workspace-image.svg",
    );
    // Opening these sent the Windows user's NTLM credentials to attacker.test.
    for (const href of ["file://attacker.test/s/x.ts", "\\\\attacker.test\\s\\x.ts"]) {
      expect(resolveMarkdownFileLinkTarget(href, cwd)).toBeNull();
    }
  });

  it("normalizes slash-prefixed windows drive paths before resolving", () => {
    expect(
      resolveMarkdownFileLinkTarget(
        "/D:/Programme/t3code/apps/web/src/components/chat/OpenInPicker.tsx#L69",
      ),
    ).toBe("D:/Programme/t3code/apps/web/src/components/chat/OpenInPicker.tsx:69");
  });
});
