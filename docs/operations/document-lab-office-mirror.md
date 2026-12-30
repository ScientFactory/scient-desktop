# Document Lab LibreOffice mirror

Document Lab's setup and its qualification workflow use one pinned LibreOffice build. The
official archive has returned HTTP 500 for hours, so Scient keeps byte-for-byte copies of the
four installers in a GitHub release that is separate from product releases:

- Repository: `ScientFactory/scient-toolchains`, public. Downloads are anonymous.
- Release tag: `libreoffice-<version>`, with each installer under its original file name.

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

This publishes files, so it needs the owner's approval. A person runs it; no workflow does.
The repository must already exist, be public and have a first commit for the tag to point to.

1. Put the four installers in one directory under their original names. Any origin will do,
   because the next step accepts only the pinned bytes.
2. Check them. This prints the upload commands only if all four match, and never uploads:

   ```sh
   node scripts/document-lab-office.mjs mirror-prepare --from <dir>
   ```

3. Run the printed commands in order. They upload to a draft, show the sizes and digests GitHub
   recorded, publish, and then check the public files. Publish only if all four lines match.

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
