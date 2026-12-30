import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppTalkStatus } from "@t3tools/contracts/scient/whatsapp";
import { T, useGT, useMessages } from "gt-react";
import {
  TriangleAlertIcon,
  MessageCircleIcon,
  UsersIcon,
  ChevronRightIcon,
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  BellIcon,
  NotebookPenIcon,
  ListChecksIcon,
  AtSignIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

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
import { Spinner } from "../../components/ui/spinner";
import { Switch } from "../../components/ui/switch";

import { useAtomCommand } from "../../state/use-atom-command";
import { CardRow, DetailSection } from "./ExtensionDetailPages";
import { ActionError } from "./ExtensionsFeedback";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import {
  ChatDialog,
  ChatIcon,
  ConnectDialog,
  type Choice,
  hint,
  Picker,
  type Run,
  type TalkAction,
  type TalkThread,
  ThreadPicker,
  useChatSummary,
} from "./WhatsAppConnections";
import { whatsAppFailureMessage } from "./whatsAppFailure";
import { useProjects } from "../../state/entities";
import { whatsAppTalk } from "./whatsAppTalkState";

/** Answers that leave out part of the status, so they never replace it. */
const partialAnswers: ReadonlySet<TalkAction> = new Set(["groups", "people"]);

/** What the owner needs to know before @scient answers in chats shared with others. */
function AnswersWhereYouAsk({
  direct,
  ownLinked,
}: {
  readonly direct: boolean;
  readonly ownLinked: boolean;
}) {
  return !ownLinked ? (
    <T>Tag Scient in any group it's in. Reply or follow up within 3 minutes to continue.</T>
  ) : direct ? (
    <T>
      Scient answers from its own number where it's a member, and from yours elsewhere. Reply or
      follow up within 3 minutes to continue.
    </T>
  ) : (
    <T>
      Type <code>@scient</code> anywhere in your message. Scient answers there from your number.
      Reply directly or follow up within 3 minutes. Only you can ask, unless you let others.
    </T>
  );
}

/** Moves the owner's private chat, or gives it another thread. */
function MoveHome({
  environmentId,
  ownLinked,
  talk,
  busy,
  error,
  run,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly ownLinked: boolean;
  readonly talk: WhatsAppTalkStatus;
  readonly busy: TalkAction | null;
  readonly error: string | null;
  readonly run: Run;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const projects = talk.projects ?? [];
  const agents = talk.agents ?? [];
  const [selected, setSelected] = useState<TalkThread | undefined>(() =>
    talk.threads.find((t) => t.id === talk.threadId),
  );
  const [create, setCreate] = useState(false);
  const [step, setStep] = useState<"setup" | "threads" | "groups">("setup");
  const [project, setProject] = useState(
    selected?.projectId === talk.homeProjectId ? "" : (selected?.projectId ?? ""),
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
  const [speed, setSpeed] = useState<"balanced" | "fast" | "default">("balanced");
  const [agentId, setAgentId] = useState("");
  const [groups, setGroups] = useState<readonly Choice[]>([]);
  // With a number of its own, Scient already has a private chat with the owner.
  const direct = talk.number?.owner !== undefined;
  const [chat, setChat] = useState(ownLinked ? (talk.chat ?? (direct ? "self" : "new")) : "self");
  const home = projects.find((p) => p.id === project);
  const preferred = agentId || home?.defaultAgent;
  const agent = agents.find((a) => a.id === preferred) ?? agents[0];
  const model =
    agent?.id === home?.defaultAgent && home?.defaultModel ? home.defaultModel : agent?.model;
  const managed = create && !project;
  const responseSpeed = speed === "fast" && !agent?.fast ? "balanced" : speed;
  const self = chat === "self";
  const newGroup = chat === "new";

  const locked = busy !== null;
  const valid = create ? !!agent && (!project || !!home) : !!selected;
  const save = async () => {
    const saved = await run({
      action: "enable",
      chat,
      notify: talk.notify,
      memory: !!talk.memory,
      maintenance: !!talk.maintenance,
      ...(talk.anywhere ? { anywhere: true } : {}),
      ...(!create && selected ? { threadId: selected.id as ThreadId } : {}),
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
    });
    if (saved) onClose();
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
        ? gt`Choose a thread`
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
          {step === "setup" ? (
            <div className="grid min-w-0 gap-4">
              <div className="grid min-w-0 gap-2">
                <p className="text-sm font-medium">
                  <T>Where to talk</T>
                </p>
                <div className="grid min-w-0 gap-1 rounded-xl border p-1">
                  {ownLinked ? (
                    <>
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
                    </>
                  ) : null}
                  <Button
                    variant={self ? "selected" : "ghost"}
                    size="row"
                    disabled={locked}
                    aria-pressed={self}
                    onClick={() => setChat("self")}
                  >
                    <MessageCircleIcon />
                    {direct ? <T>Your chat with Scient</T> : <T>Message Yourself</T>}
                    {self ? <CheckIcon className="ms-auto!" /> : null}
                  </Button>
                </div>
                <p className={hint}>
                  {self && direct ? (
                    <T>Every message you send there goes to Scient.</T>
                  ) : self ? (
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
                      <T>Choose an agent that supports Full access or use an existing thread.</T>
                    </p>
                  ) : null}
                </div>
              ) : null}
              {create ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full justify-between"
                  disabled={locked}
                  onClick={() => setStep("threads")}
                >
                  <T>Use an existing thread</T>
                  <ChevronRightIcon />
                </Button>
              ) : (
                <div className="grid min-w-0 gap-2">
                  <p className="text-sm font-medium">
                    <T>Scient thread</T>
                  </p>
                  <div className="flex items-center gap-2 rounded-lg border px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        <bdi>{selected?.title ?? gt`Unavailable`}</bdi>
                      </p>
                      {selected ? (
                        <p className={hint}>
                          <bdi>{selected.project}</bdi> · {selected.permissions}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      variant="ghost-muted"
                      size="sm"
                      disabled={locked}
                      onClick={() => setStep("threads")}
                    >
                      <T>Change</T>
                    </Button>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    disabled={locked}
                    onClick={() => setCreate(true)}
                  >
                    <T>Create a new assistant</T>
                  </Button>
                </div>
              )}
            </div>
          ) : step === "threads" ? (
            <ThreadPicker
              environmentId={environmentId}
              selected={selected?.id}
              onPick={(t) => {
                setSelected(t);
                setCreate(false);
                setStep("setup");
              }}
            />
          ) : (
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
          )}
          <ActionError message={error} />
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => {
              if (step === "setup") onClose();
              else setStep("setup");
            }}
          >
            {step === "setup" ? (
              gt`Cancel`
            ) : (
              <>
                <ArrowLeftIcon />
                <T>Back</T>
              </>
            )}
          </Button>
          {step === "setup" ? (
            <Button size="sm" disabled={locked || !valid} onClick={() => void save()}>
              {locked ? <Spinner size="sm" /> : null}
              {gt`Save changes`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function WhatsAppTalkSection({
  environmentId,
  ownLinked,
}: {
  readonly environmentId: EnvironmentId;
  /** False when only Scient's own number is linked: there are no groups to talk in then. */
  readonly ownLinked: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { canWrite } = useExtensionsEnvironment();
  const allowed = useAtomValue(whatsAppTalk.permissionAtom(environmentId));
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  const [talk, setTalk] = useState<WhatsAppTalkStatus | null>(null);
  const [busy, setBusy] = useState<TalkAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [openChat, setOpenChat] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const summary = useChatSummary();
  const projects = useProjects();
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
    if (!partialAnswers.has(input.action)) setTalk(result.value);
    return result.value;
  };
  const move = async () => {
    if (await run({ action: "setup" })) setMoving(true);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inspect the linked account once when its settings open
  useEffect(() => {
    if (!permitted || inspected.current === environmentId) return;
    inspected.current = environmentId;
    void send({ environmentId, input: { action: "inspect" } }).then((result) => {
      if (result._tag !== "Success") return setError(whatsAppFailureMessage(result, messages));
      setTalk(result.value);
    });
  }, [environmentId, permitted, send, messages]);
  const starting = talk?.starting === true;
  const refresh = useEffectEvent(() => {
    if (busy) return;
    void send({ environmentId, input: { action: "inspect" } }).then((result) => {
      if (result._tag === "Success") setTalk(result.value);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server turns Talk on after a link; ask until it has
  useEffect(() => {
    if (!starting) return;
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [starting]);
  const conversations = talk?.conversations ?? [];
  const home = conversations.find((c) => c.kind === "home");
  const others = conversations.filter((c) => c.kind !== "home");
  // Chats the owner set up come first. The rest only opened a thread when he asked there.
  const chosen = others.filter((c) => c.linked || c.answers || c.people || c.watch);
  const rows =
    showAll || others.length <= 8
      ? others
      : [...new Set([...chosen, ...others])].slice(0, Math.max(5, chosen.length));
  const shown = conversations.find((c) => c.chat === openChat);
  const first = talk?.threads.find((t) => t.id === talk.threadId);
  const group = talk?.chat !== "self";
  const direct = talk?.number?.owner !== undefined;
  const chatName = home?.name ?? (group ? gt`WhatsApp group` : gt`Message Yourself`);
  const workspaces = [
    { id: "", name: first?.project ?? gt`WhatsApp` },
    ...projects
      .filter((p) => p.environmentId === environmentId && p.id !== first?.projectId)
      .map((p) => ({ id: p.id as string, name: p.title })),
  ];
  const closeDialog = () => {
    setMoving(false);
    setOpenChat(null);
    setConnecting(false);
    setError(null);
  };
  return (
    <DetailSection
      title={gt`Talk to Scient`}
      action={
        permitted && talk && !starting ? (
          <Switch
            aria-label={gt`Talk to Scient`}
            checked={talk.enabled}
            disabled={locked}
            onCheckedChange={(on) => void run({ action: on ? "start" : "disable" })}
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
                {group ? null : (
                  <MutedLine>
                    {direct ? (
                      <T>Write to Scient's number, no tag needed.</T>
                    ) : (
                      <T>Write @scient and your request in Message Yourself.</T>
                    )}
                  </MutedLine>
                )}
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
                      <p className={`${hint} truncate`}>
                        <bdi>{first?.title ?? gt`Unavailable`}</bdi>
                        {first ? (
                          <>
                            {" "}
                            · <bdi>{first.project}</bdi> · {first.permissions}
                          </>
                        ) : null}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={locked}
                      onClick={() => setOpenChat(home?.chat ?? null)}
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
                      onCheckedChange={(notify) => void run({ action: "settings", notify })}
                    />
                  </CardRow>
                  <CardRow>
                    <AtSignIcon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        <T>@scient anywhere</T>
                      </p>
                      <p className={hint}>
                        {!ownLinked ? (
                          <T>
                            Tag Scient in any group it's in. Reply or follow up within 3 minutes to
                            continue.
                          </T>
                        ) : direct ? (
                          <T>
                            Scient answers from its own number where it's a member, and from yours
                            elsewhere. Reply or follow up within 3 minutes to continue.
                          </T>
                        ) : (
                          <T>
                            Scient answers in that chat from your number. Reply or follow up within
                            3 minutes to continue.
                          </T>
                        )}
                      </p>
                    </div>
                    <Switch
                      aria-label={gt`@scient anywhere`}
                      checked={!!talk.anywhere}
                      disabled={locked}
                      onCheckedChange={(anywhere) => void run({ action: "settings", anywhere })}
                    />
                  </CardRow>
                  <CardRow>
                    <NotebookPenIcon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        <T>Chat memory</T>
                      </p>
                      <p className={hint}>
                        <T>Keeps notes from your requests in each chat. Uses model credits.</T>
                      </p>
                    </div>
                    <Switch
                      aria-label={gt`Chat memory`}
                      checked={!!talk.memory}
                      disabled={locked}
                      onCheckedChange={(memory) => void run({ action: "settings", memory })}
                    />
                  </CardRow>
                  {talk.memory ? (
                    <CardRow>
                      <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">
                          <T>Daily review</T>
                        </p>
                        <p className={hint}>
                          <T>Checks follow-ups and tidies the shared notes. Uses model credits.</T>
                        </p>
                      </div>
                      <Switch
                        aria-label={gt`Daily review`}
                        checked={!!talk.maintenance}
                        disabled={locked}
                        onCheckedChange={(maintenance) =>
                          void run({ action: "settings", maintenance })
                        }
                      />
                    </CardRow>
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-3 pt-2">
                  <h3 className="text-sm font-medium">
                    <T>Chats</T>
                  </h3>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() => setConnecting(true)}
                  >
                    <T>Connect a chat</T>
                  </Button>
                </div>
                {others.length ? (
                  <div className="divide-y divide-border overflow-hidden rounded-xl border bg-card">
                    {rows.map((c) => {
                      const thread = talk.threads.find((t) => t.id === c.threadId);
                      const notes = [
                        thread
                          ? c.linked
                            ? `${thread.title} · ${thread.project}`
                            : thread.project
                          : c.threadId
                            ? gt`Unavailable`
                            : null,
                        ...summary(c),
                      ].filter((note) => note !== null);
                      return (
                        <CardRow key={c.chat}>
                          <ChatIcon kind={c.kind} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">
                              <bdi>{c.name}</bdi>
                            </p>
                            {notes.length ? (
                              <p className={`${hint} truncate`}>
                                {notes.map((note, i) => (
                                  <span key={note}>
                                    {i ? " · " : null}
                                    <bdi>{note}</bdi>
                                  </span>
                                ))}
                              </p>
                            ) : null}
                          </div>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={gt`Settings for ${{ name: c.name }}`}
                            disabled={locked}
                            onClick={() => setOpenChat(c.chat)}
                          >
                            <ChevronRightIcon />
                          </Button>
                        </CardRow>
                      );
                    })}
                  </div>
                ) : (
                  <p className={hint}>
                    <T>Chats appear here once you ask Scient in them.</T>
                  </p>
                )}
                {rows.length < others.length ? (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    className="w-fit"
                    onClick={() => setShowAll(true)}
                  >
                    {gt`Show all ${{ count: others.length }}`}
                  </Button>
                ) : null}
                {talk.anywhere && workspaces.length > 1 ? (
                  <div className="flex items-center justify-between gap-4">
                    <p className="text-sm">
                      <T>New chats open in</T>
                    </p>
                    <div className="w-48">
                      <Picker
                        hideLabel
                        label={gt`New chats open in`}
                        items={workspaces}
                        value={talk.workspace ?? ""}
                        disabled={locked}
                        onChange={(id) => void run({ action: "settings", workspace: id || null })}
                      />
                    </div>
                  </div>
                ) : null}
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
                              add people, they see answers and updates. Only you can ask, unless you
                              let others in the chat’s settings.
                            </T>
                          </p>
                        ) : direct ? (
                          <p>
                            <T>
                              Send a message, voice note, photo or file to Scient's number. Add it
                              to a group and mention it there.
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
                          <AnswersWhereYouAsk direct={direct} ownLinked={ownLinked} />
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
                            Send <code>@scient /connect</code> in a chat to choose which Scient
                            thread answers there, in any project.
                          </T>
                        </p>
                        <p>
                          <T>
                            A chat you don’t connect gets a thread of its own. When Scient needs
                            your approval, answer with yes or no in your Scient chat.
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
              <MutedLine>
                {starting || busy === "start" ? (
                  <T>Turning on…</T>
                ) : (
                  <T>
                    Turn on to write to Scient from WhatsApp. It answers only you, with full access
                    to this computer.
                  </T>
                )}
              </MutedLine>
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
          {moving && talk ? (
            <MoveHome
              environmentId={environmentId}
              ownLinked={ownLinked}
              talk={talk}
              busy={busy}
              error={error}
              run={run}
              onClose={closeDialog}
            />
          ) : shown && talk ? (
            <ChatDialog
              key={shown.chat}
              environmentId={environmentId}
              chat={shown}
              threads={talk.threads}
              busy={busy !== null}
              error={error}
              run={run}
              onMove={
                shown.kind === "home"
                  ? () => {
                      setOpenChat(null);
                      void move();
                    }
                  : undefined
              }
              onClose={closeDialog}
            />
          ) : connecting ? (
            <ConnectDialog
              environmentId={environmentId}
              busy={busy !== null}
              error={error}
              run={run}
              onClose={closeDialog}
            />
          ) : (
            <ActionError message={error} />
          )}
        </>
      )}
    </DetailSection>
  );
}
