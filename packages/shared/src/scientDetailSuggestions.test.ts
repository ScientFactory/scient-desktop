import { expect, it } from "@effect/vitest";
import { rankDetails, classifyDetail } from "./scientDetailSuggestions.ts";
import type { DetailSummary } from "@t3tools/contracts/scient/accounts";

const row = (
  label: string,
  kind: DetailSummary["kind"] = "email",
  profiles: string[] = [],
): DetailSummary => ({
  label,
  kind,
  id: label,
  profiles,
  purpose: "",
  version: "1",
  cards: [],
  accounts: [],
  projects: [],
});
const context = { origin: "https://conference.example", profileId: "work", accounts: [] };
it("recognizes common fields and respects the shape of the actual control", () => {
  for (const label of ["ת.ז.", "ת״ז", "ID No.", "National ID", "מספר זהות", "رقم الهوية"])
    expect(classifyDetail({ label })).toBe("id");
  for (const label of ["טלפון", "מספר נייד", "Mobile number"])
    expect(classifyDetail({ label })).toBe("phone");
  expect(classifyDetail({ label: "Contact", type: "tel", autocomplete: "off" })).toBe("phone");
  expect(classifyDetail({ label: "חתימה", type: "file" })).toBe("signature");
  expect(classifyDetail({ label: "Signature", type: "text" })).toBeUndefined();
  expect(classifyDetail({ label: "Upload a portrait", type: "file" })).toBeUndefined();
  for (const label of ["Search", "Passcode", "Verification code", "Password", "OTP", "Card number"])
    expect(classifyDetail({ label })).toBeUndefined();
  expect(classifyDetail({ label: "Email", autocomplete: "username" })).toBeUndefined();
  expect(classifyDetail({ label: "Address", autocomplete: "billing street-address" })).toBe(
    "address",
  );
});
it("offers only exact custom labels for split names, components and organizations", () => {
  for (const label of [
    "First name",
    "Company name",
    "Postal code",
    "City",
    "Country",
    "Address line 1",
  ]) {
    const custom = row(label, "text");
    expect(
      rankDetails(
        [row("Full name", "name"), row("Home", "address"), custom],
        { label },
        context,
      ).map((x) => x.item),
    ).toEqual([custom]);
  }
});
it("separates field and task intent, profile, site, remembered choice and ties", () => {
  const a = row("University"),
    b = row("Billing", "email", ["work"]),
    c = row("Conference");
  const best = (label: string, task = "") => rankDetails([b, a, c], { label, task }, context)[0];
  expect(best("Thesis correspondence email", "Invoice")?.item).toBe(a);
  expect(best("Invoice email", "Thesis")?.item).toBe(b);
  expect(best("Email", "Thesis")?.reason).toBe("task");
  expect(best("Email")?.reason).toBe("profile");
  expect(rankDetails([a, c], { label: "Email" }, context)[0]?.reason).toBe("site");
  expect(rankDetails([a, b], { label: "Email" }, { ...context, preferred: a.id })[0]?.reason).toBe(
    "remembered",
  );
  expect(
    rankDetails([a, b], { label: "Email" }, { ...context, profileId: "home" }).map((x) => x.score),
  ).toEqual([0, 0]);
});
it("never recommends the only profile-linked contact for a different role", () => {
  for (const label of [
    "Supervisor email",
    "Referee name",
    "Repository name",
    "Next of kin phone",
  ]) {
    const kind = classifyDetail({ label })!;
    expect(rankDetails([row("Mine", kind, ["work"])], { label }, context)[0]?.conflict).toBe(true);
    expect(rankDetails([row(label, kind)], { label }, context)[0]?.conflict).toBe(false);
  }
});

it("keeps generic labels and incompatible or negated hints behind the requested purpose", () => {
  const wrong = { ...row("Personal"), purpose: "Never use for invoices" };
  const billing = row("Billing");
  const academic = row("University");
  const ranked = rankDetails(
    [row("Email"), academic, wrong, billing],
    { label: "Email", task: "Invoice" },
    { ...context, preferred: academic.id },
  );
  expect(ranked[0]?.item).toBe(billing);
  expect(ranked.find((x) => x.item === wrong)?.conflict).toBe(true);
  expect(rankDetails([wrong], { label: "Email", task: "Thesis" }, context)[0]?.conflict).toBe(true);
  expect(
    rankDetails(
      [academic],
      { label: "Supervisor email" },
      { ...context, preferred: academic.id },
    )[0]?.conflict,
  ).toBe(true);
  expect(
    rankDetails([academic, billing], { label: "Email", autocomplete: "billing email" }, context)[0]
      ?.item,
  ).toBe(billing);
});
it("distinguishes a specific use from an event and remembers a manual choice among other suggestions", () => {
  const work = row("Work email"),
    prof = row("Prof. Levi");
  for (const task of ["Workshop registration", "Guest registration"]) {
    const offers = rankDetails([work, prof], { label: "Email", task }, context);
    expect(offers.every((item) => !item.conflict)).toBe(true);
  }
  const manual = rankDetails(
    [work, prof],
    { label: "Supervisor email" },
    { ...context, preferred: prof.id },
  );
  expect(manual[0]).toMatchObject({ item: prof, reason: "remembered", conflict: true });
  const academic = { ...prof, purpose: "Use for research not billing" };
  expect(rankDetails([academic], { label: "University email" }, context)[0]?.conflict).toBe(false);
  expect(rankDetails([academic], { label: "Invoice email" }, context)[0]?.conflict).toBe(true);
  const staff = { ...work, cards: ["HUJI / Teaching"] },
    student = { ...prof, cards: ["HUJI / Research"] };
  expect(
    rankDetails([student, staff], { label: "Email", task: "HUJI teaching" }, context)[0]?.item,
  ).toBe(staff);
  expect(
    rankDetails([staff, student], { label: "Email", task: "HUJI research" }, context)[0]?.item,
  ).toBe(student);
});

it("keeps exclusions in both languages and needs evidence for billing and other people", () => {
  for (const purpose of [
    "Personal only no invoices",
    "Personal לא לחשבוניות",
    "Personal אסור לחיוב",
    "Personal מלבד חשבוניות",
  ]) {
    const candidate = { ...row("Billing"), purpose };
    expect(rankDetails([candidate], { label: "Invoice email" }, context)[0]?.conflict).toBe(true);
    expect(rankDetails([candidate], { label: "Personal email" }, context)[0]?.conflict).toBe(false);
  }
  for (const task of ["Invoice", "Advisor", "Student", "Third author", "Client"])
    expect(rankDetails([row("Main email")], { label: "Email", task }, context)[0]?.conflict).toBe(
      true,
    );
});
