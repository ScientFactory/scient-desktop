import { filePreviewKind } from "@t3tools/shared/filePreview";
import { isNetworkPath } from "@t3tools/shared/path";

// Unknown extensions also map to "text" so source files can be inspected in Files. Downloads
// only sends known text formats and data files with a dedicated table view through that fallback.
const TEXT_AND_DATA = new Set("txt csv tsv json yaml yml tex bib ris nbib enw parquet".split(" "));

/**
 * Launching another app requires a separate decision. Adding a viewer must never grant permission
 * to run a file through the OS. Electron sets no quarantine mark on macOS downloads.
 */
const EXTERNAL = new Set(
  [
    "txt csv tsv json yaml yml tex bib ris nbib enw parquet",
    "pdf epub djvu rtf docx xlsx pptx ppsx potx odt ods odp pages numbers key",
    "md markdown mdown mkd mmd mermaid db sqlite sqlite3",
    "ttf otf woff woff2",
    "png apng jpg jpeg jfif gif webp bmp ico tif tiff heic heif avif",
    "mp3 m4a aac wav flac ogg oga opus aiff weba webm-audio mp4 m4v mov webm mkv avi ogv m2t m2ts",
    "zip tar gz tgz bz2 xz 7z rar",
  ].flatMap((group) => group.split(" ")),
);

const extension = (path: string) => /\.([a-z0-9-]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";

export const opensFromDownloads = (path: string): boolean => EXTERNAL.has(extension(path));

/** Follow the same format detection as the viewer, independently of external application support. */
export function previewsFromDownloads(path: string): boolean {
  // The workspace reader declines UNC paths outside a project. The built-in media player
  // cannot reliably play AVI, QuickTime, AIFF or MPEG transport streams.
  if (isNetworkPath(path) || /\.(avi|mov|aiff|m2t|m2ts)$/i.test(path)) return false;
  // Some recognized previews are also executable archives, disk images, pages with active
  // content or macro-enabled presentations. Keep those downloads reveal-only.
  if (/\.(jar|dmg|svg|docm|xlsm|pptm|ppsm|potm)$/i.test(path)) return false;
  const kind = filePreviewKind({ name: path });
  if (kind === "text") return TEXT_AND_DATA.has(extension(path));
  return kind !== "unsupported" && kind !== "html";
}
