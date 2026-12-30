import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WhatsAppTalkStatus } from "@t3tools/contracts/scient/whatsapp";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, HouseIcon, MessageCircleIcon, SendIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { useAtomCommand } from "../../state/use-atom-command";
import { ActionError } from "./ExtensionsFeedback";
import { whatsAppFailureMessage } from "./whatsAppFailure";
import { useWhatsAppTalkStatus, whatsAppTalk } from "./whatsAppTalkState";

type Conversation = NonNullable<WhatsAppTalkStatus["conversations"]>[number];

const kindOrder = { home: 0, group: 1, direct: 2 } as const;

/** Home first, then groups, then direct chats, each by name; the server's order breaks ties. */
export function orderWhatsAppConversations(
  conversations: readonly Conversation[],
): readonly Conversation[] {
  return [...conversations].sort(
    (a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.name.localeCompare(b.name),
  );
}

function KindIcon({ kind }: { readonly kind: Conversation["kind"] }) {
  const Icon = kind === "home" ? HouseIcon : kind === "group" ? UsersIcon : MessageCircleIcon;
  return <Icon aria-hidden />;
}

/**
 * Sends one assistant response to a WhatsApp chat Talk to Scient already uses. The chat is
 * chosen in the popover and named on the send button, so nothing leaves without the user
 * seeing where it goes.
 */
export function WhatsAppSendButton({
  threadRef,
  messageId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
}) {
  const { talk } = useWhatsAppTalkStatus(threadRef.environmentId);
  const conversations = talk?.enabled
    ? orderWhatsAppConversations((talk.conversations ?? []).filter((c) => c.threadId))
    : [];
  if (!conversations.length) return null;
  return <SendPopover threadRef={threadRef} messageId={messageId} conversations={conversations} />;
}

function SendPopover({
  threadRef,
  messageId,
  conversations,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
  readonly conversations: readonly Conversation[];
}) {
  const gt = useGT();
  const messages = useMessages();
  const label = gt`Send to WhatsApp`;
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = useAtomCommand(whatsAppTalk, { reportFailure: false });
  // This thread's own chat when it is one, otherwise the home chat.
  const fallback =
    conversations.find((c) => c.threadId === threadRef.threadId) ?? conversations[0]!;
  const target = conversations.find((c) => c.chat === chosen) ?? fallback;
  const share = async () => {
    setSending(true);
    setError(null);
    const result = await send({
      environmentId: threadRef.environmentId,
      input: { action: "share", chat: target.chat, threadId: threadRef.threadId, messageId },
    });
    setSending(false);
    if (result._tag !== "Success") {
      setError(whatsAppFailureMessage(result, messages));
      return;
    }
    setOpen(false);
    toastManager.add({
      type: "success",
      title: gt`Sent to ${{ name: target.name }} on WhatsApp`,
    });
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (sending) return;
        setOpen(next);
        if (next) {
          setChosen(null);
          setError(null);
        }
      }}
    >
      <PopoverTrigger
        render={<Button type="button" size="xs" variant="ghost" aria-label={label} title={label} />}
      >
        <SendIcon className="size-3" />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" width="sm" padding="tight">
        <div className="grid gap-2">
          <PopoverTitle>{label}</PopoverTitle>
          <div
            role="radiogroup"
            aria-label={gt`WhatsApp chat`}
            className="grid max-h-64 gap-0.5 overflow-y-auto"
          >
            {conversations.map((conversation) => {
              const selected = conversation.chat === target.chat;
              return (
                <Button
                  key={conversation.chat}
                  role="radio"
                  aria-checked={selected}
                  variant={selected ? "selected" : "ghost"}
                  size="row"
                  disabled={sending}
                  onClick={() => setChosen(conversation.chat)}
                  className="min-w-0"
                >
                  <KindIcon kind={conversation.kind} />
                  <bdi className="truncate">{conversation.name}</bdi>
                  {selected ? <CheckIcon className="ms-auto!" /> : null}
                </Button>
              );
            })}
          </div>
          <ActionError message={error} />
          <Button size="sm" disabled={sending} onClick={() => void share()} className="min-w-0">
            {sending ? <Spinner size="sm" /> : <SendIcon />}
            <span className="truncate">{gt`Send to ${{ name: target.name }}`}</span>
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
