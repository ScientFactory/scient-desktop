/* oxlint-disable t3code/no-untranslated-copy -- Development-only English scenario. Its sample requests, controls and local phrase matcher share one vocabulary. */
import { ArrowLeftIcon, RotateCcwIcon, Undo2Icon, FileInputIcon } from "lucide-react";
import { useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { EnglishInterfaceScope } from "~/scient/bidi/EnglishInterfaceScope";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Details, Preferences } from "./ManageDetails";
import { ChoiceRow } from "./ChoiceRow";
import { Request } from "./Request";
import { initialBook, type Book, type FilledForm } from "./choices";
import { profiles, tasks, type Profile, type Task } from "./examples";

export default function PersonalDetails({ onBack }: { onBack?: () => void }) {
  const [session, setSession] = useState(0);
  return (
    <EnglishInterfaceScope>
      <div dir="ltr" lang="en" className="flex-1 overflow-y-auto" data-settings-page-scroll>
        <Demo onBack={onBack} key={session} reset={() => setSession(session + 1)} />
      </div>
    </EnglishInterfaceScope>
  );
}

function Demo({ reset, onBack }: { reset: () => void; onBack: (() => void) | undefined }) {
  const [view, setView] = useState<"home" | "form" | "preferences">("home");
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
  const home = view === "home";
  const back = home ? onBack : () => setView("home");
  return (
    <WorkspacePageContainer className="gap-5 px-3 sm:px-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {back && (
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={back}
              aria-label={home ? "Back to Accounts" : "Back to Personal details"}
            >
              <ArrowLeftIcon />
            </Button>
          )}
          <h1 className="text-lg font-semibold tracking-tight">
            {home ? "Personal details" : view === "form" ? "Try a form" : "Email preferences"}
          </h1>
          <Badge variant="info">Prototype</Badge>
          {home && (
            <div className="ms-auto">
              <Button size="compact" variant="ghost" onClick={reset}>
                <RotateCcwIcon /> <span className="sr-only sm:not-sr-only">Reset demo</span>
              </Button>
            </div>
          )}
        </div>
        {home ? (
          <>
            <p className="text-sm text-muted-foreground">
              Review what Scient would suggest for a form. Nothing is sent. Edits reset when you
              leave this demo.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setView("form")}>
                <FileInputIcon /> Try a form
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setView("preferences")}>
                Email preferences
              </Button>
              {previous && (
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
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {view === "form"
              ? "Review the suggested details before filling a sample form. Changes here apply once."
              : "Choose which address to suggest for a particular form. You can always change it before filling."}
          </p>
        )}
      </header>
      {home ? (
        <Details book={book} save={save} />
      ) : (
        <>
          <SettingsSection title="Example" hideTitle>
            <ChoiceRow
              title="Form"
              value={context.title + " · " + context.recipient}
              selected={task}
              options={Object.entries(tasks).map(([id, t]) => ({
                id,
                label: t.title,
                hint: t.recipient,
              }))}
              onChoose={(id) => setTask(id as Task)}
            />
            {view === "form" && (
              <ChoiceRow
                title="Example sign-in"
                value={profiles[profile]}
                selected={profile}
                description="Switching accounts clears this form."
                options={Object.entries(profiles).map(([id, label]) => ({ id, label }))}
                onChoose={(id) => setProfile(id as Profile)}
              />
            )}
          </SettingsSection>
          {view === "form" ? (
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
      {receipt && view === "form" && (
        <SettingsSection title="Last simulated submission">
          <SettingsRow
            title={tasks[receipt.task].title}
            description={receipt.recipient + " · " + profiles[receipt.profile]}
            status={receipt.values.map(({ value }) => value).join(" · ")}
          />
        </SettingsSection>
      )}
    </WorkspacePageContainer>
  );
}
