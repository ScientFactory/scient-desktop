import type { LatexVisualDocument } from "./latexVisualDocument";
import {
  bindScientTeXSample,
  scientTeXDigest,
  scientTeXLimit,
  decodeScientTeX,
  encodeScientTeX,
  projectScientTeXSample,
} from "./scientTeX";

export interface ScientTeXRequest {
  key: string;
  path: string;
  physical: string;
  confirmed: boolean;
  mode: "compare" | "restore" | "fresh";
}

// Immutable, content-addressed revisions. The profile admits two files per
// project, each <=2 KiB. No "latest" pointer for late writers to overwrite.
export async function compareScientTeX(
  doc: LatexVisualDocument,
  setup: string,
  request: ScientTeXRequest,
) {
  try {
    if (!request.confirmed || !request.key || request.key.length > 8192) return "unconfirmed";
    const expected = await projectScientTeXSample(doc, request.path, setup, request.physical);
    if (!expected) return "outside-profile";
    if (request.mode === "fresh") return bindScientTeXSample(doc, expected) ?? "mismatch";
    const name =
      (await scientTeXDigest(
        JSON.stringify(["sample1", request.key, request.path, expected.hash]),
      )) + ".scienttex";
    const dir = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle("scient-scienttex", { create: true });
    return await navigator.locks.request(name, async () => {
      const handle = await dir.getFileHandle(name, { create: true });
      let file = await handle.getFile();
      const reused = file.size > 0;
      if (!reused) {
        const stream = await handle.createWritable();
        try {
          await stream.write(encodeScientTeX(expected));
          await stream.close();
        } catch (error) {
          await stream.abort().catch(() => {});
          throw error;
        }
        file = await handle.getFile();
      }
      if (file.size > scientTeXLimit) return "rejected";
      const decoded = decodeScientTeX(new Uint8Array(await file.arrayBuffer()), expected);
      if (!decoded) return "rejected";
      if (request.mode === "restore" && reused)
        return bindScientTeXSample(doc, decoded) ?? "mismatch";
      return reused ? "compared" : "created";
    });
  } catch {
    return "unavailable";
  }
}
