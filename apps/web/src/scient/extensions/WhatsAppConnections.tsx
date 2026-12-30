import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type {
  WhatsAppAnswers,
  WhatsAppAskers,
  WhatsAppTalkCommand,
  WhatsAppTalkStatus,
} from "@t3tools/contracts/scient/whatsapp";
import { T, Var, msg, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, HouseIcon, MessageCircleIcon, UsersIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { create } from "zustand";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import type { MessageResolver } from "../../i18n/messages";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { ActionError } from "./ExtensionsFeedback";
import { whatsAppFailureMessage } from "./whatsAppFailure";
import { readWhatsAppTalkStatus, useWhatsAppTalkStatus, whatsAppTalk } from "./whatsAppTalkState";

export type TalkThread = WhatsAppTalkStatus["threads"][number];
export type Conversation = NonNullable<WhatsAppTalkStatus["conversations"]>[number];
export type TalkAction = WhatsAppTalkCommand["action"];
export type Run = (input: WhatsAppTalkCommand) => Promise<WhatsAppTalkStatus | null>;
export type Choice = { readonly id: string; readonly name: string };
export const hint = "text-xs leading-5 text-muted-foreground";

export function Picker({
  label,
  items,
  value,
  onChange,
  disabled,
  hideLabel,
}: {
  readonly label: string;
  readonly items: readonly Choice[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
  /** Where the row beside it already says what it is. */
  readonly hideLabel?: boolean;
}) {
  const gt = useGT();
  return (
    <div className="grid min-w-0 gap-1.5">
      {hideLabel ? null : <span className="text-sm font-medium">{label}</span>}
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

/** Searches on the server as the user types, ignoring answers to an earlier query. */
function useTalkSearch(environmentId: EnvironmentId, query: string, input: WhatsAppTalkCommand) {
  const messages = useMessages();
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  const [result, setResult] = useState<{
    input: WhatsAppTalkCommand;
    data: WhatsAppTalkStatus;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce server searches and ignore responses after the user changes the query
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(
      () => {
        void send({ environmentId, input }).then((response) => {
          if (!current) return;
          if (response._tag === "Success") {
            setError(null);
            setResult({ input, data: response.value });
          } else setError(whatsAppFailureMessage(response, messages));
        });
      },
      query ? 200 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [environmentId, query, input, send, messages]);
  return { data: result?.data, stale: result?.input !== input, error };
}

export function ThreadPicker({
  environmentId,
  selected,
  disabled = false,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly selected?: string | undefined;
  readonly disabled?: boolean;
  readonly onPick: (thread: TalkThread) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, stale, error } = useTalkSearch(environmentId, query, {
    action: "search",
    query,
    offset,
  });
  return (
    <div className="grid gap-3">
      <Input
        type="search"
        autoFocus
        aria-label={gt`Search threads`}
        placeholder={gt`Search threads in any project`}
        maxLength={200}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOffset(0);
        }}
      />
      <ActionError message={error} />
      <div className="max-h-72 overflow-y-auto" key={offset}>
        {!data && !error ? <Spinner size="md" tone="muted" /> : null}
        {data && !data.threads.length ? (
          <p className={hint}>
            <T>No threads found.</T>
          </p>
        ) : null}
        {data?.threads.map((t) => (
          <Button
            key={t.id}
            variant="ghost"
            size="row"
            className="text-start"
            disabled={disabled || stale || t.id === selected}
            onClick={() => onPick(t)}
          >
            <span className="grid min-w-0 gap-0.5">
              <bdi className="truncate">{t.title}</bdi>
              <span className={hint}>
                <bdi>{t.project}</bdi> · {t.permissions}
              </span>
            </span>
          </Button>
        ))}
      </div>
      {offset > 0 || data?.more ? (
        <div className="flex justify-end gap-1">
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={!offset}
            onClick={() => setOffset(offset - 10)}
          >
            <T>Previous</T>
          </Button>
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={stale || !data?.more}
            onClick={() => setOffset(offset + 10)}
          >
            <T>Next</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Someone's direct chat with Scient's own number: whatever they may ask, Scient answers. */
const isScientsChat = (chat: string) => chat.startsWith("scient:");

export function ChatIcon({ kind }: { readonly kind: Conversation["kind"] }) {
  const Icon = kind === "home" ? HouseIcon : kind === "group" ? UsersIcon : MessageCircleIcon;
  return <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

/** Any chat of the linked number, most recent first. */
function ChatPicker({
  environmentId,
  disabled,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onPick: (chat: Choice) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const { data, stale, error } = useTalkSearch(environmentId, query, {
    action: "findChats",
    query,
  });
  return (
    <div className="grid gap-3">
      <Input
        type="search"
        autoFocus
        aria-label={gt`Search WhatsApp chats`}
        placeholder={gt`Search WhatsApp chats`}
        maxLength={200}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ActionError message={error} />
      <div className="max-h-72 overflow-y-auto">
        {!data && !error ? <Spinner size="md" tone="muted" /> : null}
        {data && !data.chats.length ? (
          <p className={hint}>
            <T>No chats found.</T>
          </p>
        ) : null}
        {data?.chats.map((chat) => (
          <Button
            key={chat.id}
            variant="ghost"
            size="row"
            disabled={disabled || stale}
            onClick={() => onPick(chat)}
          >
            <ChatIcon kind={chat.id.endsWith("@g.us") ? "group" : "direct"} />
            <bdi className="truncate">{chat.name}</bdi>
            {isScientsChat(chat.id) ? (
              <span className={`${hint} ms-auto shrink-0`}>
                <T>with Scient's number</T>
              </span>
            ) : null}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** What a chat's row says besides its thread: only what the owner changed. */
export function useChatSummary() {
  const gt = useGT();
  return (chat: Conversation) =>
    [
      isScientsChat(chat.chat)
        ? gt`With Scient's number`
        : chat.answers === "always"
          ? gt`Answers every message`
          : chat.answers === "helpful"
            ? gt`Answers when it can help`
            : null,
      chat.people === "everyone"
        ? chat.kind === "direct"
          ? gt`${{ name: chat.name }} can ask`
          : gt`Everyone can ask`
        : chat.people?.length
          ? gt`${{ count: chat.people.length + 1 }} people can ask`
          : null,
    ].filter((part) => part !== null);
}

function Setting({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <p className="text-sm font-medium">{title}</p>
      {children}
      {description ? <p className={hint}>{description}</p> : null}
    </div>
  );
}

/** One chat's thread and settings. Every change applies at once, like the switches beside it. */
export function ChatDialog({
  environmentId,
  chat,
  threads,
  busy,
  error,
  run,
  onMove,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly chat: Conversation;
  readonly threads: readonly TalkThread[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly run: Run;
  /** Only for the Scient chat: talk somewhere else. */
  readonly onMove?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [step, setStep] = useState<"chat" | "thread" | "follower">("chat");
  const [members, setMembers] = useState<ReadonlyArray<{ jid: string; name: string }> | null>(null);
  const thread = threads.find((t) => t.id === chat.threadId);
  const follower = threads.find((t) => t.id === chat.watch);
  const some = Array.isArray(chat.people) ? chat.people : [];
  // Choosing shows the list before anyone is picked; until then the saved setting stays.
  const [choosing, setChoosing] = useState(some.length > 0);
  const update = (settings: {
    readonly answers?: WhatsAppAnswers;
    readonly people?: WhatsAppAskers;
    readonly watch?: ThreadId | null;
  }) => run({ action: "chat", chat: chat.chat, ...settings });
  const choosePeople = async () => {
    setChoosing(true);
    if (members) return;
    const status = await run({ action: "people", chat: chat.chat });
    if (status) setMembers(status.people ?? []);
  };
  // People already chosen stay listed while the group's list loads, or when it can't.
  const listed = [
    ...some,
    ...(members ?? []).filter((m) => !some.some((person) => person.jid === m.jid)),
  ].toSorted((a, b) => a.name.localeCompare(b.name));
  const self = chat.chat === "self";
  const others = chat.people !== undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {step === "thread" ? (
              gt`Choose a thread`
            ) : step === "follower" ? (
              gt`Follow this chat`
            ) : (
              <bdi>{chat.name}</bdi>
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {step !== "chat" ? (
            <ThreadPicker
              environmentId={environmentId}
              selected={step === "thread" ? chat.threadId : chat.watch}
              disabled={busy}
              onPick={async ({ id }) => {
                const threadId = id as ThreadId;
                const done =
                  step === "thread"
                    ? await run({ action: "connect", chat: chat.chat, threadId })
                    : await update({ watch: threadId });
                if (done) setStep("chat");
              }}
            />
          ) : (
            <div className="grid min-w-0 gap-5">
              <Setting
                title={gt`Scient thread`}
                description={
                  thread ? (
                    <>
                      <bdi>{thread.project}</bdi> · {thread.permissions}
                    </>
                  ) : (
                    <T>Opens with the first request.</T>
                  )
                }
              >
                <div className="flex min-w-0 items-center gap-2">
                  <bdi className="min-w-0 flex-1 truncate text-sm">
                    {thread?.title ?? (chat.threadId ? gt`Unavailable` : gt`New thread`)}
                  </bdi>
                  {chat.linked ? (
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      disabled={busy}
                      onClick={() => void run({ action: "disconnect", chat: chat.chat })}
                    >
                      <T>Disconnect</T>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setStep("thread")}
                  >
                    <T>Change</T>
                  </Button>
                </div>
              </Setting>
              {chat.kind === "home" || isScientsChat(chat.chat) ? null : (
                <Setting title={gt`Scient answers`}>
                  <Picker
                    hideLabel
                    label={gt`Scient answers`}
                    items={[
                      { id: "mention", name: gt`When mentioned` },
                      { id: "helpful", name: gt`When it can help` },
                      { id: "always", name: gt`Every message` },
                    ]}
                    value={chat.answers ?? "mention"}
                    disabled={busy}
                    onChange={(answers) => void update({ answers: answers as WhatsAppAnswers })}
                  />
                </Setting>
              )}
              {self ? null : (
                <Setting
                  title={gt`Who can ask`}
                  description={
                    others || choosing ? (
                      <T>
                        They use the thread’s permissions. Commands and approvals stay with you.
                      </T>
                    ) : null
                  }
                >
                  <Picker
                    hideLabel
                    label={gt`Who can ask`}
                    items={[
                      {
                        id: "me",
                        name: isScientsChat(chat.chat) ? gt`No one` : gt`Only you`,
                      },
                      ...(chat.kind === "direct" && !some.length
                        ? [{ id: "everyone", name: chat.name }]
                        : [
                            { id: "some", name: gt`People you choose` },
                            { id: "everyone", name: gt`Everyone in this chat` },
                          ]),
                    ]}
                    value={choosing ? "some" : chat.people === "everyone" ? "everyone" : "me"}
                    disabled={busy}
                    onChange={(who) => {
                      if (who === "some") return void choosePeople();
                      setChoosing(false);
                      void update({ people: who === "everyone" ? "everyone" : [] });
                    }}
                  />
                  {choosing ? (
                    <div className="grid max-h-48 gap-1 overflow-y-auto rounded-lg border p-2">
                      {listed.map((person) => {
                        const checked = some.some((p) => p.jid === person.jid);
                        return (
                          <label
                            key={person.jid}
                            className="flex min-w-0 items-center gap-2 px-1 py-1 text-sm"
                          >
                            <Checkbox
                              checked={checked}
                              disabled={busy}
                              onCheckedChange={() =>
                                void update({
                                  people: checked
                                    ? some.filter((p) => p.jid !== person.jid)
                                    : [...some, person],
                                })
                              }
                            />
                            <bdi className="truncate">{person.name}</bdi>
                          </label>
                        );
                      })}
                      {members ? null : (
                        <Button
                          size="sm"
                          variant="ghost-muted"
                          disabled={busy}
                          onClick={() => void choosePeople()}
                        >
                          {busy ? <Spinner size="sm" /> : null}
                          <T>Show everyone here</T>
                        </Button>
                      )}
                    </div>
                  ) : null}
                </Setting>
              )}
              <Setting
                title={gt`Follower`}
                description={<T>A thread that reads this chat and never answers in it.</T>}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <bdi className="min-w-0 flex-1 truncate text-sm">
                    {chat.watch
                      ? (follower?.title ?? gt`Unavailable`)
                      : gt({ context: "no thread follows this chat" })`None`}
                  </bdi>
                  {chat.watch ? (
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      disabled={busy}
                      onClick={() => void update({ watch: null })}
                    >
                      <T>Remove</T>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setStep("follower")}
                  >
                    {chat.watch ? <T>Change</T> : <T>Choose…</T>}
                  </Button>
                </div>
              </Setting>
            </div>
          )}
          <ActionError message={error} />
        </DialogPanel>
        <DialogFooter>
          {step !== "chat" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setStep("chat")}
              className="me-auto"
            >
              <ArrowLeftIcon />
              <T>Back</T>
            </Button>
          ) : onMove ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onMove}
              className="me-auto"
            >
              <T>Use another chat</T>
            </Button>
          ) : null}
          {step === "chat" ? (
            <Button size="sm" disabled={busy} onClick={onClose}>
              <T>Done</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Connects a chat to a thread. Started from a thread, only the chat is left to choose. */
export function ConnectDialog({
  environmentId,
  threadId,
  busy,
  error,
  run,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId | undefined;
  readonly busy: boolean;
  readonly error: string | null;
  readonly run: Run;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [chat, setChat] = useState<Choice | null>(null);
  const connect = async (picked: Choice, thread: ThreadId) => {
    if (!(await run({ action: "connect", chat: picked.id, threadId: thread }))) return;
    toastManager.add({ type: "success", title: gt`${{ name: picked.name }} is connected` });
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {chat ? (
              <T>
                Which thread answers in{" "}
                <Var>
                  <bdi>{chat.name}</bdi>
                </Var>
                ?
              </T>
            ) : threadId ? (
              gt`Connect to a WhatsApp chat`
            ) : (
              gt`Connect a chat`
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            {threadId ? (
              <p className={hint}>
                <T>Mention @scient there and this thread answers.</T>
              </p>
            ) : null}
            {chat && !threadId ? (
              <ThreadPicker
                environmentId={environmentId}
                disabled={busy}
                onPick={(thread) => void connect(chat, thread.id as ThreadId)}
              />
            ) : (
              <ChatPicker
                environmentId={environmentId}
                disabled={busy}
                onPick={(picked) => {
                  if (threadId) void connect(picked, threadId);
                  else setChat(picked);
                }}
              />
            )}
            <ActionError message={error} />
          </div>
        </DialogPanel>
        {chat ? (
          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setChat(null)}
              className="me-auto"
            >
              <ArrowLeftIcon />
              <T>Back</T>
            </Button>
          </DialogFooter>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

const useRequest = create<{ readonly threadRef: ScopedThreadRef | null }>(() => ({
  threadRef: null,
}));

export type WhatsAppMenuId = "whatsapp-connect";

/** "Connect to WhatsApp…" for a thread, where Talk to Scient is on. */
export function whatsAppMenuItem(
  threadRef: ScopedThreadRef,
  resolve: MessageResolver,
): ContextMenuItem<WhatsAppMenuId> | null {
  return readWhatsAppTalkStatus(threadRef.environmentId)?.enabled
    ? {
        id: "whatsapp-connect",
        label: resolve(msg("Connect to WhatsApp…")),
        icon: "message-square",
      }
    : null;
}

export function handleWhatsAppMenuAction(
  action: string | null,
  threadRef: ScopedThreadRef,
): boolean {
  if (action !== "whatsapp-connect") return false;
  useRequest.setState({ threadRef });
  return true;
}

export function WhatsAppConnectDialogHost() {
  const { threadRef } = useRequest();
  // Loaded once, so the thread menus know whether to offer it.
  useWhatsAppTalkStatus(usePrimaryEnvironmentId());
  return threadRef ? <HostedConnectDialog threadRef={threadRef} /> : null;
}

function HostedConnectDialog({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const messages = useMessages();
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  const allowed = useAtomValue(whatsAppTalk.permissionAtom(threadRef.environmentId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <ConnectDialog
      environmentId={threadRef.environmentId}
      threadId={threadRef.threadId}
      busy={busy || !allowed}
      error={error}
      run={async (input) => {
        setBusy(true);
        setError(null);
        const result = await send({ environmentId: threadRef.environmentId, input });
        setBusy(false);
        if (result._tag === "Success") return result.value;
        setError(whatsAppFailureMessage(result, messages));
        return null;
      }}
      onClose={() => useRequest.setState({ threadRef: null })}
    />
  );
}
