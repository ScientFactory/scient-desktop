/** Hash the original download, before the viewer normalizes XML or repacks the ZIP. */
export async function officeRevision(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "sha256:" + Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("")
  );
}
