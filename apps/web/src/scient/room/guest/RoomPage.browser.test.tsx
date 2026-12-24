import {
  RoomMessageId,
  RoomParticipantId,
  ThreadRoomId,
  type RoomGuestView,
  type RoomRole,
} from "@t3tools/contracts/scient/threadRoom";
import { RoomStreamEvent } from "@t3tools/contracts/scient/threadRoomStream";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { makeThreadProjectionFixture } from "~/test-fixtures";
import { RoomPage } from "./RoomPage";

const participantId = RoomParticipantId.make("participant-1");
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(RoomStreamEvent)));
const fixture = makeThreadProjectionFixture();
const at = DateTime.makeUnsafe("2026-11-13T12:00:00Z");
const roomItem = {
  id: TurnItemId.make("room-item"),
  threadId: fixture.thread.id,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed" as const,
  title: null,
  startedAt: at,
  completedAt: at,
  updatedAt: at,
  type: "room_message" as const,
  roomMessageId: RoomMessageId.make("message-1"),
  author: { kind: "owner" as const },
  text: "Please check the sample size",
  anchorRunOrdinal: null,
};
const view = (role: RoomRole): RoomGuestView => ({
  roomId: ThreadRoomId.make("room-1"),
  title: "Study discussion",
  me: { participantId, name: "Sam", role },
  participants: [{ participantId, name: "Sam", role, online: true }],
  expiresAt: "2099-11-20T12:00:00Z",
});
const viewEvent = (role: RoomRole): RoomStreamEvent => ({
  type: "view",
  view: view(role),
  model: { driver: null, name: "Model" },
});
const opening = (role: RoomRole): ReadonlyArray<RoomStreamEvent> => [
  viewEvent(role),
  {
    type: "thread",
    item: {
      kind: "snapshot",
      snapshotSequence: 1,
      projection: {
        ...fixture,
        turnItems: [roomItem],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: fixture.thread.id,
            sourceItemId: roomItem.id,
            item: roomItem,
          },
        ],
      },
    },
  },
];
function visit(path: string): Disposable {
  const previous = window.location.href;
  window.history.replaceState(window.history.state, "", path);
  return {
    [Symbol.dispose]: () => window.history.replaceState(window.history.state, "", previous),
  };
}
function fakeStream(events: ReadonlyArray<RoomStreamEvent>, sources: Array<EventTarget>) {
  return class extends EventTarget {
    static readonly CLOSED = 2;
    readyState = 1;
    constructor(readonly url: string) {
      super();
      sources.push(this);
      queueMicrotask(() => {
        for (const event of events)
          this.dispatchEvent(new MessageEvent("message", { data: encode(event) }));
      });
    }
    close() {
      this.readyState = 2;
    }
  };
}
const send = (sources: Array<EventTarget>, event: RoomStreamEvent) =>
  sources.at(-1)!.dispatchEvent(new MessageEvent("message", { data: encode(event) }));
const wide = () => page.viewport(1100, 800);
const container = () => {
  const element = document.createElement("div");
  element.style.cssText = "height: 800px; width: 900px; display: flex; flex-direction: column;";
  return element;
};

describe("RoomPage", () => {
  it("joins after name submission, drops the credential, and returns using the session", async () => {
    using _page = visit("/guest?room#synthetic-invite.signature");
    await wide();
    const sources: Array<EventTarget> = [];
    using requests = vi.spyOn(window, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/room/join") {
        const body = JSON.parse(String(init?.body));
        return body.name === "Sam" && body.credential === "synthetic-invite.signature"
          ? Response.json({ participantId })
          : Response.json({ message: "Invalid join" }, { status: 400 });
      }
      return new Response(null, { status: 204 });
    });
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(fakeStream(opening("discuss"), sources) as never);
    await using screen = await render(<RoomPage />, { container: container() });
    await expect.element(screen.getByLabelText("Your name")).toBeVisible();
    expect(requests).not.toHaveBeenCalled();
    await userEvent.fill(screen.getByLabelText("Your name"), "Sam");
    await userEvent.click(screen.getByRole("button", { name: "Join", exact: true }));
    await expect.element(screen.getByRole("heading", { name: "Study discussion" })).toBeVisible();
    expect(window.location.search).toBe(`?room=${participantId}`);
    expect(window.location.hash).toBe("");
    await screen.rerender(<RoomPage key="reload" />);
    await expect
      .element(screen.getByRole("textbox", { name: "Message everyone", exact: true }))
      .toBeVisible();
    expect(screen.container.querySelector("#room-name")).toBeNull();
    expect(requests.mock.calls.filter(([url]) => url === "/api/room/join")).toHaveLength(1);
  });

  it("keeps a failed post's text and files available for retry", async () => {
    using _page = visit(`/guest?room=${participantId}`);
    await wide();
    const sources: Array<EventTarget> = [];
    const posts: Array<FormData> = [];
    using _requests = vi.spyOn(window, "fetch").mockImplementation(async (url, init) => {
      if (String(url).includes("/messages?") && init?.body instanceof FormData) {
        posts.push(init.body);
        if (posts.length === 1)
          return Response.json({ message: "Please try again" }, { status: 503 });
      }
      return new Response(null, { status: 204 });
    });
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(fakeStream(opening("discuss"), sources) as never);
    await using screen = await render(<RoomPage />, { container: container() });
    const chatBox = () => screen.getByRole("textbox", { name: "Message everyone", exact: true });
    await expect.element(chatBox()).toBeVisible();
    await userEvent.fill(chatBox(), "Attached notes");
    await userEvent.upload(
      screen.getByLabelText("Files to attach"),
      new File(["notes"], "notes.txt", { type: "text/plain" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Send", exact: true }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Please try again");
    await expect.element(chatBox()).toHaveValue("Attached notes");
    await expect.element(screen.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Send", exact: true }));
    await expect.element(chatBox()).toHaveValue("");
    await expect
      .element(screen.getByRole("button", { name: "Remove notes.txt" }))
      .not.toBeInTheDocument();
    expect(posts[1]?.get("text")).toBe("Attached notes");
    expect(posts[1]?.get("file")).toMatchObject({ name: "notes.txt" });
  });

  it("removes the timeline and composer when access expires live", async () => {
    using _page = visit(`/guest?room=${participantId}`);
    await wide();
    const sources: Array<EventTarget> = [];
    using _requests = vi
      .spyOn(window, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    using _stream = vi
      .spyOn(window, "EventSource")
      .mockImplementation(fakeStream(opening("discuss"), sources) as never);
    await using screen = await render(<RoomPage />, { container: container() });
    await expect
      .element(screen.getByRole("textbox", { name: "Message everyone", exact: true }))
      .toBeVisible();
    send(sources, { type: "ended", reason: "expired" });
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Your access to this room has expired.");
    await expect
      .element(screen.getByRole("textbox", { name: "Message everyone", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText(roomItem.text)).not.toBeInTheDocument();
  });
});
