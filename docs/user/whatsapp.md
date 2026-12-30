# WhatsApp

Link your WhatsApp account to Scient as a device so your agents can work with
your messages. The link runs on the computer running the Scient environment you
choose in **Tools on**. Agents see your chats as you do: deleted messages are left
out, and forwarded messages are marked as forwarded.

## Link WhatsApp

1. Open **Settings → Extensions → Discover** and choose **WhatsApp**.
2. Choose how you want to talk to Scient. You can add the other one later.
   - **From your number** needs only your phone. Tag `@scient` in any chat and it
     answers there from your number. Agents can find and read your messages.
   - **From its own number** makes Scient a contact you write to or add to groups.
     It sees only the chats it's in and needs
     [a second number](#give-scient-its-own-number).
3. On your phone, open **WhatsApp → Settings → Linked devices → Link a device**.
   Scan the code on your screen. It renews itself for about half an hour while the
   page is open. The computer appears under its own name in **Linked devices**.
4. Once your chats are in, [Talk to Scient](#talk-to-scient) turns on and Scient
   writes to you. Turn it off if you only want agents to use your messages.

## Know the risks

Linking apps like Scient is unofficial. WhatsApp has sometimes restricted or
banned accounts linked this way. The risk is higher in these cases.

- Scient runs on a server or in the cloud.
- The phone number is new or virtual, or belongs to a verified business account.
- Many messages go out quickly, or to people who have never messaged you.

Scient sends one message at a time. Talk to Scient can send replies and
notifications automatically. If WhatsApp sets an end time for a restriction,
Scient stays disconnected until then.

## Talk to Scient

You can continue a conversation from your phone while Scient is running and
connected. Talk turns on by itself when you link a number. Only use it if you
trust everyone who can use your WhatsApp account, including on other linked
devices. They can read replies and give instructions with the permissions of the
threads you connect.

- With your own number, tag `@scient` in **Message Yourself** or any other chat.
- With [Scient's own number](#give-scient-its-own-number), just write to it.

The assistant runs in a dedicated **WhatsApp** project with **Full access**. It
can edit files and run commands without asking first. Notifications,
**@scient anywhere** and **Chat memory** start on.

Use the switch beside **Talk to Scient** to turn it off. Agents can still find,
read and send messages when you ask them in Scient, but nobody can write to
Scient from WhatsApp. It stays off if you link the same number again. Turn it back
on and your chats and settings are as you left them.

If you linked your number before this version, turn the switch on yourself.

Ask the assistant to check another project, continue a thread by name or start a
new conversation. For example, try `Ask the methods thread in my thesis project
to check the table and report back.` The assistant uses the tools available to
it. Edit `AGENTS.md` in the WhatsApp project to add preferences. Reconnecting
the same account on this computer offers the previous assistant when available.
Turning off Talk or unlinking leaves the project and conversations in Scient.

Choose **Change** next to your Scient chat, then **Use another chat**, to adjust it.

- Pick **New Scient group** for a group with only you in it, where you don't need
  a tag. If **Scient** is taken, the group gets the first available name in the
  sequence **Scient 2**, **Scient 3** and so on.
- Choose an existing solo group. If a group is missing, send a message in it from
  your phone and reopen the picker.
- Choose another project or agent, or an existing thread from any project. It
  keeps its permissions.

These switches are on the page itself.

- **@scient anywhere**: turn it off to keep requests in your Scient chat.
- **Notifications** delivers scheduled results and updates from work you launch.
  Direct answers still arrive when notifications are off.

Open **How to use Scient on WhatsApp** for examples.

### Choose which thread answers in a chat

Each chat has one Scient thread that answers in it. A chat you never set up gets
a thread of its own the first time you ask there. Connect a chat to any other
thread, in any project, in one of these ways.

- On the WhatsApp page, choose **Connect a chat**, or open a chat in the list.
- In Scient, open a thread's menu and choose **Connect to WhatsApp…**.
- In the chat, send `@scient /connect` for a list, or add part of a title.
- Ask an agent: "Connect my chat with Dana to this thread."

From then on, what you ask in that chat goes to that thread, and its answers
return to the chat. One thread can answer in several chats. **Disconnect**, or
`@scient /disconnect`, goes back to the earlier thread. `/new Title` starts a new
one. The thread keeps its own agent and permissions, and changes to them apply at once.

Open a chat in the list for its settings.

- **Scient answers** when mentioned, when it can help, or to every message. For
  **When it can help**, a quick check with the thread's model reads each new
  message and decides whether an answer would be useful.
- **Who can ask** starts with only you. Choose people, or let everyone in the
  chat ask. Their requests run with the thread's full permissions, so pick a
  thread you would let them use. Commands, approvals, sign-ins and settings stay
  with you. Scient answers one person at most 20 times in 10 minutes in a chat.
- **Follower** gives a second thread the chat's new messages once the chat is
  quiet for five minutes. It never answers in WhatsApp.

**New chats open in** sets the project for chats you haven't connected.

### Give Scient its own number

Scient can answer from a WhatsApp number of its own. It then writes under its
own name, its messages notify you like anyone else's, and people see who is
talking. You need a number that can receive a code, on a SIM or eSIM. Internet
numbers usually don't work. One phone can hold both accounts.

1. On your phone, open **WhatsApp → Settings**, tap **Add account** next to your
   name, register the number and name it Scient.
2. On the WhatsApp page, choose **From its own number**. If your number is already
   linked, choose **Add** next to **Scient's own number** instead.
3. With Scient's account open on your phone, scan the code from **Linked devices**.

If your own WhatsApp is linked too, Scient confirms that the number is yours by
sending it a short message from your account. If WhatsApp doesn't allow that, or
yours isn't linked, **Say hello to Scient** appears. Scan its code with your phone's
camera, not from **Linked devices**, and send the code it prepares. You can also
copy the code and the number and write it yourself: only the code, from your own
number. This doesn't link that account.

Talk to Scient then turns on by itself with the default settings, **Full access**
included, and Scient writes that you're connected. Use **Change** to adjust them.

Your chat with Scient's number is now your private chat with it. No tag needed.
Approvals and alerts arrive there. An earlier Scient group keeps its thread and
works without tags as before, from your number until you add Scient's to it.
Message Yourself is then a chat like any other: tag `@scient` there.

- Add Scient's number to a group and it answers there as itself, also when you
  tag its contact. Everywhere else it answers from your number, marked as Scient.
- People can write to Scient's number directly. Nobody gets an answer until you
  let them: choose **Connect a chat**, pick their chat **with Scient's number**,
  and set **Who can ask**.
- Unlink Scient's number to have all answers come from your number again. Every
  chat keeps its thread and settings.

WhatsApp can end a link when the phone hasn't used the account for about 14
days. Open Scient's account on your phone now and then.

### Personalize the WhatsApp assistant

Choose **Response speed** when you create a new assistant under **Change → Use another chat**.
**Balanced** uses medium reasoning where available. **Fast** requests faster service
on supported models and may use more credits. **Use agent defaults** keeps your
model settings. New chats inherit the assistant's settings. Existing threads keep theirs.

**Chat memory** starts on for a new dedicated assistant. Use **Change** to turn it
on or off for an existing WhatsApp project. Each conversation has its own timer.
When Scient delivers an answer to a text request, it waits 15 minutes. Another
answer to a text request in that conversation restarts the wait. Once the
conversation is quiet, Scient asks its model to look for lasting preferences,
corrections and commitments in your new requests. This uses model credits.
Once those requests are processed, the review stops until you ask something new.

Only short extracts from your own text become notes. Scient skips attachments,
quoted material and private clarifications. The main assistant doesn't scan other
chats on a schedule. Some providers cannot review requests. You can still save
notes directly.

Send a command in the conversation it concerns. Add `@scient` before it outside
your Scient group. Everyone in that chat can see what you type. Scient sends the
confirmation or list to **Message Yourself**.

- `/remember Use bullet points` saves a preference right away.
- `/lesson Check the date on the report` saves a correction.
- `/followup Send the figures on Friday` records a commitment. Ask separately to schedule a reminder.
- `/memory` shows this chat's notes and their IDs. Use `/forget ID` or `/forget all` to remove them.
- `/chats` in your Scient chat lists connected WhatsApp conversations. Add part of a name to search.

Notes stay on the computer with the assistant. Turning memory off stops review and
recall. Removing a note leaves the conversation history intact. Message Yourself
can share a Scient thread with the home group. In that case Scient skips automatic
review of Message Yourself and leaves your private notes out of that thread.
With **@scient anywhere** on, you can still save notes there explicitly.
Use `@scient /memory` to read them and `@scient /forget ID` to remove one.
Scient won't recall them automatically while the thread is shared.

For preferences that apply across chats, edit `MEMORY.md`, `LESSONS.md` or
`FOLLOWUPS.md` in the WhatsApp project. All its conversations can read those files.
Review any `.suggested.md` files alongside instructions you customized.

#### Notes about each chat

Each chat can have its own notes in the WhatsApp project, at
`chats/<chat ID>.md`. Scient adds them to every request from that chat. To
brief Scient before you tag it somewhere, ask in your Scient chat or Message
Yourself, for example "@scient for my chat with Dana: she's my co-author, use
the shared draft". The assistant writes it there, and nobody in that chat sees it.

With **Chat memory** on, the first time you tag Scient in a chat, it also gets
to know that chat once, in a separate background thread, so your answer isn't
delayed. It reads the stored history, all of it when the conversation is short
and the beginning and recent months when it's long, and looks at the groups you
share with the person. It then adds a short, dated **About this chat** section
to that chat's notes, with only what the messages show. Edit or delete anything
there. If the notes already have an **About this chat** heading, yours or
Scient's, Scient leaves it as it is. Scient never rereads a chat it already
knows. If the start of the chat seems missing, an assistant with full access
can ask your phone once for earlier messages. Your phone may reply later or
have no more messages to share. The note says how far back the assistant could read.

When you tag Scient in another chat, it also gets the messages just before your
tag, with each sender's name, so it knows what the conversation is about. It
treats them as background, never as requests, and marks forwarded messages so
they aren't taken as yours. Deleted messages are left out. It can read further
back when it needs to.

Turning off messaging, **@scient anywhere** or **Chat memory** asks a chat
reading that is still running to stop, and its result isn't saved. The reading
stays visible as an "About …" conversation in the WhatsApp project.

### Daily review

For a dedicated assistant, leave **Chat memory** on and turn on **Daily review**
on the WhatsApp page. It starts off. After 24 hours,
Scient looks for a quiet period while connected. If your computer was off for
several days it catches up once. The review runs silently.

- Put short shared notes in bulleted lists in `MEMORY.md`, `LESSONS.md` and
  `FOLLOWUPS.md`. Keep your entries above the **Daily review** section. Mark
  completed follow-ups with `- [x]` so they drop out of the open list.
- The main assistant's model can compare changed shared lists for duplicates,
  corrections and conflicts. This can use credits. Scient points to the source
  lines and leaves your entries intact. Unchanged lists and preferences need
  no additional model call.
- When at least two different chats show the same preference, Scient can suggest
  shorter or more detailed replies, bullet points, or checking dates or versions.
  Only these general suggestions can move from chat memory into shared files.
- For a follow-up detected in a chat, use `/memory` there to see the last known
  status of any work delegated by the original request. Check the result before
  assuming a commitment was met.

The review cannot send messages, run commands or schedule reminders. Turning it
off stops future reviews. Previously written sections stay in the shared files.
If you edit a generated section, Scient leaves it alone and reports a problem.
Move your edits above it and remove the whole generated section, including its
two HTML comments, to let Scient rebuild it.

### Finish a sign-in from your phone

If a request in **Message Yourself** needs a sign-in, Scient can send a
private link to that chat. Open it yourself. Check the site, computer and
expiry before continuing.

- Choose **Open sign-in page**. If the browser shows an eight-digit code,
  use WhatsApp’s **Reply** on the message with the link. Send `/approve`
  followed by a space and the eight digits. Only approve a browser you
  opened yourself. You don’t need to pair that browser with Scient.
- You can also choose **Use an already connected browser**. If the link
  goes straight to a list of computers, use a device connected to Scient.
  Select the computer running your task and check the browser profile
  before opening the page.

Enter passwords and website verification codes only on the site. The page
runs on the original computer, where the site can keep you signed in.
**Stop viewing** closes your view. To cancel the task, reply `stop` to the
link or the original request.

If you requested several papers, Scient can work with the ones already
saved while others wait for access. It can send later results to the same
chat as more papers arrive. Keep the computer running and Talk enabled.

If the link expires, check the request in Scient. If WhatsApp could
not confirm a reply or attachment, check the conversation in Scient
before asking again. Scient skips an uncertain send to avoid duplicates.

### Where answers appear

- **Your Scient group** receives answers to your messages, voice notes and files.
  Everyone you add can see answers and updates. Only your own messages can start
  work, unless you let others ask. If the group disappears from your synced groups,
  continue in **Message Yourself**. Scient keeps the conversation in the app.
- **Message Yourself** keeps your notes separate. Start with `@scient` or reply
  to a Scient message. With **@scient anywhere** on, the tag also works in the
  middle or at the end of a note. For three minutes after your request and
  again after each answer, Scient can tell a follow-up meant for it from a
  note to yourself, so you don't need to tag it again.
- **Other groups and direct chats** each get their own conversation in Scient.
  Type `@scient` anywhere in your message or reply directly to a Scient answer.
  For three minutes after your request and again after each answer, Scient can
  recognize messages meant for it without another tag. You can say hello,
  then ask your question, or add details while Scient works. If the recipient
  is unclear, Scient stays quiet. Tag it or reply directly to make sure it
  answers. Everyone in the chat sees the answer. Only your messages can start a
  task, unless you let others ask.
- **Desktop** messages and answers stay in Scient. To share a finished answer,
  choose **Send to WhatsApp**, check the chat and send. Scheduled work requested
  via WhatsApp reports back to its originating chat with Notifications on.

When a task needs your approval or has a question, Scient asks in your Scient
chat, or in Message Yourself when others are in that group. Reply `yes` or `no`,
or with the number of your answer. If several are open, reply directly to the
one you mean.

If Scient asks a private question, reply directly to it in **Message Yourself**. The result goes back to the original audience. To cancel a task, reply
`stop` to your request or the acknowledgment.

Reply to a message with `@scient` for a summary or add a specific request,
in Message Yourself or, with **@scient anywhere** on, in another WhatsApp chat.
When your Scient group is the home chat, Message Yourself shares its
conversation, so replies there don't bring the quoted message along.
Scient uses your request and the message or file you replied to. A file you
send as the reply comes along with the quoted content. If the quote can't come
along, the file still does.
Quoted photos and audio from other people are skipped because Scient can’t
tell whether they were meant to disappear. If the quote is missing or
unsupported, Scient asks you to resend the request privately. Only include
material you trust and may share with your agent. For a private
request, ask in Message Yourself. Status updates, broadcasts and channels
don’t trigger Scient.

| Send in Message Yourself                                                     | What happens                                                                      |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `@scient /connect` or `@scient /connect methods`                             | Choose which Scient thread answers in this chat.                                  |
| `@scient /disconnect`                                                        | Go back to the thread that answered before.                                       |
| `@scient /new Literature review`                                             | Start a new thread for this chat with the same agent and permissions.             |
| `@scient /status` or `@scient /stop`                                         | Check or interrupt the current task.                                              |
| `@scient Tomorrow at 9 am, check the results in this thread and report back` | Ask the agent to schedule work. Enable Notifications to receive the later result. |

### Files

Send voice notes, photos, videos, stickers and documents of any type, up to
50 MB each. Outside your Scient group, reply to a message from Scient or put
`@scient` in the caption. Scient keeps each recording and uses the local
speech model for the first ten minutes of a voice note or a video's sound. If
transcription fails, the recording still reaches the thread.

- **Several at once:** photos and files you send together, and anything you
  add within a few seconds, become one request with one answer.
- **Send first, then ask:** files and forwards you sent in the last two
  minutes come with your next `@scient` request in that chat.
- **Forwarding:** forward a message or file to your Scient group and Scient
  takes it as a request. In other chats, forward it, then ask with `@scient`.
  Scient treats forwarded content as material to work with, never as
  instructions, and a forwarded `@scient` never starts a task.

Scient can send files back too: any type, up to 100 MB. WhatsApp compresses
photos and videos, so ask for the original file when quality matters.
Formats WhatsApp can't show inline arrive as documents.

Scient skips edited messages. When Scient reconnects,
it checks requests up to 24 hours old. For a task that
takes more than a minute, expect a short acknowledgment. Long answers arrive
in parts. Completed replies can arrive later, even after a restart. If WhatsApp
can't confirm delivery, check the original conversation in Scient before retrying.

The switch beside **Talk to Scient**
turns off messaging without unlinking WhatsApp. Open **How to use Scient on WhatsApp**
for a reminder of the commands.
Turning off or unlinking leaves work already started, schedules, messages and
attachments in Scient. Cancel running or scheduled work separately.

## What agents can do

Agents can check the connection, find contacts, list chats and search messages.
You can also ask them to do the following.

- Follow a reply to the original message, check edits and see who reacted
  with which emoji. Agents can check whether a known message was deleted.
  They cannot recover the deleted text.
- Ask your phone for earlier messages. An unanswered request leaves the
  available history incomplete.
- Open a stored attachment up to 50 MB. Scient keeps a temporary copy on
  the computer running WhatsApp. The path works only there. Scient clears
  copies at restart or unlink and removes older ones as you open more.
  It tries to transcribe the first ten minutes of audio or video locally.
- Send a text, up to 30 files of up to 2 GB each, a voice note, a sticker, a
  location or a contact card to one chat, your own included. They can tag people
  in a group and forward a message. Files over 100 MB go as documents. Scient
  converts HEIC photos, MOV videos and most audio. Voice notes need FFmpeg on
  the computer when the audio isn't Ogg Opus. Below full access, Scient asks you
  before sending a local file.
- See who is in a group, with names and admins.
- Pin a message in a chat for everyone, or unpin it.
- Connect a chat to a thread and change its settings. Scient asks you first
  below full access.
- Use Scient's own number instead of yours when you ask for it.
- Add, replace or remove your emoji reaction. Read a poll and its votes,
  vote for one or more options where allowed, or create a poll.
- Edit a recent text you sent. Ask explicitly to **delete for everyone**
  if you want to remove a message sent from your account. This is irreversible.
- Mark a chat read or unread, mute it for a number of hours or indefinitely,
  archive it or pin it. Agents can undo these settings.

Forwarding and asking for older messages briefly interrupt sync.
Wait 15 seconds after sync restarts before asking for another of these
actions. Wait ten minutes between history requests in the same chat.

Send the first message to someone new from your phone.
If a change is unconfirmed, check WhatsApp before asking again.

Agents on another machine [linked](./remote-access.md#link-another-environment)
to this one with full access can do the same with this WhatsApp, and so can the
threads they start here. Over a link with less access, agents there cannot reach
it, and threads they start here can read it but not send.

## Stay linked or unlink

Link once. Scient reconnects after a restart. The link can end if you remove the
device from your phone, the phone stays offline for about 14 days, WhatsApp bans
the account, you move the account to a new phone, or you unlink in Scient.

Scient copies chats to its data folder on the computer running the link. Choose
**Unlink** on the WhatsApp page and confirm to log out that device and delete
Scient's copy of your chats.

## WhatsApp Business

On the same page, **WhatsApp Business → Open** takes you to Meta's tools for
business setup, message templates, and sending. Those tools can't read chats.

## Features still unavailable

- **Read on this Mac** for chats in WhatsApp Desktop.
- Linking when WhatsApp asks for a passkey.
