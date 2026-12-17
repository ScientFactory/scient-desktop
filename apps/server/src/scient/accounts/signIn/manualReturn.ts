import { isIdentityPage, isLoginPlace } from "@t3tools/shared/scientSignInPage";
import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import type { Typed } from "../agent/signInAttempts.ts";
import type { SignInDetection } from "./detection.ts";

/** The manual tab must show the same quiet document before and after the profile check.
 * A different visit, including a challenge drawn in place, invalidates an outstanding check. */
export function confirmWebsiteReturn(attempt: Typed, page: SignInDetection, version: string) {
  const url = page.url && URL.parse(page.url);
  const waiting =
    page.username ||
    page.password ||
    page.otp ||
    page.challenge ||
    page.signInControl ||
    page.signInLink ||
    page.stay ||
    page.accountChoices?.length ||
    page.anotherWay;
  const failed = page.limited || page.broken || page.blank || page.managedDevice || page.refused;
  if (
    waiting ||
    failed ||
    page.signedIn ||
    page.document === undefined ||
    !url ||
    url.protocol !== "https:" ||
    url.origin !== page.origin ||
    !anySiteMatches(attempt.sites, page.origin) ||
    isIdentityPage(url) ||
    isLoginPlace(url)
  ) {
    delete attempt.returnPage;
    return false;
  }
  const visit = attempt.returnPage;
  if (
    visit?.origin === page.origin &&
    visit.document === page.document &&
    visit.version === version
  )
    return visit.confirmed;
  attempt.returnPage = {
    origin: page.origin,
    document: page.document,
    version,
    confirmed: false,
  };
  return false;
}
