import {
  isPrivate,
  examples,
  tasks,
  type Detail,
  type Field,
  type Profile,
  type Task,
} from "./examples";

export interface Book {
  readonly details: readonly Detail[];
  // A removed link leaves the old choice unresolved until the person clears or replaces it.
  readonly preferredEmail: Partial<Record<Task, string>>;
}

export const initialBook: Book = { details: examples, preferredEmail: {} };

function candidates(book: Book, task: Task, field: Field) {
  return book.details.filter((detail) =>
    field === "Receipt email"
      ? detail.field === "Email" && detail.receipts?.includes(task)
      : (field === "ID" ? isPrivate(detail.field) : detail.field === field) &&
        detail.uses.includes(task),
  );
}

export type Choices = Partial<Record<Field, string>>;

export function resolve(book: Book, task: Task, field: Field, choices: Choices) {
  const options = candidates(book, task, field);
  // A one-time selection is explicit. An unlinked preference can never resolve through it.
  const other = isPrivate(field)
    ? []
    : book.details
        .filter(
          (detail) =>
            detail.field === (field === "Receipt email" ? "Email" : field) &&
            !options.includes(detail),
        )
        .map((detail) => ({ ...detail, id: "once:" + detail.id }));
  const preferred = field === "Email" ? book.preferredEmail[task] : undefined;
  const selected = choices[field] ?? preferred ?? (field === "Receipt email" ? "" : undefined);
  // An explicit skip, stale choice or protected field must never fall back to another value.
  const detail =
    selected !== undefined
      ? (options.find((option) => option.id === selected) ??
        other.find((option) => option.id === choices[field]))
      : options.length === 1 && !isPrivate(field)
        ? options[0]
        : undefined;
  return { options, other, detail, preferred, skipped: selected === "" };
}

// Interpret a small positive vocabulary only. Free text can propose a choice, never authorize use.
export function proposeEmail(book: Book, task: Task, text: string) {
  const match =
    /^(?:please )?(?:use|prefer)(?: my| the)? (north(?: university)?|bay(?: university)?|university|personal|finance) (?:email|email address)(?: for (.+?))?[.!]?$/.exec(
      text.trim().toLowerCase().replace(/\s+/g, " "),
    );
  if (!match) return undefined;
  const [, name, purpose] = match;
  const title = tasks[task].title.toLowerCase();
  if (purpose && purpose !== title && purpose !== title.split(" ").at(-1)) return undefined;
  return candidates(book, task, "Email").filter((detail) => {
    const label = detail.label.toLowerCase();
    return name === "university"
      ? label.endsWith(" university")
      : label === name || label === name + " university";
  });
}

// Never infer what was shared from the book. Only a completed fill can disclose names.
export function agentView(form: FilledForm | undefined, share: boolean) {
  return share && form ? form.values.flatMap(({ field }) => (isPrivate(field) ? [] : [field])) : [];
}

export function preview(book: Book, task: Task, choices: Choices) {
  const fields = tasks[task].fields.map((field) => ({
    field,
    ...resolve(book, task, field, choices),
  }));
  const ready =
    fields.some(({ detail }) => detail) &&
    fields.every(({ detail, skipped, field }) => detail || skipped || isPrivate(field));
  return { fields, ready };
}

// Each immutable book is a revision. Switching tasks, profiles or books
// invalidates a pending request, even if the recipient looks the same.
export function destination(book: Book, task: Task, profile: Profile) {
  return { book, task, profile, recipient: tasks[task].recipient };
}
type Destination = ReturnType<typeof destination>;

export function fillOnce(request: Destination, current: Destination, choices: Choices) {
  const { book, task, profile, recipient } = request;
  if (
    current.book !== book ||
    current.task !== task ||
    current.profile !== profile ||
    current.recipient !== recipient ||
    recipient !== tasks[task].recipient
  )
    return undefined;
  const { fields, ready } = preview(book, task, choices);
  if (!ready) return undefined;
  // A protected choice represents a private handoff. No ID enters the form model or receipt.
  const values = fields.flatMap(({ field, detail }) =>
    detail ? [{ field, value: isPrivate(field) ? "Private entry" : detail.samples[0] }] : [],
  );
  return { task, profile, recipient, values };
}

export type FilledForm = NonNullable<ReturnType<typeof fillOnce>>;
