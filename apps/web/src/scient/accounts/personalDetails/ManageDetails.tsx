/* oxlint-disable t3code/no-untranslated-copy -- Development-only English scenario. Its sample requests, controls and local phrase matcher share one vocabulary. */
import { CheckIcon, LockKeyholeIcon } from "lucide-react";
import { useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Textarea } from "~/components/ui/textarea";
import { Input } from "~/components/ui/input";
import { RadioGroup, Radio } from "~/components/ui/radio-group";
import { proposeEmail, type Book } from "./choices";
import { isPrivate, examples, tasks, type Detail, type Task } from "./examples";

interface EditorProps {
  book: Book;
  save: (book: Book) => void;
}

const sections = [
  { title: "Name", fields: ["Name"] },
  { title: "Email addresses", fields: ["Email"] },
  { title: "Phone and addresses", fields: ["Phone", "Address"] },
  { title: "Work and study", fields: ["Affiliation", "Cost centre"] },
  { title: "Identification", fields: ["Government ID", "ID"] },
];

export function Details({ book, save }: EditorProps) {
  const [editing, setEditing] = useState<Detail>();
  return sections.map(({ title, fields }) => {
    const items = book.details.filter((detail) => fields.includes(detail.field));
    if (!items.length) return null;
    return (
      <SettingsSection key={title} title={title}>
        {items.map((detail) => {
          const open = detail === editing;
          const label = isPrivate(detail.field)
            ? detail.label + " ID"
            : detail.field === "Address"
              ? detail.label + " address"
              : detail.field === "Cost centre"
                ? detail.field
                : detail.label;
          return (
            <SettingsRow
              key={detail.id}
              compactControl
              title={label}
              description={
                isPrivate(detail.field) ? (
                  <span className="inline-flex items-center gap-1">
                    <LockKeyholeIcon className="size-3" />
                    Private entry
                  </span>
                ) : (
                  <span className="wrap-anywhere">
                    {detail.samples[0]}
                    {detail.field === "Email" && (
                      <span className="block text-xs">
                        {detail.uses.length
                          ? "Suggested for " + detail.uses.map((use) => tasks[use].title).join(", ")
                          : "No automatic suggestions"}
                      </span>
                    )}
                  </span>
                )
              }
              control={
                <Button
                  variant="ghost"
                  size="compact"
                  aria-label={(open ? "Close " : "Edit ") + label}
                  aria-expanded={open}
                  onClick={() => setEditing(open ? undefined : detail)}
                >
                  {open ? "Close" : "Edit"}
                </Button>
              }
            >
              {open && (
                <EditDetail
                  detail={detail}
                  onCancel={() => setEditing(undefined)}
                  onSave={(next) => {
                    save({
                      ...book,
                      details: book.details.map((item) => (item === detail ? next : item)),
                    });
                    setEditing(undefined);
                  }}
                />
              )}
            </SettingsRow>
          );
        })}
      </SettingsSection>
    );
  });
}

function EditDetail({
  detail,
  onCancel,
  onSave,
}: {
  detail: Detail;
  onCancel: () => void;
  onSave: (next: Detail) => void;
}) {
  const [value, setValue] = useState(detail.samples[0]);
  const [uses, setUses] = useState(detail.uses);
  const [receipts, setReceipts] = useState(detail.receipts ?? []);
  const template = examples.find((item) => item.id === detail.id);
  return (
    <div
      className="mt-3 flex flex-col items-start gap-4 border-t py-3 text-sm"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      {!isPrivate(detail.field) && (
        <label className="w-full space-y-1">
          <span>{detail.field === "Name" ? detail.label : detail.field}</span>
          <Input
            value={value}
            autoComplete="off"
            maxLength={120}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      )}
      <fieldset className="space-y-2">
        <legend className="font-medium">Suggest this for</legend>
        {template?.uses.map((use) => (
          <label key={use} className="flex items-center gap-2">
            <Checkbox
              checked={uses.includes(use)}
              onCheckedChange={(checked) =>
                setUses(checked ? [...uses, use] : uses.filter((item) => item !== use))
              }
            />
            {tasks[use].title} · {tasks[use].recipient}
          </label>
        ))}
        {template?.receipts?.map((task) => (
          <label key={task} className="flex items-center gap-2">
            <Checkbox
              checked={receipts.includes(task)}
              onCheckedChange={(checked) =>
                setReceipts(
                  checked ? [...receipts, task] : receipts.filter((item) => item !== task),
                )
              }
            />
            {tasks[task].title} receipt · {tasks[task].recipient}
          </label>
        ))}
      </fieldset>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={
            !value.trim() ||
            (value.trim() === detail.samples[0] &&
              receipts.length === (detail.receipts?.length ?? 0) &&
              receipts.every((task) => detail.receipts?.includes(task)) &&
              uses.length === detail.uses.length &&
              uses.every((use) => detail.uses.includes(use)))
          }
          onClick={() =>
            onSave({
              ...detail,
              receipts,
              uses,
              samples: [value.trim()],
            })
          }
        >
          Save changes
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function Preferences({ book, save, task }: EditorProps & { task: Task }) {
  const [text, setText] = useState("");
  const [selected, setSelected] = useState("");
  const linked = book.details.filter(
    (detail) => detail.field === "Email" && detail.uses.includes(task),
  );
  const options = text.trim() ? proposeEmail(book, task, text) : linked;
  const current = book.details.find((detail) => detail.id === book.preferredEmail[task]);
  const proposed =
    text.trim() && options?.length === 1
      ? options[0]
      : options?.find((detail) => detail.id === selected);
  const example =
    linked.length > 1 && linked.every((item) => item.label.endsWith(" University"))
      ? "university"
      : (linked[0]?.label ?? "university");
  const suggestion = "Use my " + example + " email for " + tasks[task].title;
  function update(value: string) {
    setText(value);
    setSelected("");
  }
  function remember(id?: string) {
    const preferredEmail = { ...book.preferredEmail };
    if (id) preferredEmail[task] = id;
    else delete preferredEmail[task];
    save({ ...book, preferredEmail });
    update("");
  }
  return (
    <SettingsSection title="Email preference" description="You still approve each fill.">
      <SettingsRow
        title={current?.label ?? "No preference yet"}
        description={
          current
            ? current.uses.includes(task)
              ? current.samples[0]
              : "Unlinked. Choose another address or clear this preference."
            : "You can always choose a different address once."
        }
        control={
          current && (
            <Button size="sm" variant="outline" onClick={() => remember()}>
              Clear preference
            </Button>
          )
        }
      />
      <SettingsRow
        title="Which email should Scient suggest?"
        description={"Try “" + suggestion + "”."}
        control={
          <Button size="compact" variant="outline" onClick={() => update(suggestion)}>
            Try example
          </Button>
        }
      >
        <div className="space-y-3 py-3">
          <Textarea
            rows={1}
            aria-label="Email preference"
            placeholder="Use my … email"
            autoComplete="off"
            maxLength={120}
            value={text}
            onChange={(event) => update(event.target.value)}
          />
          <div aria-live="polite" className="space-y-2 text-sm">
            {!options ? (
              <p>Choose an address or try the example above.</p>
            ) : !options.length ? (
              <p>No matching address is linked to this task.</p>
            ) : (
              <RadioGroup
                aria-label="Suggested email"
                value={proposed?.id ?? ""}
                onValueChange={(value) => setSelected(String(value))}
              >
                {options.map((detail) => (
                  <label key={detail.id} className="flex items-center gap-2">
                    <Radio value={detail.id} />
                    <span className="min-w-0 wrap-anywhere">
                      {detail.label} · {detail.samples[0]}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            )}
            {proposed && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>
                  {current && current.id !== proposed.id && (
                    <>
                      Replace <strong>{current.samples[0]}</strong> with{" "}
                    </>
                  )}
                  {!current && "Suggest "}
                  {current?.id === proposed.id && "Already suggesting "}
                  <strong>{proposed.samples[0]}</strong> for {tasks[task].title} at{" "}
                  {tasks[task].recipient}.
                </p>
                <Button
                  size="sm"
                  disabled={current?.id === proposed.id}
                  onClick={() => remember(proposed.id)}
                >
                  <CheckIcon /> Confirm preference
                </Button>
              </div>
            )}
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
