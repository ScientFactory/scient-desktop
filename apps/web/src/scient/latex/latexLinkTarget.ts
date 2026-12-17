/**
 * The address a link keeps as `\href`, or null: a web, mail, phone or FTP address, or with
 * `relative` one as typed in Insert › Link or a link's Address; never a fragment alone, another
 * scheme, a space, a brace or a backslash. Pasted links pass absolute addresses only.
 */
export function latexLinkAddress(url: string, relative = false): string | null {
  const address = url.trim();
  const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:/u.exec(address)?.[0];
  if (scheme ? !/^(?:https?|ftp|mailto|tel):$/iu.test(scheme) : !relative || /^#|^$/u.test(address))
    return null;
  return /[{}\\\s]/u.test(address) || address === scheme ? null : address;
}
