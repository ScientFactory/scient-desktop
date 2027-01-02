import { expect, it } from "@effect/vitest";
import { pageState, pdfAddressFor, type PaperPage } from "./paperPage.ts";

const page = (fields: Partial<PaperPage>): PaperPage => ({
  url: "https://journals.sagepub.com/doi/10.1177/1",
  title: "An article",
  status: 200,
  pdf: false,
  pdfUrl: null,
  login: false,
  challenge: false,
  terms: false,
  institutionUrl: null,
  buy: false,
  ...fields,
});

it("follows a PDF link even beside words that say the paper is for sale", () => {
  expect(pageState(page({ buy: true, pdfUrl: "https://a.org/x.pdf" }))).toEqual({
    state: "pdf-link",
    url: "https://a.org/x.pdf",
  });
});

it("does not leave a journal article for a linked study preregistration PDF", () => {
  const url = "https://journals.sagepub.com/doi/10.1177/09567976251344551";
  const pdfUrl = "https://aspredicted.org/example.pdf";
  expect(pageState(page({ url, pdfUrl }))).toEqual({ state: "pdf-link", url: pdfAddressFor(url) });
});

it("recognises JAMA's successful HTTP response that asks the reader to validate", () => {
  for (const host of [
    "jamanetwork.com",
    "www.jamanetwork.com",
    "jamanetwork-com.proxy.example.edu",
  ]) {
    expect(
      pageState(
        page({
          url: `https://${host}/crawlprevention/governor?resource=article`,
          title: "Validate User",
          status: 200,
        }),
      ),
    ).toEqual({ state: "bot-check" });
  }
  expect(
    pageState(
      page({
        url: "https://jamanetwork.com/journals/jama/fullarticle/2840175",
        title: "Validate User",
      }),
    ),
  ).toEqual({ state: "unclear" });
  expect(pageState(page({ url: "https://example.com/crawlprevention/governor" }))).toEqual({
    state: "unclear",
  });
});

it("stops at legal consent before a PDF link or sign-in can proceed", () => {
  expect(
    pageState(page({ terms: true, login: true, pdfUrl: "https://ai.nejm.org/paper.pdf" })),
  ).toEqual({ state: "terms" });
});

it("knows a university sign-in by its address when no password field shows yet", () => {
  for (const url of [
    "https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x",
    "https://sso.example.edu/adfs/ls/",
    "https://example.edu/cas/login",
    "https://login.microsoftonline.com/common/saml2",
  ])
    expect(pageState(page({ url }))).toEqual({ state: "sign-in" });
});

it("leaves refusal, a chooser, a sale and nothing at all apart", () => {
  expect(pageState(page({ status: 418 }))).toEqual({ state: "refused" });
  expect(pageState(page({ institutionUrl: "https://a.org/wayf" }))).toEqual({
    state: "institution",
    url: "https://a.org/wayf",
  });
  expect(pageState(page({ buy: true }))).toEqual({ state: "paywall" });
  expect(pageState(page({}))).toEqual({ state: "unclear" });
});

it("derives a PDF address from the article's own address", () => {
  expect(pdfAddressFor("https://journals.sagepub.com/doi/abs/10.1177/123")).toBe(
    "https://journals.sagepub.com/doi/pdf/10.1177/123?download=true",
  );
  expect(pdfAddressFor("https://onlinelibrary.wiley.com/doi/full/10.1002/x.1")).toBe(
    "https://onlinelibrary.wiley.com/doi/pdfdirect/10.1002/x.1",
  );
  expect(pdfAddressFor("https://www.sciencedirect.com/science/article/pii/S09?via%3Dihub")).toBe(
    "https://www.sciencedirect.com/science/article/pii/S09/pdfft?isDTMRedirect=true&download=true",
  );
  expect(pdfAddressFor("https://www.science.org/doi/pdf/10.1126/x?download=true")).toBe(
    "https://www.science.org/doi/pdf/10.1126/x?download=true",
  );
  expect(pdfAddressFor("https://example.org/paper")).toBeUndefined();
});

it("tells a lost connection from a site that answered with nothing to show", () => {
  // Chromium shows its own page for both; only one the site answered keeps an HTTP status.
  const errorPage = { url: "chrome-error://chromewebdata/", title: "journals.sagepub.com" };
  expect(pageState(page({ ...errorPage, status: 0 }))).toEqual({ state: "unreachable" });
  expect(pageState(page({ ...errorPage, status: 404 }))).toEqual({ state: "unclear" });
  expect(pageState(page({ ...errorPage, status: 403 }))).toEqual({ state: "refused" });
});

it("reads an article on OpenAthens' managed proxy as an article, and its sign-in as one", () => {
  const article = "https://www-chronicle-com.eu1.proxy.openathens.net/article/politics";
  expect(pageState(page({ url: article }))).toEqual({ state: "unclear" });
  expect(pageState(page({ url: article, buy: true }))).toEqual({ state: "paywall" });
  for (const url of [
    "https://proxy.openathens.net/login?qurl=https%3A%2F%2Fwww.chronicle.com",
    "https://eu1.proxy.openathens.net/session",
    "https://login.openathens.net/saml/2/sso",
    "https://www-chronicle-com.eu1.proxy.openathens.net/login",
    // regression: a proxied site's own identity service read as an article.
    "https://www-journal-org.eu1.proxy.openathens.net/saml2/acs",
    "https://www-journal-org.eu1.proxy.openathens.net/adfs/ls/?wa=wsignin1.0",
    "https://www-journal-org.eu1.proxy.openathens.net/Shibboleth.sso/Session",
    "https://www-journal-org.eu1.proxy.openathens.net/idp/profile/SAML2/Redirect/SSO",
    "https://www-journal-org.eu1.proxy.openathens.net/cas/",
    "https://ijmed.org.us1.proxy.openathens.net/simplesaml/module.php",
  ])
    expect(pageState(page({ url })), url).toEqual({ state: "sign-in" });
  expect(pageState(page({ url: article, login: true }))).toEqual({ state: "sign-in" });
});
