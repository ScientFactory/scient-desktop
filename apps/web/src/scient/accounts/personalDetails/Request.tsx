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
import { isPrivate, tasks, type Profile, type Task } from "./examples";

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
  const [shared, setShared] = useState<string[]>([]);
  const [state, setState] = useState<"review" | "left" | "cancelled" | "submitted" | FilledForm>(
    "review",
  );
  const form = typeof state === "object" ? state : undefined;
  const stage = typeof state === "object" ? "filled" : state;
  const { fields, ready } = preview(book, task, choices);
  const context = tasks[task];
  const closed = !form && stage !== "review";
  const outcome = {
    review: "Waiting for you",
    filled: "Form filled",
    left: "Filled without submission",
    submitted: "Submission simulated",
    cancelled: "Request cancelled",
  } as const;

  function finish(result: "submitted" | "cancelled") {
    if (result === "submitted" && form) onSubmit(form);
    setState(form && result === "cancelled" ? "left" : result);
    setShare(false);
    setChoices({});
  }
  return (
    <>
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
                    <Input aria-label={field} readOnly value={value} />
                  </div>
                }
              />
            ))}
            <SettingsRow
              title={"Filled on " + context.recipient + " · Awaiting submission"}
              description="Submitting here only creates a sample receipt."
              control={
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" onClick={() => finish("cancelled")}>
                    Leave without submitting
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
            {task === "campus" && (
              <SettingsRow
                title="Private sign-in · campus.example"
                description="A saved password would be used only for sign-in at this site. It stays out of the form and the agent’s view."
                control={<Badge>Simulated</Badge>}
              />
            )}
            {fields.map(({ field, detail, options, other, preferred, skipped }) => {
              const sensitive = isPrivate(field);
              const reason = sensitive
                ? field === "ID"
                  ? "Check which ID the portal needs before choosing. Only the type is simulated."
                  : "Enter this privately. The demo only records your choice."
                : skipped
                  ? field === "Receipt email"
                    ? "Optional · Choose a separate address for receipts."
                    : "Left blank"
                  : detail
                    ? detail.label +
                      (choices[field]
                        ? " · This form only"
                        : preferred === detail.id
                          ? " · Your preference"
                          : " · Suggested for " + context.role.toLowerCase())
                    : preferred && !options.some((option) => option.id === preferred)
                      ? "Preference unavailable. Choose again or skip."
                      : options.length
                        ? "Choose one or skip this field."
                        : "No suggestion. Choose a saved detail or skip.";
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
                            {sensitive
                              ? field === "ID"
                                ? option.label + " ID · Private entry"
                                : "Enter ID privately"
                              : detail === option
                                ? option.samples[0]
                                : option.label + " · " + option.samples[0]}
                          </option>
                        ))}
                        {other.length > 0 && (
                          <optgroup label="Other saved · This form only">
                            {other.map((option) => (
                              <option key={option.id} value={option.id}>
                                {detail === option
                                  ? option.samples[0]
                                  : option.label + " · " + option.samples[0]}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </NativeSelect>
                    </div>
                  }
                />
              );
            })}
            <SettingsRow
              title="Share field names"
              description="Tell the simulated agent which fields you filled. Skipped fields, IDs and values stay private."
              control={
                <Switch aria-label="Share field names" checked={share} onCheckedChange={setShare} />
              }
            />
            <SettingsRow
              title={"Fill for " + context.recipient}
              description="A real site can read these details as soon as you fill them, even if you never submit."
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
                      if (filled) {
                        setShared(agentView(filled, share));
                        setState(filled);
                      }
                    }}
                  >
                    Fill once
                  </Button>
                </div>
              }
            />
          </SettingsSection>
        ))}
      <SettingsSection
        title="What the simulated agent sees"
        icon={<LockKeyholeIcon className="size-4" />}
      >
        <SettingsRow
          compactControl
          title={<span aria-live="polite">{outcome[stage]}</span>}
          description={
            shared.length
              ? "Shared field names · " + shared.join(", ")
              : "Field names and values are private."
          }
          control={
            closed && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setShared([]);
                  setState("review");
                }}
              >
                New request
              </Button>
            )
          }
        />
      </SettingsSection>
    </>
  );
}
