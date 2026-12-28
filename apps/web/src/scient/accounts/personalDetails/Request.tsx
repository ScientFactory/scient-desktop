/* oxlint-disable t3code/no-untranslated-copy -- Development-only English scenario. Its sample requests, controls and local phrase matcher share one vocabulary. */
import { LockKeyholeIcon, SendIcon } from "lucide-react";
import { useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { NativeSelect } from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import {
  destination,
  agentView,
  preview,
  fillOnce,
  type Book,
  type Choices,
  type FilledForm,
} from "./choices";
import { tasks, type Profile, type Task } from "./examples";

export function Request({
  task,
  profile,
  book,
  onSubmit,
}: {
  task: Task;
  profile: Profile;
  book: Book;
  onSubmit: (receipt: FilledForm) => void;
}) {
  const [request] = useState(() => destination(book, task, profile));
  const [choices, setChoices] = useState<Choices>({});
  const [share, setShare] = useState(false);
  const [state, setState] = useState<"review" | "cancelled" | "submitted" | FilledForm>("review");
  const form = typeof state === "object" ? state : undefined;
  const stage = typeof state === "object" ? "filled" : state;
  const { fields, ready } = preview(book, task, choices);
  const context = tasks[task];
  const closed = stage === "submitted" || stage === "cancelled";
  const outcome = {
    review: "Waiting for you",
    filled: "Form filled",
    submitted: "Submission simulated",
    cancelled: "Request cancelled",
  } as const;
  const agent = agentView(book, task, share, outcome[stage]);
  function finish(result: "submitted" | "cancelled") {
    if (result === "submitted" && form) onSubmit(form);
    setState(result);
    setShare(false);
    setChoices({});
  }
  return (
    <>
      <SettingsSection
        title="What the simulated agent sees"
        icon={<LockKeyholeIcon className="size-4" />}
      >
        <SettingsRow
          compactControl
          title={<span aria-live="polite">{agent.outcome}</span>}
          description={
            share
              ? "Available fields · " + (agent.available.join(", ") || "None")
              : "Field names and values are private."
          }
          control={
            closed ? (
              <Button size="sm" variant="outline" onClick={() => setState("review")}>
                New request
              </Button>
            ) : (
              <label className="flex items-center gap-2 text-sm">
                Share field names <Switch checked={share} onCheckedChange={setShare} />
              </label>
            )
          }
        />
      </SettingsSection>
      {!closed &&
        (form ? (
          <SettingsSection
            title="Simulated form"
            titleAction={<Badge variant="success">Filled once</Badge>}
            description={context.title + " · " + context.recipient}
          >
            {form.values.map(({ field, value }) => (
              <SettingsRow
                key={field}
                title={field}
                control={
                  <div className="w-full @min-[32rem]/settings-row:w-60">
                    <Input
                      aria-label={field}
                      readOnly
                      value={field === "Government ID" ? "Private entry" : value}
                    />
                  </div>
                }
              />
            ))}
            <SettingsRow
              title="Nothing sent"
              description="Submitting here only creates a sample receipt."
              control={
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" onClick={() => finish("cancelled")}>
                    Discard form
                  </Button>
                  <Button size="sm" onClick={() => finish("submitted")}>
                    <SendIcon /> Simulate submit
                  </Button>
                </div>
              }
            />
          </SettingsSection>
        ) : (
          <SettingsSection
            title="Choose what to fill"
            description="Skip any field. Switching tasks or views clears this request."
          >
            {fields.map(({ field, detail, options, preferred, skipped }) => {
              const sensitive = field === "Government ID";
              const reason = sensitive
                ? "Enter this privately. The demo only records your choice."
                : skipped
                  ? field === "Receipt email"
                    ? "Optional · Choose a separate address for receipts."
                    : "Left blank"
                  : detail
                    ? detail.label + (preferred === detail.id ? " · Your preference" : "")
                    : preferred && !options.some((option) => option.id === preferred)
                      ? "Preference unavailable. Choose again or skip."
                      : options.length
                        ? "Choose one or skip this field."
                        : "No linked detail. Link one in Details or skip.";
              return (
                <SettingsRow
                  key={field}
                  title={field}
                  description={reason}
                  descriptionSize="compact"
                  control={
                    <div className="w-full @min-[32rem]/settings-row:w-60">
                      <NativeSelect
                        aria-label={field}
                        value={detail?.id ?? (skipped || sensitive ? "" : "choose")}
                        onChange={(event) =>
                          setChoices({ ...choices, [field]: event.target.value })
                        }
                      >
                        {!detail && !skipped && !sensitive && (
                          <option disabled value="choose">
                            Choose {field.toLowerCase()}
                          </option>
                        )}
                        <option value="">Skip</option>
                        {options.map((option) => (
                          <option key={option.id} value={option.id}>
                            {sensitive ? "Enter ID privately" : option.samples[0]}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                  }
                />
              );
            })}
            <SettingsRow
              title={"Fill for " + context.recipient}
              description="Filling shares these details with the form. Submission is a separate step."
              control={
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" onClick={() => finish("cancelled")}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={!ready}
                    onClick={() => {
                      const filled = fillOnce(request, destination(book, task, profile), choices);
                      if (filled) setState(filled);
                    }}
                  >
                    Fill once
                  </Button>
                </div>
              }
            />
          </SettingsSection>
        ))}
    </>
  );
}
