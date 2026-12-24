import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import { cliReleaseChannelOf, cliReleaseIndexPageUrl } from "@t3tools/shared/cliRelease";
// SCIENT-FORK:START — Scient publishes to its own release repositories, with Beta in a separate one.
import {
  SCIENT_DESKTOP_BETA_RELEASE_REPOSITORY,
  SCIENT_DESKTOP_RELEASE_REPOSITORY,
} from "@t3tools/shared/scientRelease";
// SCIENT-FORK:END
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m } from "../../i18n/messages.ts";
import { newerRelease, Release, releasesFromFeed } from "./environmentUpdate.logic.ts";

export class ReleaseNotFoundError extends Schema.TaggedError<ReleaseNotFoundError>()(
  "ReleaseNotFoundError",
  { channel: Schema.String },
) {
  override get message() {
    return m(msg`No ${{ channel: this.channel }} release was found.`);
  }
}

const get = (url: string, accept: string) =>
  HttpClient.get(url, { headers: { Accept: accept } }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  );

/**
 * The RN app's release lookup: public release pages first, which avoid the anonymous API quota
 * shared by devices on one network, then the API index when the feed holds no release on the channel.
 */
const findEnvironmentUpdate = Effect.fn("NitroSettings.findEnvironmentUpdate")(function* (
  currentVersion: string,
) {
  // SCIENT-FORK:START — each channel reads its own repository.
  const channel = cliReleaseChannelOf(currentVersion);
  const stable = channel === "stable";
  const releasesPageUrl = `https://github.com/${
    channel === "beta" ? SCIENT_DESKTOP_BETA_RELEASE_REPOSITORY : SCIENT_DESKTOP_RELEASE_REPOSITORY
  }/releases`;
  // SCIENT-FORK:END
  const first = stable
    ? [
        yield* get(`${releasesPageUrl}/latest`, "application/json").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
        ),
      ]
    : releasesFromFeed(
        yield* get(`${releasesPageUrl}.atom`, "application/atom+xml").pipe(
          Effect.flatMap((response) => response.text),
        ),
      );
  let result = newerRelease(currentVersion, first);
  for (let page = 1; result === undefined; page++) {
    const releases = yield* get(
      cliReleaseIndexPageUrl(page, channel),
      "application/vnd.github+json",
    ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Release))));
    result = newerRelease(currentVersion, releases);
    if (releases.length < 100) break;
  }
  if (result === undefined) {
    return yield* new ReleaseNotFoundError({ channel });
  }
  return result;
});

export const checkEnvironmentUpdate = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:settings:check-environment-update",
  concurrency: { mode: "singleFlight", key: (version: string) => version },
  execute: (currentVersion: string) =>
    findEnvironmentUpdate(currentVersion).pipe(Effect.timeout("20 seconds")),
});
