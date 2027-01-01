export const maxAuthorizationUrlLength = 16_384;

/**
 * What `agy acp --login` reads after its link: the code the Antigravity page shows, or that page's
 * URL, which must answer this sign-in. Undefined for anything else, including any line break.
 */
export function antigravityLoginResponse(
  pending: { readonly redirectUri: string; readonly state: string } | undefined,
  response: string,
): string | undefined {
  const trimmed = response.trim();
  const value = /^([\x22'])([^\r\n]+)\1$/u.exec(trimmed)?.[2] ?? trimmed;
  if (/^[\w./~-]{1,2048}$/.test(value)) return value;
  if (!pending?.state || value.length > maxAuthorizationUrlLength || /\s/.test(value))
    return undefined;
  const url = URL.parse(value);
  if (
    url === null ||
    `${url.origin}${url.pathname}` !== pending.redirectUri ||
    url.username !== "" ||
    url.password !== "" ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.get("state") !== pending.state ||
    url.searchParams.getAll("code").length !== 1 ||
    !url.searchParams.get("code")
  ) {
    return undefined;
  }
  return value;
}
