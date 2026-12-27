import {
  ROOM_MESSAGE_MAX_ATTACHMENTS,
  ROOM_MESSAGE_MAX_ATTACHMENT_BYTES,
  ROOM_MESSAGE_MAX_LENGTH,
} from "@t3tools/contracts/scient/threadRoom";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import { roomPostError } from "./thread-room.logic";

describe("posting to people", () => {
  it("rejects agent context and empty posts but accepts text or files", () => {
    expect(
      roomPostError({ text: "hello", attachments: [], context: { records: [{}] } }, mSource),
    ).toContain("context only goes to the agent");
    expect(roomPostError({ text: "  ", attachments: [] }, mSource)).not.toBeNull();
    expect(roomPostError({ text: "hello", attachments: [] }, mSource)).toBeNull();
    expect(roomPostError({ text: "", attachments: [{ sizeBytes: 1 }] }, mSource)).toBeNull();
  });

  it("enforces the room text, count and combined file size limits before uploading", () => {
    expect(
      roomPostError({ text: "x".repeat(ROOM_MESSAGE_MAX_LENGTH + 1), attachments: [] }, mSource),
    ).not.toBeNull();
    expect(
      roomPostError(
        {
          text: "",
          attachments: Array.from({ length: ROOM_MESSAGE_MAX_ATTACHMENTS + 1 }, () => ({
            sizeBytes: 1,
          })),
        },
        mSource,
      ),
    ).not.toBeNull();
    expect(
      roomPostError(
        {
          text: "",
          attachments: [{ sizeBytes: ROOM_MESSAGE_MAX_ATTACHMENT_BYTES }, { sizeBytes: 1 }],
        },
        mSource,
      ),
    ).not.toBeNull();
    expect(
      roomPostError(
        {
          text: "x".repeat(ROOM_MESSAGE_MAX_LENGTH),
          attachments: [{ sizeBytes: ROOM_MESSAGE_MAX_ATTACHMENT_BYTES }],
        },
        mSource,
      ),
    ).toBeNull();
  });
});
