import type { AccountSetupPage } from "@t3tools/contracts/scient/accounts";
import jsQR from "jsqr";

/** Reads a QR from the page's dark-or-light pixels, one bit each, as the setup script sends them. */
export function readQr(image: AccountSetupPage["images"][number]): string | undefined {
  const packed = Buffer.from(image.bits, "base64");
  const count = image.width * image.height;
  if (image.width <= 0 || image.height <= 0 || packed.length !== Math.ceil(count / 8))
    return undefined;
  const rgba = new Uint8ClampedArray(count * 4).fill(255);
  for (let i = 0; i < count; i++)
    if (packed[i >> 3]! & (128 >> (i & 7))) rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = 0;
  // jsQR is CommonJS: under NodeNext its default export is the module, `default` the function.
  return jsQR.default(rgba, image.width, image.height)?.data;
}
