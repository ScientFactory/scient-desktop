import { expect, it } from "vite-plus/test";
import {
  agentView,
  initialBook,
  destination,
  fillOnce as deliver,
  type Book,
  type Choices,
  proposeEmail,
  resolve,
} from "./choices";

function fillOnce(book: Book, task: Parameters<typeof destination>[1], choices: Choices) {
  const target = destination(book, task, "university");
  return deliver(target, target, choices);
}
it("resolves a task choice before a preference and refuses to replace a stale preference", () => {
  const book = { ...initialBook, preferredEmail: { conference: "north" } };
  expect(fillOnce(initialBook, "conference", {})).toBeUndefined();
  expect(resolve(book, "conference", "Email", {}).detail?.id).toBe("north");
  expect(resolve(book, "conference", "Email", { Email: "bay" }).detail?.id).toBe("bay");
  expect(resolve(book, "conference", "Email", { Email: "" }).detail).toBeUndefined();
  expect(resolve(book, "paper", "Email", {}).detail).toBeUndefined();
  expect(resolve(book, "billing", "Email", {}).detail?.id).toBe("finance");
  expect(fillOnce(book, "billing", { Email: "north" })).toBeUndefined();
  expect(resolve(book, "conference", "Email", { Email: "once:personal" }).detail?.samples[0]).toBe(
    "mira@mail.example",
  );
  expect(resolve(book, "conference", "Email", {}).detail?.id).toBe("north");
  expect(resolve(book, "travel", "Government ID", {}).other).toEqual([]);
  expect(resolve(book, "conference", "Email", { Email: "once:student" }).detail).toBeUndefined();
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
    value: "Private entry",
  });
  const filled = fillOnce(initialBook, "travel", { "Government ID": "id", Phone: "" });
  expect(agentView(filled, false)).toEqual([]);
  expect(agentView(undefined, true)).toEqual([]);
  expect(agentView(filled, true)).toEqual(["Name", "Email", "Address"]);
  const campus = resolve(initialBook, "campus", "ID", {});
  expect(campus.options.map((item) => item.id)).toEqual(["id", "student"]);
  expect(campus.detail).toBeUndefined();
  expect(agentView(fillOnce(initialBook, "campus", { ID: "student" }), true)).toEqual([
    "Name",
    "Email",
  ]);
});

it("rejects stale form approvals and keeps the receipt address independent", () => {
  const request = destination(initialBook, "conference", "university");
  const choices = { Email: "bay", "Receipt email": "personal" };
  const filled = deliver(request, request, choices);
  expect(
    filled?.values
      .filter(({ field }) => field.toLowerCase().includes("email"))
      .map((row) => row.value),
  ).toEqual(["mira@bay.example", "mira@mail.example"]);
  for (const changed of [
    { ...request, recipient: "journal.example" as const },
    destination(initialBook, "billing", "university"),
    destination(initialBook, "conference", "personal"),
    { ...request, book: { ...initialBook } },
  ])
    expect(deliver(request, changed, choices)).toBeUndefined();
});
