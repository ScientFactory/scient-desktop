import {
  SCIENT_DOCUMENT_CAPTURE_INPUT_FILE,
  SCIENT_DOCUMENT_PAGE_INPUT_PARAMETER,
  ScientDocumentPageInput,
} from "@t3tools/contracts/scientDocumentExport";
import * as Schema from "effect/Schema";

const decodeInput = Schema.decodeUnknownSync(ScientDocumentPageInput);

export class DocumentPageInputError extends Schema.TaggedError<DocumentPageInputError>()(
  "DocumentPageInputError",
  { code: Schema.Literals(["input-unavailable", "input-invalid"]), message: Schema.String },
) {}

export const isDocumentPageInputError = Schema.is(DocumentPageInputError);

/** Reads the signed capture URL from the page fragment; only an absolute http(s) input is accepted. */
export function readDocumentPageInputUrl(hash: string): URL {
  const raw = new URLSearchParams(hash.replace(/^#/u, "")).get(
    SCIENT_DOCUMENT_PAGE_INPUT_PARAMETER,
  );
  let url: URL | null = null;
  try {
    url = raw ? new URL(raw) : null;
  } catch {
    url = null;
  }
  if (
    url === null ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !url.pathname.endsWith(`/${SCIENT_DOCUMENT_CAPTURE_INPUT_FILE}`)
  ) {
    throw new DocumentPageInputError({
      code: "input-unavailable",
      message: "The document page has no valid input.",
    });
  }
  return url;
}

export async function loadDocumentPageInput(
  inputUrl: URL,
  fetchInput: typeof fetch = fetch,
): Promise<ScientDocumentPageInput> {
  let response: Response;
  try {
    response = await fetchInput(inputUrl, { credentials: "omit", cache: "no-store" });
  } catch {
    throw new DocumentPageInputError({
      code: "input-unavailable",
      message: "The document page could not load the captured document.",
    });
  }
  if (!response.ok) {
    throw new DocumentPageInputError({
      code: "input-unavailable",
      message: `The captured document is unavailable (HTTP ${response.status}).`,
    });
  }
  try {
    return decodeInput(await response.json());
  } catch {
    throw new DocumentPageInputError({
      code: "input-invalid",
      message: "The captured document is not a valid Scient document page input.",
    });
  }
}
