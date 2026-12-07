import * as Effect from "effect/Effect";

import type { PreparedConnection } from "../connection/model.ts";

import { executeScientEnvironmentHttpRequest } from "./scientEnvironmentHttp.ts";

const IMAGE_UPLOAD_TIMEOUT_MS = 120_000;

export const uploadEnvironmentMarkdownImage = Effect.fn(
  "clientRuntime.state.uploadEnvironmentMarkdownImage",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly cwd: string;
  readonly documentRelativePath: string;
  readonly file: Blob;
  readonly fileName: string;
  readonly assetDirectory?: string | undefined;
}) {
  const payload = new FormData();
  payload.append("cwd", input.cwd);
  payload.append("documentRelativePath", input.documentRelativePath);
  if (input.assetDirectory) payload.append("assetDirectory", input.assetDirectory);
  payload.append("file", input.file, input.fileName);
  return yield* executeScientEnvironmentHttpRequest({
    prepared: input.prepared,
    method: "POST",
    url: (urls) => urls.imageUpload(),
    timeoutMs: IMAGE_UPLOAD_TIMEOUT_MS,
    group: "scientMarkdown",
    request: ({ client, headers }) => client.imageUpload({ headers, payload }),
  });
});
