import * as Schema from "effect/Schema";
import { SaxesParser, type SaxesTagPlain } from "saxes";
import * as Yauzl from "yauzl";

export class OfficeFormatError extends Schema.TaggedError<OfficeFormatError>()(
  "OfficeFormatError",
  {
    message: Schema.String,
  },
) {}

/** The XML parts of an Office file (XLSX or DOCX), by path. */
export async function readOfficeXml(bytes: Uint8Array): Promise<Map<string, string>> {
  const invalid = () => new OfficeFormatError({ message: "Not a valid Office file." });
  const opened = Promise.withResolvers<Yauzl.ZipFile>();
  Yauzl.fromBuffer(Buffer.from(bytes), { lazyEntries: true }, (error, file) =>
    error || !file ? opened.reject(invalid()) : opened.resolve(file),
  );
  const zip = await opened.promise;
  const entries = new Map<string, string>();
  const done = Promise.withResolvers<void>();
  zip.on("error", () => done.reject(invalid()));
  zip.on("end", () => done.resolve());
  zip.on("entry", (entry: Yauzl.Entry) => {
    if (!entry.fileName.endsWith(".xml") && !entry.fileName.endsWith(".rels"))
      return zip.readEntry();
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) return done.reject(invalid());
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("error", () => done.reject(invalid()));
      stream.on("end", () => {
        entries.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
        zip.readEntry();
      });
    });
  });
  zip.readEntry();
  await done.promise;
  return entries;
}

/** Parses with handlers keyed by local tag name: exports differ in namespace prefixes. */
export function parseXml(
  xml: string,
  handlers: {
    open?: (name: string, tag: SaxesTagPlain) => void;
    close?: (name: string) => void;
    text?: (text: string) => void;
  },
) {
  const parser = new SaxesParser();
  const local = (name: string) => name.slice(name.indexOf(":") + 1);
  if (handlers.open) parser.on("opentag", (tag) => handlers.open!(local(tag.name), tag));
  if (handlers.close) parser.on("closetag", (tag) => handlers.close!(local(tag.name)));
  if (handlers.text) {
    parser.on("text", handlers.text);
    parser.on("cdata", handlers.text);
  }
  parser.write(xml).close();
}
