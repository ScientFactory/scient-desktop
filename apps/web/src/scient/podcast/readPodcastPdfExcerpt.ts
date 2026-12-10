import { startPdfDocumentLoad } from "../pdf/pdfRuntime";
import type { PodcastPdfPageRange } from "./podcastSourceReport";

export async function readPodcastPdfExcerpt(url: string, maxChars = 6_000, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const loading = startPdfDocumentLoad(url, {
    onPassword: () => cancel(),
    onProgress: () => {},
  });
  let destruction: Promise<void> | undefined;
  const destroy = () => (destruction ??= loading.destroy());
  const cancel = () => void destroy().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const document = await loading.promise;
    let text = "";
    const pages: PodcastPdfPageRange[] = [];
    for (let page = 1; page <= document.numPages && text.length < maxChars; page++) {
      signal?.throwIfAborted();
      const contents = await (await document.getPage(page)).getTextContent();
      signal?.throwIfAborted();
      const included = contents.items
        .flatMap((item) => ("str" in item ? [item.str] : []))
        .join(" ")
        .slice(0, maxChars - text.length);
      if (included.trim()) {
        const previous = pages.at(-1);
        if (previous?.last === page - 1) previous.last = page;
        else pages.push({ first: page, last: page });
      }
      text += included + "\n";
    }
    return { text: text.slice(0, maxChars), pages };
  } finally {
    signal?.removeEventListener("abort", cancel);
    await destroy();
  }
}
