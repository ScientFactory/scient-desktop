---
name: pdf-authoring
description: Make, revise or export a PDF from source, including Markdown and HTML handouts, papers, reports, posters and forms. Use latex-authoring for .tex. For page edits or form filling on an existing PDF, use pdf-files when available or this skill as a fallback. Reading or extracting a PDF is a separate task.
---

# PDF authoring

Deliver the saved PDF, checked for content and layout, with its editable source when applicable. If a build or the visual check can't be done, say which and give the useful files you have.

## Source

Keep the document's existing editable format and design. HTML builds with `scient_pdf_build`, Markdown exports with `scient_document_export`, and LaTeX builds with `scient_latex_build` (load `latex-authoring` for source work). For HTML print layout, read this skill's `references/html-print.md`.

For text revisions, edit the source and rebuild. If the required source is missing, say so. An existing PDF cannot serve as HTML input.

For page edits or form filling, use `pdf-files` when available. Otherwise work directly on a copy with a library such as `pypdf` in Scient Compute. Reopen it to check links, bookmarks, form fields, selectable text and untouched pages. Verify both saved field values and their visible appearance. Keep forms interactive unless flattening was requested.

Builds and exports replace the file at `outputPath`. Choose a fresh path if the existing file is unrelated. A request only to check a PDF needs no rebuild or export; rendering page images in a temporary folder to look at them is fine.

## Check before finishing

1. For builds and exports, confirm the PDF at the returned `outputPath` and read every warning. An open preview tab is not proof of a built file.
2. Check the page count against any limit, and that every section, figure, table and equation survived. Fix missing images and blocked assets, or name what is missing. Fit pages with all content kept and type at readable size.
3. Render the pages to images and look at them (`references/visual-check.md` has the commands and `scripts/render_pdf.py`). Look at every page of a short document; for a long one, the changed pages, page breaks and each distinct layout, and say which pages you skipped. Rebuild and look again after fixes.
4. Check what readers will notice: labels readable at print size, clipped tables, equations, glyphs, citations and cross-references. When the venue requires it, also check links, font embedding, image resolution and tagging; appearance alone doesn't show accessibility.

Reply with links to the PDF and any editable source, the page count, the pages you inspected, warnings and anything unfinished. If you couldn't look at the pages, say "visual inspection not performed" and why, and call the PDF unchecked.
