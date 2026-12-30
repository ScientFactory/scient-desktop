import { DirectionProvider } from "@base-ui/react/direction-provider";
import { OTPField } from "@base-ui/react/otp-field";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppTalkCommand, WhatsAppTalkStatus } from "@t3tools/contracts/scient/whatsapp";
import { T, useGT, useMessages } from "gt-react";
import {
  TriangleAlertIcon,
  MessageCircleIcon,
  UsersIcon,
  XIcon,
  ChevronRightIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  BellIcon,
  NotebookPenIcon,
  AtSignIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Alert, AlertDescription } from "../../components/ui/alert";
import {
  Dialog,
  DialogHeader,
  DialogTrigger,
  DialogTitle,
  DialogPanel,
  DialogPopup,
  DialogFooter,
} from "../../components/ui/dialog";
import { Button } from "../../components/ui/button";

import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { Switch } from "../../components/ui/switch";

import { useAtomCommand } from "../../state/use-atom-command";
import { CardRow, DetailSection } from "./ExtensionDetailPages";
import { ActionError } from "./ExtensionsFeedback";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import { whatsAppFailureMessage } from "./whatsAppFailure";
import { whatsAppTalk } from "./whatsAppTalkState";

type TalkThread = WhatsAppTalkStatus["threads"][number];
type TalkAction = WhatsAppTalkCommand["action"];
type Run = (input: WhatsAppTalkCommand) => Promise<WhatsAppTalkStatus | null>;
type Choice = { readonly id: string; readonly name: string };
const hint = "text-xs leading-5 text-muted-foreground";

function Picker({
  label,
  items,
  value,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly items: readonly Choice[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <Select
        value={value}
        disabled={disabled || !items.length}
        onValueChange={(v) => {
          if (v !== null) onChange(v);
        }}
      >
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue>
            {(v: string | null) => items.find((i) => i.id === v)?.name ?? gt`Choose…`}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="start" alignItemWithTrigger={false}>
          {items.map((item) => (
            <SelectItem key={item.id} value={item.id}>
              <bdi>{item.name}</bdi>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function ThreadPicker({
  environmentId,
  projects,
  initial,
  selected,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly Choice[];
  readonly initial: string;
  readonly selected: readonly TalkThread[];
  readonly onPick: (thread: TalkThread) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [project, setProject] = useState(initial);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ query: string; data: WhatsAppTalkStatus } | null>(null);
  const result = page?.data;
  const stale = page?.query !== query;
  const [error, setError] = useState<string | null>(null);
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  function reset(next = 0) {
    setOffset(next);
    setPage(null);
    setError(null);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce server searches and ignore responses after the user changes page or query
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(
      () => {
        void send({
          environmentId,
          input: { action: "search", projectId: project, query, offset },
        }).then((response) => {
          if (!current) return;
          if (response._tag === "Success") setPage({ query, data: response.value });
          else setError(whatsAppFailureMessage(response, messages));
        });
      },
      query ? 200 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [environmentId, project, query, offset, send, messages]);
  return (
    <div className="grid gap-3">
      <Picker
        label={gt`Project`}
        value={project}
        items={projects}
        onChange={(v) => {
          if (v !== project) {
            setProject(v);
            reset();
          }
        }}
        disabled={false}
      />
      <Input
        type="search"
        autoFocus
        aria-label={gt`Search conversations`}
        placeholder={gt`Search conversations`}
        maxLength={200}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOffset(0);
          setError(null);
        }}
      />
      <ActionError message={error} />
      <div className="flex items-center justify-between gap-2">
        <span className={hint}>{query ? gt`Search results` : gt`Recent conversations`}</span>
        {offset > 0 || result?.more ? (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={!offset}
              onClick={() => reset(offset - 10)}
            >
              <T>Previous</T>
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={stale || !result?.more}
              onClick={() => reset(offset + 10)}
            >
              <T>Next</T>
            </Button>
          </div>
        ) : null}
      </div>
      <div className="max-h-72 overflow-y-auto" key={offset}>
        {!result && !error ? <Spinner size="md" tone="muted" /> : null}
        {result && !result.threads.length ? (
          <p className={hint}>
            <T>No conversations found in this project.</T>
          </p>
        ) : null}
        {result?.threads.map((t) => (
          <Button
            key={t.id}
            variant="ghost"
            size="row"
            className="text-start"
            disabled={stale || selected.some((s) => s.id === t.id)}
            onClick={() => onPick(t)}
          >
            <span className="grid min-w-0 gap-0.5">
              <bdi className="truncate">{t.title}</bdi>
              <span className={hint}>{t.permissions}</span>
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
}

/** What the owner needs to know before @scient answers in chats shared with others. */
function AnswersWhereYouAsk() {
  return (
    <T>
      Type <code>@scient</code> anywhere in your message. Scient answers there from your number.
      Reply directly or follow up within 3 minutes. Only you can start a task.
    </T>
  );
}

type SetupOption = "notify" | "anywhere" | "setup";

function TalkSetup({
  option,
  environmentId,
  talk,
  busy,
  error,
  run,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly option: SetupOption;
  readonly talk: WhatsAppTalkStatus;
  readonly busy: TalkAction | null;
  readonly error: string | null;
  readonly run: Run;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const projects = talk.projects ?? [];
  const agents = talk.agents ?? [];
  const suggested =
    !talk.enabled && talk.suggestedThreadId
      ? talk.threads.find((t) => t.id === talk.suggestedThreadId)
      : undefined;
  const [selected, setSelected] = useState(() =>
    suggested
      ? [suggested]
      : talk.threadIds.flatMap((id) => talk.threads.filter((t) => t.id === id)),
  );
  const [create, setCreate] = useState(!talk.enabled && !suggested);
  const [step, setStep] = useState<"setup" | "threads" | "groups" | "verify">("setup");
  const [customize, setCustomize] = useState(talk.enabled || (!agents.length && !suggested));
  const [project, setProject] = useState(
    selected[0]?.projectId === talk.homeProjectId ? "" : (selected[0]?.projectId ?? ""),
  );
  const otherProjects = projects.filter((p) => p.id !== talk.homeProjectId);
  const dedicated = projects.find((p) => p.id === talk.homeProjectId)?.name ?? "WhatsApp";
  const destinations = [
    {
      id: "",
      name: otherProjects.some((p) => p.name === dedicated) ? gt`WhatsApp (dedicated)` : dedicated,
    },
    ...otherProjects,
  ];
  const [memory, setMemory] = useState(talk.memory ?? create);
  const [maintenance, setMaintenance] = useState(talk.maintenance ?? false);
  const [speed, setSpeed] = useState<"balanced" | "fast" | "default">("balanced");
  const [agentId, setAgentId] = useState("");
  const [groups, setGroups] = useState<readonly Choice[]>([]);
  const [chat, setChat] = useState(talk.chat ?? "new");
  const [anywhere, setAnywhere] = useState(
    option === "anywhere" || !!talk.anywhere || !talk.enabled,
  );
  const [notify, setNotify] = useState(!talk.enabled || option === "notify" || talk.notify);
  const [code, setCode] = useState("");
  const [codeEntry, setCodeEntry] = useState(0);
  const codeId = useId();
  const codeLabel = gt`Verification code`;
  const home = projects.find((p) => p.id === project);
  const preferred = agentId || home?.defaultAgent;
  const agent = agents.find((a) => a.id === preferred) ?? agents[0];
  const model =
    agent?.id === home?.defaultAgent && home?.defaultModel ? home.defaultModel : agent?.model;
  const managed = create
    ? !project
    : !!talk.homeProjectId && selected[0]?.projectId === talk.homeProjectId;
  const responseSpeed = speed === "fast" && !agent?.fast ? "balanced" : speed;
  const memoryChoice = managed ? (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-4">
      <div>
        <p className="text-sm font-medium">
          <T>Chat memory</T>
        </p>
        <p className={hint}>
          <T>
            After 15 minutes of inactivity, review new requests in each chat. Uses model credits.
          </T>
        </p>
      </div>
      <Switch
        aria-label={gt`Chat memory`}
        checked={memory}
        disabled={busy !== null}
        onCheckedChange={setMemory}
      />
    </div>
  ) : null;
  const self = chat === "self";
  const newGroup = chat === "new";

  const locked = busy !== null;
  const valid = create ? !!agent && (!project || !!home) : selected.length > 0;
  const resetCode = () => {
    setCode("");
    setCodeEntry((entry) => entry + 1);
  };
  const sendCode = async () => {
    if (
      await run({
        action: "test",
        chat,
        ...(anywhere ? { anywhere: true } : {}),
      })
    ) {
      resetCode();
      setStep("verify");
    }
  };
  const submitting = useRef(false);
  const enable = async (digits = code) => {
    if (locked || submitting.current || (!talk.verified && digits.length !== 6)) return;
    submitting.current = true;
    if (
      await run({
        action: "enable",
        chat,
        ...(talk.verified ? {} : { code: digits }),
        notify,
        ...(managed ? { memory, maintenance: memory && maintenance } : {}),
        ...(anywhere ? { anywhere: true } : {}),
        threadIds: selected.map((t) => t.id),
        reviews: selected.map((t) => t.review),
        ...(create && agent && model
          ? {
              assistant: {
                projectId: project || null,
                ...(managed ? { speed: responseSpeed } : {}),
                agentId: agent.id,
                model,
                runtimeMode: "full-access",
              },
            }
          : {}),
      }).finally(() => {
        submitting.current = false;
      })
    ) {
      onClose();
    } else {
      resetCode();
    }
  };
  const enterCode = (value: string) => {
    setCode(value);
    if (value.length === 6) void enable(value);
  };
  const groupPicker = async () => {
    setStep("groups");
    const response = await run({ action: "groups" });
    if (response) setGroups(response.chats.filter((c) => c.id !== "self"));
  };
  const title =
    step === "groups"
      ? gt`Dedicated WhatsApp group`
      : step === "threads"
        ? gt`Choose a conversation`
        : step === "verify"
          ? gt`Verify WhatsApp`
          : gt`Talk to Scient`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !locked) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {step === "setup" && !customize ? (
            <div className="grid gap-4">
              <p className="text-sm">
                <T>Ask about any project, continue a conversation or start a task from WhatsApp.</T>
              </p>
              <div className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
                <CardRow>
                  <UsersIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div>
                    <p className="text-sm font-medium">
                      <T>New Scient group</T>
                    </p>
                    <p className={hint}>
                      <T>Starts with only you. Ask and get replies here.</T>
                    </p>
                  </div>
                </CardRow>
                <CardRow>
                  <MessagesSquareIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {suggested?.title ?? gt`WhatsApp assistant`}
                    </p>
                    <p className={hint}>
                      {suggested ? (
                        <>
                          <bdi>{suggested.project}</bdi> · {suggested.permissions}
                        </>
                      ) : (
                        <>
                          <T>WhatsApp project</T> · {agent?.name} · <T>Full access</T>
                        </>
                      )}
                    </p>
                  </div>
                </CardRow>
                <CardRow>
                  <BellIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div>
                    <p className="text-sm font-medium">
                      <T>Notifications on</T>
                    </p>
                    <p className={hint}>
                      <T>Get scheduled results where you asked and alerts in your Scient chat.</T>
                    </p>
                  </div>
                </CardRow>
                <CardRow>
                  <AtSignIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      <T>@scient anywhere</T>
                    </p>
                    <p className={hint}>
                      <AnswersWhereYouAsk />
                    </p>
                  </div>
                  <Switch
                    aria-label={gt`@scient anywhere`}
                    checked={anywhere}
                    disabled={locked}
                    onCheckedChange={setAnywhere}
                  />
                </CardRow>
                {memoryChoice ? (
                  <CardRow>
                    <NotebookPenIcon className="size-4 shrink-0 text-muted-foreground" />
                    {memoryChoice}
                  </CardRow>
                ) : null}
              </div>
              <p className={hint}>
                {suggested ? (
                  <T>This conversation keeps its current permissions.</T>
                ) : (
                  <T>
                    With Full access, the assistant can edit files and run commands without asking
                    you first.
                  </T>
                )}{" "}
                <T>Anyone using your WhatsApp can give it instructions.</T>
              </p>
            </div>
          ) : step === "setup" ? (
            <div className="grid min-w-0 gap-4">
              <div className="grid min-w-0 gap-2">
                <p className="text-sm font-medium">
                  <T>Where to talk</T>
                </p>
                <div className="grid min-w-0 gap-1 rounded-xl border p-1">
                  <Button
                    variant={newGroup ? "selected" : "ghost"}
                    size="row"
                    disabled={locked}
                    aria-pressed={newGroup}
                    onClick={() => setChat("new")}
                  >
                    <UsersIcon />
                    <T>New Scient group</T>
                    {newGroup ? <CheckIcon className="ms-auto!" /> : null}
                  </Button>
                  <Button
                    variant={!newGroup && !self ? "selected" : "ghost"}
                    size="row"
                    disabled={locked}
                    aria-pressed={!newGroup && !self}
                    onClick={() => void groupPicker()}
                    className="min-w-0"
                  >
                    <UsersIcon />
                    {newGroup || self ? (
                      <T>Use an existing solo group</T>
                    ) : (
                      <bdi className="truncate">
                        {[...groups, ...talk.chats].find((g) => g.id === chat)?.name ??
                          gt`Solo group`}
                      </bdi>
                    )}
                    <ChevronRightIcon className="ms-auto!" />
                  </Button>
                  <Button
                    variant={self ? "selected" : "ghost"}
                    size="row"
                    disabled={locked}
                    aria-pressed={self}
                    onClick={() => setChat("self")}
                  >
                    <MessageCircleIcon />
                    <T>Message Yourself</T>
                    {self ? <CheckIcon className="ms-auto!" /> : null}
                  </Button>
                </div>
                <p className={hint}>
                  {self ? (
                    <T>
                      Start with <code>@scient</code> or reply to a Scient message.
                    </T>
                  ) : newGroup ? (
                    <T>
                      Scient creates a group with only you in it. Just send a message there to get a
                      reply.
                    </T>
                  ) : (
                    <T>Every new message you send in this group goes to Scient.</T>
                  )}
                </p>
              </div>
              {create ? (
                <div className="grid min-w-0 gap-3">
                  <div>
                    <p className="text-sm font-medium">
                      <T>New WhatsApp assistant</T>
                    </p>
                    <p className={hint}>
                      <T>
                        With Full access, the assistant can edit files and run commands without
                        asking you first.
                      </T>
                    </p>
                  </div>
                  <div className="grid min-w-0 grid-cols-2 gap-3">
                    <Picker
                      label={gt`Project`}
                      items={destinations}
                      value={project}
                      onChange={(v) => {
                        setProject(v);
                        setAgentId("");
                      }}
                      disabled={locked}
                    />
                    <Picker
                      label={gt`Agent`}
                      items={agents}
                      value={agent?.id ?? ""}
                      onChange={setAgentId}
                      disabled={locked}
                    />
                  </div>
                  {agent && managed ? (
                    <div className="grid gap-1.5">
                      <Picker
                        label={gt`Response speed`}
                        items={[
                          { id: "balanced", name: gt`Balanced` },
                          ...(agent.fast ? [{ id: "fast", name: gt`Fast` }] : []),
                          { id: "default", name: gt`Use agent defaults` },
                        ]}
                        value={responseSpeed}
                        onChange={(v) => setSpeed(v === "fast" || v === "default" ? v : "balanced")}
                        disabled={locked}
                      />
                      <p className={hint}>
                        {responseSpeed === "fast" ? (
                          <T>Fast mode may use more credits.</T>
                        ) : responseSpeed === "balanced" ? (
                          <T>Uses medium reasoning when available.</T>
                        ) : null}
                      </p>
                    </div>
                  ) : null}
                  {!agent ? (
                    <p className={hint}>
                      <T>
                        Choose an agent that supports Full access or use an existing conversation.
                      </T>
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div className="grid min-w-0 gap-2">
                {!create ? (
                  <p className="text-sm font-medium">
                    <T>Connected conversations</T>
                  </p>
                ) : null}
                {talk.threadIds.some((id) => !talk.threads.some((t) => t.id === id)) ? (
                  <p className={hint}>
                    <T>Unavailable conversations will be removed when you save.</T>
                  </p>
                ) : null}
                {selected.length ? (
                  <div className="max-h-48 divide-y overflow-y-auto rounded-lg border">
                    {selected.map((t, i) => (
                      <div key={t.id} className="flex items-center gap-2 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            <bdi>{t.title}</bdi>
                          </p>
                          <p className={hint}>
                            <bdi>{t.project}</bdi> · {t.permissions}
                          </p>
                        </div>
                        {i === 0 ? (
                          <span className={hint}>
                            <T>Default</T>
                          </span>
                        ) : (
                          <Button
                            variant="ghost-muted"
                            size="sm"
                            disabled={locked}
                            onClick={() =>
                              setSelected([t, ...selected.filter((s) => s.id !== t.id)])
                            }
                          >
                            <T>Make default</T>
                          </Button>
                        )}
                        <Button
                          variant="ghost-muted"
                          size="icon-sm"
                          aria-label={gt`Remove ${{ title: t.title }}`}
                          disabled={locked}
                          onClick={() => setSelected(selected.filter((s) => s.id !== t.id))}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {projects.length > 0 && selected.length < 24 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full justify-between"
                    disabled={locked}
                    onClick={() => setStep("threads")}
                  >
                    {create || !selected.length
                      ? gt`Use an existing conversation`
                      : gt`Add another conversation`}
                    <ChevronRightIcon />
                  </Button>
                ) : null}
                {!create && !selected.length ? (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    disabled={locked}
                    onClick={() => setCreate(true)}
                  >
                    <T>Create a new assistant</T>
                  </Button>
                ) : null}
              </div>
              {memoryChoice}
              {managed && memory ? (
                <div className="flex items-center justify-between gap-4 border-t pt-4">
                  <div>
                    <p className="text-sm font-medium">
                      <T>Daily review</T>
                    </p>
                    <p className={hint}>
                      <T>
                        Check follow-ups and organize changed shared notes. Repeated reply
                        preferences may apply across chats. Uses model credits.
                      </T>
                    </p>
                  </div>
                  <Switch
                    aria-label={gt`Daily review`}
                    checked={maintenance}
                    disabled={locked}
                    onCheckedChange={setMaintenance}
                  />
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-4 border-t pt-4">
                <div>
                  <p className="text-sm font-medium">
                    <T>@scient anywhere</T>
                  </p>
                  <p className={hint}>
                    <AnswersWhereYouAsk />
                  </p>
                </div>
                <Switch
                  aria-label={gt`@scient anywhere`}
                  checked={anywhere}
                  disabled={locked}
                  onCheckedChange={setAnywhere}
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium">
                    <T>Notifications</T>
                  </p>
                  <p className={hint}>
                    <T>Get scheduled results where you asked and alerts in your Scient chat.</T>
                  </p>
                </div>
                <Switch
                  aria-label={gt`Notifications`}
                  checked={notify}
                  disabled={locked}
                  onCheckedChange={setNotify}
                />
              </div>
            </div>
          ) : step === "threads" ? (
            <ThreadPicker
              environmentId={environmentId}
              projects={projects}
              initial={projects.some((p) => p.id === project) ? project : (projects[0]?.id ?? "")}
              selected={selected}
              onPick={(t) => {
                setSelected([...selected, t]);
                setCreate(false);
                setProject(t.projectId === talk.homeProjectId ? "" : t.projectId);
                setStep("setup");
              }}
            />
          ) : step === "groups" ? (
            <div className="grid gap-3">
              <p className={hint}>
                <T>
                  Only groups with you as the sole member appear here. If one is missing, send a
                  message in it from your phone and try again.
                </T>
              </p>
              {locked ? (
                <Spinner size="md" tone="muted" />
              ) : !groups.length && !error ? (
                <p className={hint}>
                  <T>No solo groups found.</T>
                </p>
              ) : null}
              <div className="max-h-64 overflow-y-auto">
                {groups.map((group) => (
                  <Button
                    key={group.id}
                    disabled={locked}
                    variant="ghost"
                    className="w-full justify-start"
                    onClick={() => {
                      setChat(group.id);
                      setStep("setup");
                    }}
                  >
                    <UsersIcon />
                    <bdi className="truncate">{group.name}</bdi>
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid gap-4">
              <p className="text-sm">
                <T>Enter the code from Message Yourself within five minutes.</T>
              </p>
              <DirectionProvider direction="ltr">
                <label className="sr-only" htmlFor={codeId}>
                  {codeLabel}
                </label>
                <OTPField.Root
                  key={codeEntry}
                  id={codeId}
                  dir="ltr"
                  length={6}
                  value={code}
                  disabled={locked}
                  onValueChange={enterCode}
                  onPasteCapture={(event) => {
                    // A complete code replaces all six digits even when pasted mid-entry.
                    const text = event.clipboardData.getData("text/plain");
                    // WhatsApp can prepend a timestamp when copying a message.
                    const codes = text.match(/(?<!\d)\d{6}(?!\d)/g);
                    const digits = codes?.length === 1 ? codes[0] : text.replace(/\D/g, "");
                    if (!digits || digits.length < 6) return;
                    event.preventDefault();
                    if (locked || digits.length !== 6) return;
                    enterCode(digits);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    if (code.length === 6 && !locked && !event.repeat) void enable();
                  }}
                  className="mx-auto flex w-full max-w-[19.5rem] gap-2 py-1"
                >
                  {[1, 2, 3, 4, 5, 6].map((position) => (
                    <OTPField.Input
                      key={position}
                      aria-label={position === 1 ? undefined : `${codeLabel} ${position}/6`}
                      autoFocus={position === 1}
                      className="h-13 w-0 min-w-0 flex-1 rounded-lg border border-input bg-background text-center text-2xl font-semibold text-foreground tabular-nums shadow-xs/5 outline-none transition-shadow nth-of-type-4:ms-2 focus:border-ring focus:ring-3 focus:ring-inset focus:ring-ring/20 disabled:opacity-60 disabled:selection:bg-transparent dark:bg-input/32"
                    />
                  ))}
                </OTPField.Root>
              </DirectionProvider>
              <p className="text-center text-xs leading-5 text-muted-foreground">
                {newGroup ? (
                  <T>The last digit creates your group and turns on Scient.</T>
                ) : talk.enabled ? (
                  <T>The last digit saves your changes.</T>
                ) : (
                  <T>The last digit turns on Scient.</T>
                )}
              </p>
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={locked}
                onClick={() => void sendCode()}
              >
                <T>Send a new code</T>
              </Button>
            </div>
          )}
          <ActionError message={error} />
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => {
              if (step === "setup" && !customize) setCustomize(true);
              else if (step === "setup") onClose();
              else setStep("setup");
            }}
          >
            {step === "setup" ? (
              customize ? (
                gt`Cancel`
              ) : (
                gt`Customize`
              )
            ) : (
              <>
                <ArrowLeftIcon />
                <T>Back</T>
              </>
            )}
          </Button>
          {step === "setup" ? (
            <Button
              size="sm"
              disabled={locked || !valid}
              onClick={() => void (talk.verified ? enable() : sendCode())}
            >
              {locked ? <Spinner size="sm" /> : null}
              {!talk.verified
                ? customize
                  ? gt`Send verification code`
                  : gt`Continue`
                : talk.enabled
                  ? gt`Save changes`
                  : gt`Turn on`}
            </Button>
          ) : null}
          {step === "verify" ? (
            <Button size="sm" disabled={locked || code.length !== 6} onClick={() => void enable()}>
              {busy === "enable" ? <Spinner size="sm" /> : null}
              {newGroup
                ? gt`Create group and turn on`
                : talk.enabled
                  ? gt`Save changes`
                  : gt`Turn on`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function WhatsAppTalkSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const { canWrite } = useExtensionsEnvironment();
  const allowed = useAtomValue(whatsAppTalk.permissionAtom(environmentId));
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  const [talk, setTalk] = useState<WhatsAppTalkStatus | null>(null);
  const [busy, setBusy] = useState<TalkAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SetupOption | null>(null);
  const inspected = useRef<EnvironmentId | null>(null);
  const permitted = canWrite && allowed;
  const locked = !permitted || busy !== null;
  const run: Run = async (input) => {
    setBusy(input.action);
    setError(null);
    const result = await send({ environmentId, input });
    setBusy(null);
    if (result._tag !== "Success") {
      setError(whatsAppFailureMessage(result, messages));
      return null;
    }
    if (input.action !== "groups" && input.action !== "test") setTalk(result.value);
    return result.value;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inspect the linked account once when its settings open
  useEffect(() => {
    if (!permitted || inspected.current === environmentId) return;
    inspected.current = environmentId;
    void send({ environmentId, input: { action: "inspect" } }).then((result) => {
      if (result._tag === "Success") setTalk(result.value);
      else setError(whatsAppFailureMessage(result, messages));
    });
  }, [environmentId, permitted, send, messages]);
  const open = async (option: SetupOption = "setup") => {
    if (await run({ action: "setup" })) setEditing(option);
  };
  const toggle = (option: "notify" | "anywhere", checked: boolean) => {
    if (checked) void open(option);
    else if (talk?.chat) void run({ action: "turnOffOption", chat: talk.chat, option });
  };
  const first = talk?.threads.find((t) => t.id === talk.threadIds[0]);
  const group = talk?.chat !== "self";
  const chatName = group
    ? (talk?.chats.find((c) => c.id === talk.chat)?.name ?? gt`WhatsApp group`)
    : gt`Message Yourself`;
  return (
    <DetailSection
      title={gt`Talk to Scient`}
      action={
        talk?.enabled ? (
          <Switch
            aria-label={gt`Talk to Scient`}
            checked
            disabled={locked}
            onCheckedChange={() => void run({ action: "disable" })}
          />
        ) : null
      }
    >
      {!permitted ? (
        <MutedLine>
          <T>
            Talk to Scient needs permission to change settings, read conversations and run tasks.
          </T>
        </MutedLine>
      ) : (
        <>
          {talk?.problem ? (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>{talk.problem}</AlertDescription>
            </Alert>
          ) : null}
          {talk ? (
            talk.enabled ? (
              <>
                <div className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
                  <CardRow>
                    {group ? (
                      <UsersIcon className="size-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <MessageCircleIcon className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        <bdi>{chatName}</bdi>
                      </p>
                      <p className={hint}>
                        {group ? (
                          <T>Group · Ask and get replies here</T>
                        ) : (
                          <T>
                            Start with <code>@scient</code> or reply to Scient.
                          </T>
                        )}
                      </p>
                    </div>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={gt`Change WhatsApp chat`}
                      disabled={locked}
                      onClick={() => void open()}
                    >
                      <ChevronRightIcon />
                    </Button>
                  </CardRow>
                  <CardRow>
                    <MessagesSquareIcon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        <bdi>{first?.title ?? gt`Unavailable`}</bdi>
                        {talk.threadIds.length > 1 ? " +" + (talk.threadIds.length - 1) : null}
                      </p>
                      {first ? (
                        <p className={hint}>
                          <bdi>{first.project}</bdi> · {first.permissions}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={locked}
                      onClick={() => void open()}
                    >
                      <T>Change</T>
                    </Button>
                  </CardRow>
                  <CardRow>
                    <BellIcon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        <T>Notifications</T>
                      </p>
                      <p className={hint}>
                        <T>Get scheduled results where you asked and alerts in your Scient chat.</T>
                      </p>
                    </div>
                    <Switch
                      aria-label={gt`Notifications`}
                      checked={talk.notify}
                      disabled={locked}
                      onCheckedChange={(checked) => toggle("notify", checked)}
                    />
                  </CardRow>
                  <CardRow>
                    <AtSignIcon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        <T>@scient anywhere</T>
                      </p>
                      <p className={hint}>
                        <T>
                          Scient answers in that chat from your number. Reply or follow up within 3
                          minutes to continue.
                        </T>
                      </p>
                    </div>
                    <Switch
                      aria-label={gt`@scient anywhere`}
                      checked={!!talk.anywhere}
                      disabled={locked}
                      onCheckedChange={(checked) => toggle("anywhere", checked)}
                    />
                  </CardRow>
                </div>
                <Dialog>
                  <DialogTrigger
                    render={<Button size="sm" variant="ghost-muted" className="w-fit max-w-full" />}
                  >
                    <T>How to use Scient on WhatsApp</T>
                    <ArrowUpRightIcon />
                  </DialogTrigger>
                  <DialogPopup className="max-w-md">
                    <DialogHeader>
                      <DialogTitle>
                        <T>How to use Scient on WhatsApp</T>
                      </DialogTitle>
                    </DialogHeader>
                    <DialogPanel>
                      <div className="grid gap-2 text-sm text-muted-foreground">
                        <h3 className="font-medium text-foreground">
                          <T>Send a request</T>
                        </h3>
                        {group ? (
                          <p>
                            <T>
                              Send a message, voice note, photo or file in your Scient group. If you
                              add people, they see answers and updates. Only you can start a task.
                            </T>
                          </p>
                        ) : (
                          <p>
                            <T>
                              Start with <code>@scient</code> or reply to Scient with a message,
                              voice note or file.
                            </T>
                          </p>
                        )}
                        <h3 className="mt-2 font-medium text-foreground">
                          <T>Other chats</T>
                        </h3>
                        <p>
                          <AnswersWhereYouAsk />
                        </p>
                        <h3 className="mt-2 font-medium text-foreground">
                          <T>Conversations and updates</T>
                        </h3>
                        {talk.homeProjectId && first?.projectId === talk.homeProjectId ? (
                          <p>
                            <T>
                              Ask about a project or thread by name. Edit <code>AGENTS.md</code> in
                              the WhatsApp project to personalize your assistant.
                            </T>
                          </p>
                        ) : null}
                        <p>
                          <T>
                            Use <code>@scient /threads</code> to list conversations and{" "}
                            <code>@scient /use 2</code> to switch.
                          </T>
                        </p>
                        <p>
                          <T>
                            Each group and direct chat gets its own conversation in the WhatsApp
                            project.
                          </T>
                        </p>
                        <p>
                          <T>
                            Notifications bring scheduled results back to the chat where you asked.
                            Requests for your attention go to your Scient chat. Desktop replies stay
                            in Scient unless you share them.
                          </T>
                        </p>
                      </div>
                    </DialogPanel>
                  </DialogPopup>
                </Dialog>
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <MutedLine>
                  <T>Send messages, voice notes and files to Scient from WhatsApp.</T>
                </MutedLine>
                <Button size="sm" disabled={locked} onClick={() => void open()}>
                  <T>Set up</T>
                </Button>
              </div>
            )
          ) : error ? (
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={() => void run({ action: "inspect" })}
            >
              <T>Try again</T>
            </Button>
          ) : (
            <Spinner size="md" tone="muted" />
          )}
          {editing && talk ? (
            <TalkSetup
              option={editing}
              environmentId={environmentId}
              talk={talk}
              busy={busy}
              error={error}
              run={run}
              onClose={() => {
                setEditing(null);
                setError(null);
              }}
            />
          ) : (
            <ActionError message={error} />
          )}
        </>
      )}
    </DetailSection>
  );
}
