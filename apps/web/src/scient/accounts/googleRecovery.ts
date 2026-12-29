import { GOOGLE_SITE, type AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { DesktopGoogleSession } from "@t3tools/contracts/scient/desktopAccountsBridge";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export class GoogleCheckFinished extends Event {
  constructor(
    readonly environmentId: EnvironmentId,
    readonly profileId: string,
    readonly delay?: number,
  ) {
    super("scient-google-check-finished");
  }
}

export type GoogleAnswer = readonly DesktopGoogleSession[] | null;

// Only Google's address rows have this meaning. A browser's owner and a saved
// password say nothing about which Google accounts are active in the profile.
export function googleAddresses(accounts: readonly AccountSummary[], profileId: string) {
  const rows = new Map<
    string,
    { email: string; state: "signed-in" | "signed-out" | "pending" | "unknown" }
  >();
  for (const { details, secrets, signIn } of accounts) {
    if (
      details.kind !== "website" ||
      details.profileId !== profileId ||
      details.sites.length !== 1 ||
      details.sites[0] !== GOOGLE_SITE ||
      !details.username ||
      (signIn?.state === "signed-out" && signIn.by === "action") ||
      secrets.password
    )
      continue;
    const email = details.username;
    const key = email.toLowerCase();
    rows.set(key, {
      email,
      state:
        signIn?.state === "signed-in" || rows.get(key)?.state === "signed-in"
          ? "signed-in"
          : signIn?.state === "signed-out"
            ? "signed-out"
            : signIn?.googlePending
              ? "pending"
              : "unknown",
    });
  }
  return [...rows.values()];
}

export function missingGoogleAddresses(expected: readonly string[], answer: GoogleAnswer) {
  if (!answer) return null;
  const valid = new Set(answer.filter((row) => row.valid).map((row) => row.email.toLowerCase()));
  return expected.filter((email) => !valid.has(email.toLowerCase()));
}

export async function checkGoogle(
  profileId: string,
  environmentId: EnvironmentId,
): Promise<GoogleAnswer> {
  const read = window.desktopBridge?.accounts?.googleSessions;
  if (!read) return null;
  // A lost desktop reply must not leave a check or the profile list stuck.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(profileId, environmentId),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 20_000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
