import { DetailKind, privateDetail } from "@t3tools/contracts/scient/accounts";
import type { DesktopAccountsBridge } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { openPageSecrets } from "@t3tools/shared/scientPageSeal";
import * as Schema from "effect/Schema";
import type { nativeImage } from "electron";
import { flattenBitmapOntoWhite } from "../../preview/flattenOntoWhite.ts";

const decodeHeader = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      offer: Schema.Literal("detail-v1"),
      at: Schema.Int,
      runtime: Schema.String,
      origin: Schema.String,
      profileId: Schema.String,
      kind: DetailKind,
      token: Schema.String,
      id: Schema.String,
      revision: Schema.String,
      review: Schema.Boolean,
    }),
  ),
);
const decodeFocus = Schema.decodeUnknownOption(
  Schema.Struct({
    event: Schema.Literal("focus"),
    token: Schema.String,
    field: Schema.Struct({ kind: DetailKind }),
  }),
);
const decodeDismiss = Schema.decodeUnknownOption(
  Schema.Struct({
    event: Schema.Literal("dismiss"),
    token: Schema.String,
  }),
);

// The isolated guest reports the field independently of the app renderer. Each new
// focus displaces the previous offer. Consume it before sending the value, including
// when the page cannot report whether delivery succeeded.
type Request = Parameters<NonNullable<DesktopAccountsBridge["insertDetail"]>>[0];
type Field = {
  token: string;
  kind: DetailKind;
  reviewed?: { id: string; revision: string };
};
export function makeDetailDelivery(thumbnail: (data: string) => string | undefined) {
  const fields = new WeakMap<object, Field>();
  return {
    focus(guest: object, message: unknown) {
      const focus = decodeFocus(message);
      if (focus._tag === "Some") {
        fields.set(guest, { token: focus.value.token, kind: focus.value.field.kind });
        return;
      }
      const dismiss = decodeDismiss(message);
      if (dismiss._tag === "Some" && dismiss.value.token === fields.get(guest)?.token)
        fields.delete(guest);
    },
    open(guest: object, request: Request, key: Buffer, now: number) {
      const field = fields.get(guest);
      if (!field || field.token !== request.token) return;
      const packet = openPageSecrets(key, request.delivery);
      if (!packet) return;
      const parsed = decodeHeader(packet.header);
      if (parsed._tag === "None") return;
      const h = parsed.value;
      if (
        h.at > now ||
        now - h.at >= 10000 ||
        h.review !== request.review ||
        h.runtime !== request.tabId ||
        h.profileId !== request.profileId ||
        h.origin !== request.origin ||
        h.token !== field.token ||
        h.kind !== field.kind ||
        h.kind === "private"
      )
        return;
      if (h.review) {
        const preview =
          h.kind === "id"
            ? packet.text
            : h.kind === "signature"
              ? thumbnail(packet.text)
              : undefined;
        if (!preview) return;
        field.reviewed = { id: h.id, revision: h.revision };
        return { preview };
      }
      if (
        privateDetail(h.kind) &&
        (field.reviewed?.id !== h.id || field.reviewed.revision !== h.revision)
      )
        return;
      fields.delete(guest);
      return { value: packet.text };
    },
  };
}

// Confirm from a small, visibly marked copy. Never send the saved PNG or its
// metadata to the app for review, even for an already-small image.
export function signatureThumbnail(images: typeof nativeImage, data: string) {
  if (!data.startsWith("data:image/png;base64,")) return;
  const bytes = Buffer.from(data.slice(22), "base64");
  if (bytes.length < 24 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16_000_000) return;
  const image = images.createFromBuffer(bytes);
  if (image.isEmpty()) return;
  const { width, height } = image.getSize();
  const scale = Math.min(1, 180 / width, 64 / height);
  const size = {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
  const pixels = image.resize(size).toBitmap();
  if (pixels.length !== size.width * size.height * 4) return;
  flattenBitmapOntoWhite(pixels);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      if ((x + y) % 14 >= 2) continue;
      const i = 4 * (y * size.width + x);
      pixels.fill(195, i, i + 3);
    }
  }
  return images.createFromBitmap(pixels, { ...size, scaleFactor: 1 }).toDataURL();
}
