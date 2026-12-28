/* oxlint-disable t3code/no-untranslated-copy -- Development-only English scenario. Its sample requests, controls and local phrase matcher share one vocabulary. */
import { ArrowLeftIcon, RotateCcwIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { EnglishInterfaceScope } from "~/scient/bidi/EnglishInterfaceScope";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { NativeSelect } from "~/components/ui/select";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Details, Preferences } from "./ManageDetails";
import { Request } from "./Request";
import { initialBook, type Book, type FilledForm } from "./choices";
import { profiles, tasks, type Profile, type Task } from "./examples";

export default function PersonalDetails({ onBack }: { onBack?: () => void }) {
  const [session, setSession] = useState(0);
  // Omit the real machine picker. This page has no environment to read or change.
  return (
    <EnglishInterfaceScope>
      <div dir="ltr" lang="en" className="flex-1 overflow-y-auto" data-settings-page-scroll>
        <Demo onBack={onBack} key={session} reset={() => setSession(session + 1)} />
      </div>
    </EnglishInterfaceScope>
  );
}

function Demo({ reset, onBack }: { reset: () => void; onBack: (() => void) | undefined }) {
  const [tab, setTab] = useState("Request");
  const [task, setTask] = useState<Task>("conference");
  const [profile, setProfile] = useState<Profile>("university");
  const [book, setBook] = useState(initialBook);
  const [previous, setPrevious] = useState<Book>();
  const [receipt, setReceipt] = useState<FilledForm>();
  const save = (next: Book) => {
    setPrevious(book);
    setBook(next);
  };
  const context = tasks[task];
  return (
    <WorkspacePageContainer className="gap-5 px-3 sm:px-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {onBack && (
            <Button size="icon-sm" variant="ghost" onClick={onBack} aria-label="Back to Accounts">
              <ArrowLeftIcon />
            </Button>
          )}
          <h1 className="text-lg font-semibold tracking-tight">Personal details</h1>
          <Badge variant="info">Prototype</Badge>
          <div className="ms-auto">
            <Button size="compact" variant="ghost" onClick={reset}>
              <RotateCcwIcon /> <span className="sr-only sm:not-sr-only">Reset demo</span>
            </Button>
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          Fictional details only. The agent and the form are simulated. Leaving resets the demo.
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            aria-label="Personal details views"
            size="segmented"
            value={[tab]}
            onValueChange={([next]) => {
              if (next) setTab(next);
            }}
          >
            {["Request", "Details", "Preferences"].map((name) => (
              <Toggle key={name} value={name}>
                {name}
              </Toggle>
            ))}
          </ToggleGroup>
          {previous && tab !== "Request" && (
            <Button
              size="compact"
              variant="ghost"
              onClick={() => {
                setBook(previous);
                setPrevious(undefined);
              }}
            >
              <Undo2Icon /> Undo last edit
            </Button>
          )}
        </div>
      </header>
      {tab === "Details" ? (
        <Details book={book} save={save} />
      ) : (
        <>
          <SettingsSection title="Example task" hideTitle>
            <SettingsRow
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {context.recipient} <Badge variant="secondary">{context.role}</Badge>
                </span>
              }
              description={context.request}
              control={
                <div className="w-full @min-[32rem]/settings-row:w-60">
                  <NativeSelect
                    aria-label="Example task"
                    value={task}
                    onChange={(event) => setTask(event.target.value as Task)}
                  >
                    {Object.entries(tasks).map(([key, example]) => (
                      <option key={key} value={key}>
                        {example.title}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              }
            />
            {tab === "Request" && (
              <SettingsRow
                title="Signed in as"
                description="Switching profiles clears this request. Contact preferences stay the same."
                descriptionSize="compact"
                control={
                  <NativeSelect
                    aria-label="Signed in as"
                    value={profile}
                    onChange={(event) => setProfile(event.target.value as Profile)}
                  >
                    {Object.entries(profiles).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </NativeSelect>
                }
              />
            )}
          </SettingsSection>
          {/* Leaving this request discards the entire draft, metadata grant and filled form. */}
          {tab === "Request" ? (
            <Request
              key={task + profile}
              profile={profile}
              task={task}
              book={book}
              onSubmit={setReceipt}
            />
          ) : (
            <Preferences key={task} task={task} book={book} save={save} />
          )}
        </>
      )}
      {receipt && (
        <SettingsSection title="Last simulated submission">
          <SettingsRow
            title={tasks[receipt.task].title}
            description={receipt.recipient + " · " + profiles[receipt.profile]}
            status={receipt.values
              .map(({ field, value }) => (field === "Government ID" ? "Protected ID" : value))
              .join(" · ")}
          />
        </SettingsSection>
      )}
    </WorkspacePageContainer>
  );
}
