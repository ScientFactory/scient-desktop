import { ProjectReadFileError } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  filePreviewReadErrorMessage,
  keepsBoundedSourceView,
  resolveMarkdownTaskPreviewUpdate,
} from "./filePreviewMode";

const decodeReadError = Schema.decodeSync(ProjectReadFileError);

describe("file preview read errors", () => {
  it("preserves the public message from older servers", () => {
    const error = decodeReadError({
      _tag: "ProjectReadFileError",
      message: "Legacy file read failure.",
    });
    expect(filePreviewReadErrorMessage(error)).toBe("Legacy file read failure.");
  });
});

describe("bounded source view", () => {
  it("keeps compute, LaTeX and BibTeX sources on their bounded view", () => {
    for (const path of ["run.py", "run.m", "paper.tex", "references.bib"]) {
      expect(keepsBoundedSourceView(path, false), path).toBe(true);
    }
  });

  it("streams only the explicitly admitted LaTeX reader, never a citation or other session", () => {
    for (const path of ["paper.tex", "book.LTX", "part.latex"]) {
      expect(keepsBoundedSourceView(path, false, true)).toBe(false);
      expect(keepsBoundedSourceView(path, true, true)).toBe(true);
    }
    for (const path of ["refs.bib", "run.py"]) {
      expect(keepsBoundedSourceView(path, false, true)).toBe(true);
    }
  });

  it("keeps the current source while a citation is revealed", () => {
    expect(keepsBoundedSourceView("results.csv", true)).toBe(true);
  });
});

describe("resolveMarkdownTaskPreviewUpdate", () => {
  it("refuses rendered task-list mutations for a truncated Markdown read", () => {
    const truncatedMarkdown = `- [ ] Keep the complete file\n${"x".repeat(1024)}`;
    expect(
      resolveMarkdownTaskPreviewUpdate({
        markdown: truncatedMarkdown,
        markerOffset: 2,
        checked: true,
        truncated: true,
      }),
    ).toBeNull();
    expect(
      resolveMarkdownTaskPreviewUpdate({
        markdown: "- [ ] First\n- [x] Second\n",
        markerOffset: 2,
        checked: true,
        truncated: false,
      }),
    ).toBe("- [x] First\n- [x] Second\n");
  });
});
