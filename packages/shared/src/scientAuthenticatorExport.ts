/** Protobuf fields of one message: varints as numbers, length-delimited ones as bytes. */
export function fieldsOf(bytes: Uint8Array) {
  const fields: Array<{ field: number; value: number | Uint8Array }> = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++];
      if (byte === undefined || shift > 63) throw new Error("Truncated export.");
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 0) fields.push({ field, value: varint() });
    else if (wire === 2) {
      const length = varint();
      if (at + length > bytes.length) throw new Error("Truncated export.");
      fields.push({ field, value: bytes.subarray(at, at + length) });
      at += length;
    } else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else throw new Error("Unknown field.");
  }
  return fields;
}

/** A setup for one login must never forward a second login's key to the server. */
export function singleAuthenticatorEntry(value: string) {
  if (!/^otpauth-migration:/i.test(value)) return true;
  try {
    if (/\s/.test(value)) return false;
    const url = new URL(value);
    const data = url.searchParams.getAll("data");
    if (url.hostname !== "offline" || data.length !== 1 || !data[0]) return false;
    const entries = fieldsOf(
      Uint8Array.from(atob(data[0].replaceAll("-", "+").replaceAll("_", "/")), (c) =>
        c.charCodeAt(0),
      ),
    );
    return (
      entries.filter((e) => e.field === 1).length === 1 &&
      !entries.some((e) => e.field === 3 && e.value !== 1)
    );
  } catch {
    return false;
  }
}

/** HUJI supports two intervals. An absent period cannot distinguish them on an import. */
export function hasAuthenticatorPeriod(value: string) {
  if (!value.startsWith("otpauth://totp/")) return false;
  const periods = URL.parse(value)?.searchParams.getAll("period");
  return periods?.length === 1 && (periods[0] === "30" || periods[0] === "60");
}
