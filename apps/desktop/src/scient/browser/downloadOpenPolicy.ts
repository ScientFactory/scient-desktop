import { isNetworkPath } from "@t3tools/shared/path";
import { filePreviewKind } from "@t3tools/shared/filePreview";

/**
 * What Scient opens from the downloads list. Electron sets no quarantine mark on a download, so
 * macOS would run a program without asking; anything that could be one, or that Scient does not
 * know, is only shown in its folder. Old Office formats are left out because they can hold macros,
 * and web pages and SVG because they run scripts with a local file's access.
 */
const OPENED = new Set(
  [
    "pdf epub djvu rtf docx xlsx pptx odt ods odp pages numbers key",
    "txt md csv tsv json yaml yml tex bib ris nbib enw",
    "png jpg jpeg gif webp bmp tif tiff heic avif",
    "mp3 m4a aac wav flac ogg opus mp4 m4v mov webm mkv avi",
    "zip tar gz tgz bz2 xz 7z rar",
  ].flatMap((group) => group.split(" ")),
);

export const opensFromDownloads = (path: string): boolean =>
  OPENED.has(/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "");

/** The viewer treats unknown extensions as possible source text. Only send known text types. */
export function previewsFromDownloads(name: string): boolean {
  // The workspace reader declines UNC paths outside a project. Chromium does not advertise
  // AVI or QuickTime playback. Leave these to the operating system.
  if (isNetworkPath(name) || /\.(avi|mov)$/i.test(name)) return false;
  if (
    /\.(txt|csv|tsv|json|yaml|yml|tex|bib|ris|nbib|enw|parquet|sqlite|sqlite3|ipynb)$/i.test(name)
  )
    return true;
  if (!opensFromDownloads(name)) return false;
  const kind = filePreviewKind({ name });
  return kind !== "text" && kind !== "unsupported" && kind !== "html";
}
