/* oxlint-disable t3code/no-untranslated-copy -- Development-only English scenario. Its sample requests, controls and local phrase matcher share one vocabulary. */
import { CheckIcon, LockKeyholeIcon } from "lucide-react";
import { useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogPopup,
} from "~/components/ui/dialog";
import { Checkbox } from "~/components/ui/checkbox";
import { Textarea } from "~/components/ui/textarea";
import { NativeSelect } from "~/components/ui/select";
import { proposeEmail, type Book } from "./choices";
import { isPrivate, examples, tasks, type Detail, type Task } from "./examples";

interface EditorProps {
  book: Book;
  save: (book: Book) => void;
}

export function Details({ book, save }: EditorProps) {
  const [editing, setEditing] = useState<Detail>();
  return (
    <SettingsSection
      title="Reusable details"
      description="Edit a sample value or unlink a task. Changes apply only to future requests."
    >
      {book.details.map((detail) => (
        <SettingsRow
          key={detail.id}
          title={detail.field === "Name" ? detail.label : detail.label + " · " + detail.field}
          description={
            isPrivate(detail.field) ? (
              <span className="inline-flex items-center gap-1">
                <LockKeyholeIcon className="size-3" /> Hidden
              </span>
            ) : (
              detail.samples[0]
            )
          }
          status={
            [
              ...detail.uses.map((use) => tasks[use].title),
              ...(detail.receipts ?? []).map((task) => tasks[task].title + " receipt"),
            ].join(" · ") || "No linked tasks"
          }
          control={
            <Button
              variant="outline"
              size="compact"
              aria-label={"Edit " + detail.label}
              onClick={() => setEditing(detail)}
            >
              Edit
            </Button>
          }
        />
      ))}
      {editing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditing(undefined);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                {editing.label} · {editing.field}
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <EditDetail
                detail={editing}
                onSave={(next) => {
                  save({
                    ...book,
                    details: book.details.map((item) => (item === editing ? next : item)),
                  });
                  setEditing(undefined);
                }}
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </SettingsSection>
  );
}

function EditDetail({ detail, onSave }: { detail: Detail; onSave: (next: Detail) => void }) {
  const [value, setValue] = useState(detail.samples[0]);
  const [uses, setUses] = useState(detail.uses);
  const [receipts, setReceipts] = useState(detail.receipts ?? []);
  const template = examples.find((item) => item.id === detail.id);
  return (
    <div className="flex flex-col items-start gap-3 py-3 text-sm">
      {detail.samples.length > 1 && (
        <label className="w-full space-y-1">
          <span>Sample value</span>
          <NativeSelect value={value} onChange={(event) => setValue(event.target.value)}>
            {detail.samples.map((sample) => (
              <option key={sample}>{sample}</option>
            ))}
          </NativeSelect>
        </label>
      )}
      <fieldset className="space-y-2">
        <legend>Suggest for</legend>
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
      <Button
        size="sm"
        disabled={
          value === detail.samples[0] &&
          receipts.length === (detail.receipts?.length ?? 0) &&
          receipts.every((task) => detail.receipts?.includes(task)) &&
          uses.length === detail.uses.length &&
          uses.every((use) => detail.uses.includes(use))
        }
        onClick={() =>
          onSave({
            ...detail,
            receipts,
            uses,
            samples: [value, ...detail.samples.filter((sample) => sample !== value)],
          })
        }
      >
        Save changes
      </Button>
    </div>
  );
}

export function Preferences({ book, save, task }: EditorProps & { task: Task }) {
  const [text, setText] = useState("");
  const [selected, setSelected] = useState("");
  const linked = book.details.filter(
    (detail) => detail.field === "Email" && detail.uses.includes(task),
  );
  const options = text.trim()
    ? proposeEmail(book, task, text)
    : linked.filter((detail) => detail.id === selected);
  const current = book.details.find((detail) => detail.id === book.preferredEmail[task]);
  const proposed =
    options?.length === 1 ? options[0] : options?.find((detail) => detail.id === selected);
  const example = task === "billing" ? "finance" : task === "travel" ? "personal" : "university";
  const suggestion = "Use my " + example + " email for " + tasks[task].title.toLowerCase();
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
    <SettingsSection
      title="Email preference"
      description="This choice suggests an address for this task and recipient. You still approve each fill."
    >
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
          <NativeSelect
            aria-label="Suggested email"
            value={text.trim() ? "" : selected}
            onChange={(event) => {
              setText("");
              setSelected(event.target.value);
            }}
          >
            <option value="">Choose an address</option>
            {linked.map((detail) => (
              <option key={detail.id} value={detail.id}>
                {detail.label} · {detail.samples[0]}
              </option>
            ))}
          </NativeSelect>
          <Textarea
            rows={1}
            aria-label="Email preference"
            placeholder="Use my … email"
            autoComplete="off"
            maxLength={120}
            value={text}
            onChange={(event) => update(event.target.value)}
          />
          {(text.trim() || selected) && (
            <div aria-live="polite" className="space-y-2 text-sm">
              {!options ? (
                <p>Try the example or name one address, such as “Use my North University email”.</p>
              ) : !options.length ? (
                <p>No matching address is linked to this task.</p>
              ) : (
                options.length > 1 && (
                  <NativeSelect
                    aria-label="Which university?"
                    value={selected}
                    onChange={(event) => setSelected(event.target.value)}
                  >
                    <option value="" disabled>
                      Which university?
                    </option>
                    {options.map((detail) => (
                      <option key={detail.id} value={detail.id}>
                        {detail.label}
                      </option>
                    ))}
                  </NativeSelect>
                )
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
                    <strong>{proposed.samples[0]}</strong> for {tasks[task].title.toLowerCase()} at{" "}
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
          )}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
