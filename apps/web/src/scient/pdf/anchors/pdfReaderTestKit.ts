import type { PdfSourceResolver } from "@scientfactory/document-artifacts";
import { expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

/** A minimal text PDF: one Helvetica line per entry, one page per array; `catalog` adds entries. */
export function pdfBytes(pages: ReadonlyArray<ReadonlyArray<string>>, catalog = ""): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pagesIndex = objects.length + 1;
  add("PAGES");
  const pageIds: number[] = [];
  for (const lines of pages) {
    const text = lines
      .map((line, index) => `BT /F1 14 Tf 72 ${700 - index * 24} Td (${line}) Tj ET`)
      .join("\n");
    add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    const contents = objects.length;
    add(
      `<< /Type /Page /Parent ${pagesIndex} 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << /Font << /F1 1 0 R >> >> >>`,
    );
    pageIds.push(objects.length);
  }
  objects[pagesIndex - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  add(`<< /Type /Catalog /Pages ${pagesIndex} 0 R ${catalog}>>`);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

export function blobResolver(bytes: Uint8Array, urls: Set<string>): PdfSourceResolver {
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "application/pdf" }));
  urls.add(url);
  const resolution = {
    _tag: "Success" as const,
    url,
    expiresAt: Number.MAX_SAFE_INTEGER,
    refresh: () => undefined,
  };
  return { useResolve: () => resolution };
}

export async function waitForText(container: HTMLElement, text: string): Promise<Text> {
  await expect.element(page.getByRole("textbox", { name: "Page number" })).toBeEnabled();
  return vi.waitFor(() => textNode(container, text));
}

function textNode(container: HTMLElement, text: string): Text {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (
      node.parentElement?.closest(".textLayer") &&
      !node.parentElement.closest(".scient-pdf-staging") &&
      node.data.includes(text)
    )
      return node;
  }
  throw new Error(`no "${text}" in the text layer`);
}
