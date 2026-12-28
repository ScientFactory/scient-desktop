import { expect, it } from "vite-plus/test";
import { agentView, initialBook, fillOnce, proposeEmail, resolve } from "./choices";

it("resolves a task choice before a preference and refuses to replace a stale preference", () => {
  const book = { ...initialBook, preferredEmail: { conference: "north" } };
  expect(fillOnce(initialBook, "conference", {})).toBeUndefined();
  expect(resolve(book, "conference", "Email", {}).detail?.id).toBe("north");
  expect(resolve(book, "conference", "Email", { Email: "bay" }).detail?.id).toBe("bay");
  expect(resolve(book, "conference", "Email", { Email: "" }).detail).toBeUndefined();
  expect(resolve(book, "paper", "Email", {}).detail).toBeUndefined();
  expect(resolve(book, "billing", "Email", {}).detail?.id).toBe("finance");
  expect(fillOnce(book, "billing", { Email: "north" })).toBeUndefined();
  const unlinked = { ...book, details: book.details.filter((detail) => detail.id !== "north") };
  expect(fillOnce(unlinked, "conference", {})).toBeUndefined();
  expect(resolve(unlinked, "conference", "Email", { Email: "bay" }).detail?.id).toBe("bay");
});

it("proposes only eligible addresses for one positive instruction", () => {
  const propose = (text: string) => proposeEmail(initialBook, "paper", text)?.map(({ id }) => id);
  expect(propose("Use my university email for correspondence")).toEqual(["north", "bay"]);
  expect(propose(" Please prefer my Bay University email. ")).toEqual(["bay"]);
  expect(propose("Use my finance email")).toEqual([]);
  for (const instruction of [
    "Don't use my Bay email",
    "Use my Bay email for billing",
    "Use my North email and submit",
  ]) {
    expect(propose(instruction)).toBeUndefined();
  }
});

it("keeps sensitive existence and every value out of agent output, even on a protected fill", () => {
  const fields = fillOnce(initialBook, "travel", {})?.values;
  expect(fields?.some(({ field }) => field === "Government ID")).toBe(false);
  expect(fillOnce(initialBook, "travel", { "Government ID": "id" })?.values).toContainEqual({
    field: "Government ID",
    value: "FICTIONAL-ID-000",
  });
  expect(agentView(initialBook, "travel", false, "Form filled")).toEqual({
    outcome: "Form filled",
    available: [],
  });
  expect(agentView(initialBook, "travel", true, "Form filled")).toEqual({
    outcome: "Form filled",
    available: ["Name", "Email", "Phone", "Address"],
  });
});
