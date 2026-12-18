/** Private viewer messages never include a URL, a file operation or a clipboard read. */
const inputTypes = new Set([
  "mouse",
  "key",
  "wheel",
  "text",
  "composition",
  "dialogEdit",
  "selectMenu",
  "resize",
  "dialog",
]);
export const privateInput = (value: unknown) => {
  if (!value || typeof value !== "object" || !("type" in value) || typeof value.type !== "string")
    return false;
  if (value.type === "takeControl") return "temporary" in value && value.temporary === true;
  return inputTypes.has(value.type);
};
const outputTypes = new Set([
  "frame",
  "viewport",
  "control",
  "selectMenu",
  "selectMenuClosed",
  "pointer",
  "gone",
  "reconnect",
]);
export const privateOutput = (type: string) => outputTypes.has(type);

export function privateViewerKey(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("type" in value) ||
    value.type !== "privateSignIn" ||
    !("key" in value) ||
    typeof value.key !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(value.key)
  )
    return undefined;
  return value.key;
}
