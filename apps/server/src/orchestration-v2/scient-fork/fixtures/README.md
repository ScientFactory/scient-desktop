# Scient orchestration replay fixtures

`thread_fork_native/codex_transcript.ndjson` supports Scient's retained-history,
native-boundary, refusal, retry and queued-message-budget tests. It is a
deterministic protocol replay, not qualification against a live Codex service.
Upstream retired its copy in `32d8f8f0d0` (#22599); keep that upstream path
deleted. Scient owns this copy because its additional integration cases still
consume the source and fork turns.

The file is byte-identical to
`pingdotgg/t3code` commit `81dea7821dca30b417182db6fa0cb99a0195bfd8`,
path `apps/server/src/orchestration-v2/testkit/fixtures/thread_fork_native/codex_transcript.ndjson`.
It contains 6,632 bytes, with SHA-256
`4280ecd663d2a81fb6d8cdb2bcb346726e79d5450c061cf44483e9affe4979dd`.
The repository's root `LICENSE` retains T3 Tools Inc.'s MIT notice.
This test input is not a runtime dependency or a downloaded provider fixture.

To reproduce the import from a checkout containing that immutable commit:

```sh
git show 81dea7821dca30b417182db6fa0cb99a0195bfd8:apps/server/src/orchestration-v2/testkit/fixtures/thread_fork_native/codex_transcript.ndjson \
  > apps/server/src/orchestration-v2/scient-fork/fixtures/thread_fork_native/codex_transcript.ndjson
shasum -a 256 apps/server/src/orchestration-v2/scient-fork/fixtures/thread_fork_native/codex_transcript.ndjson
```
