# Document Lab LibreOffice mirror

Document Lab's setup and its qualification workflow use one pinned LibreOffice build. Scient's public
[toolchain repository](https://github.com/ScientFactory/scient-toolchains) hosts mirrors
separately from product releases. Each release uses the tag `libreoffice-<version>` and the
original installer names. Downloads are anonymous.

`apps/server/src/scient/documents/docxJob/officeToolchainManifest.ts` owns the version, file
names, sizes and SHA-256 digests. The mirror is not trusted: every download must match them.

## Where the archive comes from

`node scripts/document-lab-office.mjs provision` and `setup` try, in order:

1. The directory given as `--archive-cache`, if any. A file with other bytes is deleted.
2. The mirror. One redirect to GitHub's asset hosts is followed.
3. The official archive. No redirect is followed.

Dropped connections, stalls, HTTP 408, 429 and 5xx get up to three attempts per source, within a
time limit (`--source-minutes`, 30 by default). A missing or wrong file moves on at once.
`--archive <file>` uses only that file: it is accepted or refused, and nothing is downloaded.

Each fallback prints a warning, which GitHub shows on the run. The `archiveSource` in the
uploaded `office.json` says what supplied the archive.

## Seed the mirror

Compare the [mirror inventory](https://github.com/ScientFactory/scient-toolchains/blob/main/libreoffice-26.2.4.2.txt)
with the desktop manifest before publishing. With approval to redistribute the files,
run [Mirror LibreOffice](https://github.com/ScientFactory/scient-toolchains/actions/workflows/mirror.yml)
on the toolchain repository's main branch. The workflow downloads the four originals,
verifies them, uploads a draft and checks GitHub's digests and sizes before publishing that
draft. If a release or draft already exists, inspect it before retrying. Desktop CI has
read-only access and never publishes toolchains.

`node scripts/document-lab-office.mjs mirror-check` downloads all four files (about 1.2 GB) from
the mirror alone and fails if any is missing or different. Run it whenever the mirror is in doubt.

Never replace a published file. A new LibreOffice version gets a new tag, seeded before the pull
request that changes the pins merges. Keep old tags while a supported checkout pins them.

## Workflow cache

The qualification workflow caches each platform's archive under
`document-lab-office-<sha256>`. Only runs on main save it, after the archive was verified and the
engine printed the pinned version. To fill it without waiting for the weekly run:

```sh
gh workflow run scient-document-lab-qualification.yml --ref main
```

GitHub never overwrites a cache entry. If a run warns that it discarded the cached archive, it
downloaded another copy and carried on; delete the entry so main can save a good one:

```sh
gh cache delete document-lab-office-<sha256>
```
