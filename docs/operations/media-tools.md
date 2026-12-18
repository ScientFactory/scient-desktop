# Media tools

Scient downloads its own audio-only FFmpeg and FFprobe when the computer running
its server has none. One archive per platform lives on the
`automation/media-tools-v1` branch at `<release>/<file>`, and
`apps/server/src/scient/media/mediaToolsManifest.ts` pins each archive's URL, size
and SHA-256. The server checks both before unpacking, then checks that both
programs report the pinned release.

## Rebuild and repin

1. Change `scripts/stage-media-tools.ts`. For a new FFmpeg, update
   `FFMPEG_VERSION` and its source digest. For a build change on the same
   FFmpeg, raise `MEDIA_TOOLS_BUILD`. Also update `RELEASE` in the manifest.
2. Run **Scient Media Tools** (`.github/workflows/scient-media-tools.yml`). It
   runs on pull requests that change the script and can also be started by hand.
   It builds darwin-arm64, darwin-x64, linux-x64, linux-arm64 and win32-x64, and
   smoke-tests each archive on its own platform (Windows on windows-2025).
3. Download the five `media-tools-*` artifacts. Commit them to
   `automation/media-tools-v1` under `<release>/`. Never replace a file that is
   already published: installed copies keep their recorded digest.
4. Pin every target together in the manifest. Take each `sha256` from
   `shasum -a 256` and each `sizeBytes` from `stat` on the archive itself.

A target with an empty digest or zero size stays unsupported. Those computers
need their own FFmpeg, and the Transcribe dialog says so.

## Build locally

```sh
node scripts/stage-media-tools.ts --platform mac --arch arm64 --output /tmp/media-tools
mkdir /tmp/media-tools/check
tar -xzf /tmp/media-tools/scient-media-tools-*.tar.gz -C /tmp/media-tools/check
node scripts/stage-media-tools.ts --smoke /tmp/media-tools/check
```

A macOS build takes about a minute. The archive is about 4.5 MB.

## What the build contains

Only LGPL parts of FFmpeg, plus LAME for MP3. The component lists name exactly
what transcription, subtitles, podcasts and WhatsApp voice notes use. Video is
parsed only so its audio and subtitle streams can be read. Each archive carries
`LICENSE.ffmpeg.txt`, `LICENSE.lame.txt`, a `NOTICE.txt` with the sources and
the configure line, and a `provenance.json` with each file's digest. `third-party-licenses.config.json` lists both projects.

Android emulator video still needs the host's own FFmpeg with libx264 (see
[devices](../user/devices.md)).
