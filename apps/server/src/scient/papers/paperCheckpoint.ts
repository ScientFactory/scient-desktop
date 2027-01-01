// oxlint-disable effecttsgo/node-builtin-import -- digests of the project path and exact queue bytes.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ServerConfig } from "../../config.ts";

/** Write beside the old file, then replace it with a whole file. */
export const writeReplacing = Effect.fn("Papers.queue.writeReplacing")(function* (
  file: string,
  text: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const temporary = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  yield* fs.writeFileString(temporary, text, { flag: "wx", mode: 0o600 });
  yield* fs
    .rename(temporary, file)
    .pipe(Effect.onError(() => fs.remove(temporary).pipe(Effect.ignore)));
});

const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const receiptPath = Effect.fn("Papers.queue.receiptPath")(function* (root: string) {
  const config = yield* Effect.serviceOption(ServerConfig);
  const path = yield* Path.Path;
  return Option.map(config, ({ stateDir }) =>
    path.join(stateDir, "papers", "receipts", digest(root)),
  );
});

/**
 * The queue lives in a shareable project. Neither a copy from another computer nor an edit
 * to a requester, a sign-in checkpoint or a filing instruction can authorize work on restart.
 * The receipt stays on this host. A crash between writes requires a fresh request.
 */
export const recordQueue = Effect.fn("Papers.queue.record")(function* (root: string, text: string) {
  const receipt = yield* receiptPath(root);
  if (Option.isNone(receipt)) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(receipt.value), { recursive: true });
  yield* writeReplacing(receipt.value, digest(text));
});

export const recordedQueue = Effect.fn("Papers.queue.recorded")(function* (
  root: string,
  text: string,
) {
  const receipt = yield* receiptPath(root);
  if (Option.isNone(receipt)) return false;
  const fs = yield* FileSystem.FileSystem;
  const expected = yield* fs.readFileString(receipt.value).pipe(Effect.option);
  return Option.isSome(expected) && expected.value === digest(text);
});
