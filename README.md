# Scient media tools

Audio-only FFmpeg and FFprobe archives that Scient downloads when the computer
running its server has no FFmpeg. Each `<release>/` folder holds one archive per
platform. Scient pins every archive's size and SHA-256, so published files are
never replaced.

Each archive contains only LGPL parts of FFmpeg plus LAME, with
`LICENSE.ffmpeg.txt`, `LICENSE.lame.txt`, a `NOTICE.txt` naming the exact
sources and configure line, and a `provenance.json`. They are built by
`.github/workflows/scient-media-tools.yml` from `scripts/stage-media-tools.ts` on
`main`. See `docs/operations/media-tools.md` there.
